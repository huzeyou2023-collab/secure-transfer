/**
 * 豪密层 v2：一表一用，按册轮换
 *
 * 与 v1 的区别：底本不再“一次握手一张、用完不换”，而是按册管理。
 *   · 一册 = 一个随机种子派生出的一叠表，册长随机 256–512 张，用完自动换册；
 *   · 每发一条文字消耗一张表（底本置换 + 乱码位置置换都由该表的密钥派生）；
 *   · 表号随密文一起走，收方按表号取表，不要求两端计数严格同步；
 *   · 收发各占半册，避免两个方向撞到同一张表；
 *   · 剩余张数与最近一次用表时间写入本地册库，离线超过 7 天且剩余不足 64 张时弹窗。
 *
 * 密文格式：H2.<册号>.<代>.<表号>.<填充>.<正文>
 * v1 旧密文（<填充>.<正文>）仍可解，保证旧记录能读。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BLOCK = 128;
/** 单张表最多承载 128 个 Base32 符号（约 80 字节）；超出改走文件通道，不做豪密二次加密 */
const TABLE_CHARS = BLOCK;
const PLAIN_PREFIX = 'H2P.';
export type HaomiSpanPreset = 'compact' | 'standard' | 'long';
export interface HaomiRuntimePrefs {
  lowWarnCount: number;
  staleDays: number;
  spanPreset: HaomiSpanPreset;
}

const DEFAULT_HM_PREFS: HaomiRuntimePrefs = { lowWarnCount: 64, staleDays: 7, spanPreset: 'standard' };
let hmPrefs: HaomiRuntimePrefs = { ...DEFAULT_HM_PREFS };

export function normalizeHaomiRuntimePrefs(raw: any, base: HaomiRuntimePrefs = DEFAULT_HM_PREFS): HaomiRuntimePrefs {
  const out = { ...base };
  if (raw && typeof raw === 'object') {
    if (raw.lowWarnCount !== undefined) {
      const n = Math.round(Number(raw.lowWarnCount));
      if (Number.isFinite(n)) out.lowWarnCount = Math.max(0, Math.min(512, n));
    }
    if (raw.staleDays !== undefined) {
      const n = Math.round(Number(raw.staleDays));
      if (Number.isFinite(n)) out.staleDays = Math.max(1, Math.min(30, n));
    }
    if (raw.spanPreset === 'compact' || raw.spanPreset === 'standard' || raw.spanPreset === 'long') {
      out.spanPreset = raw.spanPreset;
    }
  }
  return out;
}

export function setHaomiRuntimePrefs(patch: Partial<HaomiRuntimePrefs>): HaomiRuntimePrefs {
  hmPrefs = normalizeHaomiRuntimePrefs(patch, hmPrefs);
  return { ...hmPrefs };
}

export function getHaomiRuntimePrefs(): HaomiRuntimePrefs {
  return { ...hmPrefs };
}

export interface HaoMiBook {
  /** v1 兼容字段；v2 由表密钥派生，不再使用 */
  alpha: string;
  /** 册种子，32 字节 hex */
  seed: string;
  /** 册号；缺省按 v1 旧册处理 */
  id?: string;
  /** 代：一册内底本换代 */
  g?: number;
  /** 下一张表号（本方发送用） */
  i?: number;
  /** 一册多少张表 */
  span?: number;
  /** 每连接盐值，避免同一册被多个对端复用同一张表 */
  salt?: string;
}

interface OwnState {
  id: string;
  seed: string;
  g: number;
  i: number;
  span: number;
  last: number;
}

interface SeenState {
  g: number;
  i: number;
  span: number;
  last: number;
}

interface Vault {
  own?: OwnState;
  seen: Record<string, SeenState>;
  warned?: number;
}

let vaultFile = '';

function storePath(): string {
  if (vaultFile) return vaultFile;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    vaultFile = path.join(app.getPath('userData'), 'haomi-vault.json');
  } catch {
    vaultFile = path.join(process.env.APPDATA || process.cwd(), 'haomi-vault.json');
  }
  return vaultFile;
}

function load(): Vault {
  try {
    const v = JSON.parse(fs.readFileSync(storePath(), 'utf-8'));
    if (!v.seen || typeof v.seen !== 'object') v.seen = {};
    return v as Vault;
  } catch {
    return { seen: {} };
  }
}

function save(v: Vault): void {
  try {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true });
    fs.writeFileSync(storePath(), JSON.stringify(v), 'utf-8');
  } catch {}
}

function newSpan(): number {
  if (hmPrefs.spanPreset === 'compact') return 128 + crypto.randomInt(129);
  if (hmPrefs.spanPreset === 'long') return 512 + crypto.randomInt(513);
  return 256 + crypto.randomInt(257);
}

/** UTF-8 → 无填充 Base32 */
function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s: string): Buffer {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of s) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

/** 表密钥 → 字节流（每次不够就再散列一轮） */
function stream(key: Buffer): () => number {
  let buf = key;
  let off = 0;
  return () => {
    if (off + 4 > buf.length) {
      buf = crypto.createHash('sha256').update(buf).digest();
      off = 0;
    }
    const v = buf.readUInt32BE(off);
    off += 4;
    return v;
  };
}

/** 种子 + 代 + 表号（+ 连接盐）→ 该页密钥 */
function tableKey(seed: Buffer, g: number, i: number, salt?: string): Buffer {
  const info = salt ? `haomi/v2/${g}/${i}/${salt}` : `haomi/v2/${g}/${i}`;
  return crypto.createHmac('sha256', seed).update(info).digest();
}

/** 页密钥 → 底本（Base32 符号的随机置换） */
function alphaOf(key: Buffer): string {
  const arr = B32.split('');
  const rnd = stream(key);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rnd() % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.join('');
}

/** 种子 + 块号 → 乱码位置置换（mulberry32） */
function prng(seed: string, blockIndex: number): () => number {
  const h = crypto.createHash('sha256').update(seed).update(':' + blockIndex).digest();
  let a = h.readUInt32LE(0) >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seal(text: string, alpha: string, shuf: string): { pad: number; body: string } {
  let s = '';
  for (const ch of base32Encode(Buffer.from(text, 'utf-8'))) s += alpha[B32.indexOf(ch)];
  const pad = (BLOCK - (s.length % BLOCK)) % BLOCK;
  s += B32[0].repeat(pad);
  let body = '';
  for (let b = 0; b < s.length; b += BLOCK) {
    const block = s.slice(b, b + BLOCK).split('');
    const rnd = prng(shuf, b / BLOCK);
    for (let i = block.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [block[i], block[j]] = [block[j], block[i]];
    }
    body += block.join('');
  }
  return { pad, body };
}

function unseal(body: string, pad: number, alpha: string, shuf: string): string {
  let restored = '';
  for (let b = 0; b < body.length; b += BLOCK) {
    const block = body.slice(b, b + BLOCK).split('');
    const rnd = prng(shuf, b / BLOCK);
    const swaps: [number, number][] = [];
    for (let i = block.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      swaps.push([i, j]);
    }
    for (let k = swaps.length - 1; k >= 0; k--) {
      const [i, j] = swaps[k];
      [block[i], block[j]] = [block[j], block[i]];
    }
    restored += block.join('');
  }
  if (pad > 0) restored = restored.slice(0, -pad);
  let s = '';
  for (const ch of restored) {
    const idx = alpha.indexOf(ch);
    if (idx < 0) throw new Error('豪密密文含未知符号');
    s += B32[idx];
  }
  return base32Decode(s).toString('utf-8');
}

/** 取一册：手里的没用完就接着用，用完换新册（换册即换底本与乱码表） */
export function createBook(): HaoMiBook {
  const v = load();
  let own = v.own;
  if (!own) {
    own = {
      id: crypto.randomBytes(8).toString('hex'),
      seed: crypto.randomBytes(32).toString('hex'),
      g: 0,
      i: 0,
      span: newSpan(),
      last: Date.now(),
    };
    v.own = own;
    save(v);
  }
  return { alpha: '', seed: own.seed, id: own.id, g: own.g, i: own.i, span: own.span };
}

/** 单张豪密表是否放得下这段文字 */
export function haomiFitsTable(text: string): boolean {
  return base32Encode(Buffer.from(text, 'utf-8')).length <= TABLE_CHARS;
}

/** 文字 → 豪密密文 */
export function haomiEncipher(text: string, book: HaoMiBook): string {
  if (!haomiFitsTable(text)) return PLAIN_PREFIX + text;
  if (!book.id) {
    // v1 旧册：固定底本 + 固定乱码表
    if (book.alpha.length !== 32 || new Set(book.alpha.split('')).size !== 32) {
      throw new Error('无效的豪密底本');
    }
    const { pad, body } = seal(text, book.alpha, book.seed);
    return pad.toString(36) + '.' + body;
  }
  const v = load();
  const own = v.own && v.own.id === book.id ? v.own : null;
  const span = book.span || 256;
  const half = Math.floor(span / 2);
  let g: number;
  let idx: number;
  if (own) {
    // 本方只用下半册，上半册留给对端
    g = own.g;
    idx = own.i;
  } else {
    // 对端的册：接着上次用到的位置往下用，重连/多端连接都不回头
    const s = v.seen[book.id];
    g = Math.max(book.g || 0, s?.g || 0);
    idx = Math.max(book.i ?? half, s?.i ?? half, half);
    if (idx >= span) {
      g += 1;
      idx = half;
    }
  }
  const key = tableKey(Buffer.from(book.seed, 'hex'), g, idx, book.salt);
  const { pad, body } = seal(text, alphaOf(key), key.subarray(0, 16).toString('hex'));

  if (own) {
    own.i += 1;
    own.last = Date.now();
    if (own.i >= half) {
      own.g += 1;
      own.i = 0;
    }
    book.g = own.g;
    book.i = own.i;
    book.span = own.span;
  } else {
    let ng = g;
    let ni = idx + 1;
    if (ni >= span) {
      ng += 1;
      ni = half;
    }
    book.g = ng;
    book.i = ni;
    book.span = span;
    v.seen[book.id] = { g: ng, i: ni, span, last: Date.now() };
  }
  save(v);
  warnIfLow(v);
  return `H2.${book.id}.${g.toString(36)}.${idx.toString(36)}.${pad.toString(36)}.${body}`;
}

/** 豪密密文 → 文字 */
export function haomiDecipher(cipher: string, book: HaoMiBook): string {
  if (cipher.startsWith(PLAIN_PREFIX)) return cipher.slice(PLAIN_PREFIX.length);
  if (cipher.startsWith('H2.')) {
    const p = cipher.split('.');
    if (p.length !== 6) throw new Error('无效的豪密密文');
    const seed = Buffer.from(book.seed, 'hex');
    const key = tableKey(seed, parseInt(p[2], 36), parseInt(p[3], 36), book.salt);
    return unseal(p[5], parseInt(p[4], 36), alphaOf(key), key.subarray(0, 16).toString('hex'));
  }
  const dot = cipher.indexOf('.');
  if (dot < 0) throw new Error('无效的豪密密文');
  return unseal(cipher.slice(dot + 1), parseInt(cipher.slice(0, dot), 36), book.alpha, book.seed);
}

export interface HaoMiStatus {
  remaining: number;
  span: number;
  stale: boolean;
  last: number;
}

/** 当前册剩余张数（供界面显示、启动自检） */
export function haomiStatus(): HaoMiStatus {
  const v = load();
  const staleMs = hmPrefs.staleDays * 864e5;
  if (v.own) {
    const half = Math.floor(v.own.span / 2);
    return {
      remaining: Math.max(0, half - v.own.i),
      span: half,
      stale: Date.now() - v.own.last > staleMs,
      last: v.own.last,
    };
  }
  return { remaining: 0, span: 0, stale: false, last: 0 };
}

export interface HaomiVaultSummary {
  bookId: string;
  g: number;
  i: number;
  halfSpan: number;
  remaining: number;
  seenBooks: number;
  last: number;
  stale: boolean;
}

export function haomiVaultSummary(): HaomiVaultSummary {
  const v = load();
  const st = haomiStatus();
  if (!v.own) return { bookId: '', g: 0, i: 0, halfSpan: 0, remaining: 0, seenBooks: Object.keys(v.seen || {}).length, last: 0, stale: st.stale };
  return {
    bookId: v.own.id,
    g: v.own.g,
    i: v.own.i,
    halfSpan: Math.floor(v.own.span / 2),
    remaining: st.remaining,
    seenBooks: Object.keys(v.seen || {}).length,
    last: v.own.last || 0,
    stale: st.stale,
  };
}

/** 手动生成新豪密册：替换本方新册配置，不影响历史密文解密与当前已建连接的会话快照 */
export function rotateOwnBook(): HaomiVaultSummary {
  const v = load();
  v.own = {
    id: crypto.randomBytes(8).toString('hex'),
    seed: crypto.randomBytes(32).toString('hex'),
    g: 0,
    i: 0,
    span: newSpan(),
    last: Date.now(),
  };
  save(v);
  return haomiVaultSummary();
}

function warnIfLow(v: Vault): void {
  const own = v.own;
  if (!own || hmPrefs.lowWarnCount <= 0) return;
  const remaining = Math.floor(own.span / 2) - own.i;
  if (remaining > hmPrefs.lowWarnCount) return;
  if (Date.now() - own.last < hmPrefs.staleDays * 864e5) return;
  if (v.warned && Date.now() - v.warned < 864e5) return;
  v.warned = Date.now();
  save(v);
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app, dialog } = require('electron');
    const show = () =>
      dialog.showMessageBox({
        type: 'warning',
        title: '豪密乱码表不足',
        message: '本机豪密乱码表只剩 ' + remaining + ' 张，且已超过 ' + hmPrefs.staleDays + ' 天没有和对端交换新册。',
        detail: '继续离线发送可能耗尽乱码表。请尽快连上对端，程序会自动换册。',
        buttons: ['知道了'],
        noLink: true,
      });
    if (app.isReady()) setTimeout(show, 1200);
    else app.whenReady().then(() => setTimeout(show, 2000));
  } catch {}
}

// 启动自检：离线过久且余量不足时提醒一次
setTimeout(() => warnIfLow(load()), 20_000).unref?.();
