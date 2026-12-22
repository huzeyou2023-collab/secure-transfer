/**
 * 加密通道（v5.2）：AES-GCM 级联
 *
 * 握手（X25519 ECDH + HKDF-SHA512，仿 Noise XX 单向认证，首次配对 TOFU 记录指纹）：
 *   C → S  H1（明文 JSON）：{ v:5, epk, spk, id, name, port, s:强度, k:是否自定义密钥 }
 *   S → C  H2A（明文 JSON）：{ v:5, epk, spk, s:强度, k:是否自定义密钥, err? }
 *   S → C  H2B（加密）：{ id, name, port, spk, book }
 *   C → S  H3（加密通道内）：{ id, name, port, ok }
 *
 * 加密强度（128/192/256/512/1024 位）：
 *   · 128/192/256：单层 AES-{n}-GCM（AES-NI 加速）
 *   · 512/1024：拆成 2/4 段 256 位密钥的级联 AES-256-GCM（逐层封装，各自带 tag）
 *   · 自定义密钥（口令）经 PBKDF2-SHA512 派生后参与 HKDF，双方不一致则握手失败
 *
 * 帧格式（握手后）：[u32 BE 长度][12B nonce][密文][16B tag]（级联时逐层嵌套）
 * 密文内业务负载：
 *   JSON  ：0x00 + JSON UTF-8
 *   二进制：0x01 + u32BE(头长度) + JSON 头 + 裸数据（用于文件分块）
 */
import * as net from 'net';
import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import { HaoMiBook } from './haomi';
import {
  AesLayer,
  Strength,
  deriveSessionKeys,
  normalizeStrength,
  openLayers,
  pskMaterial,
  sealLayers,
  textMaterial,
  toLayers,
} from './keys';

/** 文本通道材料（方向各一），用于独立加密通道 */
export interface TextKeys {
  sendMat: Buffer;
  recvMat: Buffer;
  seedSend: Buffer;
  seedRecv: Buffer;
}

export interface IdentityKey {
  priv: string; // base64 X25519 私钥
  pub: string;  // base64 X25519 公钥
}

interface PeerInfo {
  id: string;
  name: string;
  port?: number;
}

export interface HandshakeOptions {
  strength: Strength;
  /** 自定义密钥材料（null = 使用默认 ECDH 派生）；仅作兜底，优先用 pskSeeds */
  psk: Buffer | null;
  /** 候选密钥种子（PBKDF2 结果），协商换强度时按新强度重新派生；null = 无密钥 */
  pskSeeds?: (Buffer | null)[];
  /** 允许跟随对端协商强度与密钥状态（v6.1.3.0+ 双方生效） */
  negotiate?: boolean;
}

export interface HandshakeResult {
  channel: SecureChannel;
  peer: PeerInfo;
  peerStaticPub: string;
  book?: HaoMiBook; // 仅客户端拿到服务端生成的底本/乱码表
  strength: Strength;
  hasPsk: boolean;
}

const PROTO_VERSION = 6;

export function generateIdentity(): IdentityKey {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    priv: (privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).toString('base64'),
    pub: (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'),
  };
}

function importPriv(b64: string): crypto.KeyObject {
  return crypto.createPrivateKey({
    key: Buffer.from(b64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
}
function importPub(b64: string): crypto.KeyObject {
  return crypto.createPublicKey({
    key: Buffer.from(b64, 'base64'),
    format: 'der',
    type: 'spki',
  });
}

/** 长度前缀裸帧读写（握手明文用） */
function writeRawFrame(socket: net.Socket, data: Buffer): void {
  const h = Buffer.alloc(4);
  h.writeUInt32BE(data.length, 0);
  socket.write(Buffer.concat([h, data]));
}

function readExact(socket: net.Socket, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const onReadable = () => {
      const b = socket.read(n);
      if (b) {
        socket.removeListener('error', onErr);
        resolve(b);
      }
    };
    const onErr = (e: Error) => {
      socket.removeListener('readable', onReadable);
      reject(e);
    };
    socket.once('readable', onReadable);
    socket.once('error', onErr);
  });
}

async function readRawFrame(socket: net.Socket): Promise<Buffer> {
  const h = await readExact(socket, 4);
  const len = h.readUInt32BE(0);
  if (len > 32 * 1024 * 1024) throw new Error('帧过大');
  return readExact(socket, len);
}

/** 业务消息（明文） */
export type WireMessage =
  | { json: any }
  | { header: any; data: Buffer };

function encodeMessage(msg: WireMessage): Buffer {
  if ('json' in msg) {
    return Buffer.concat([Buffer.from([0x00]), Buffer.from(JSON.stringify(msg.json), 'utf-8')]);
  }
  const hj = Buffer.from(JSON.stringify(msg.header), 'utf-8');
  const out = Buffer.alloc(5 + hj.length);
  out[0] = 0x01;
  out.writeUInt32BE(hj.length, 1);
  hj.copy(out, 5);
  return Buffer.concat([out, msg.data]);
}

function decodeMessage(buf: Buffer): WireMessage {
  if (buf[0] === 0x00) return { json: JSON.parse(buf.subarray(1).toString('utf-8')) };
  const hl = buf.readUInt32BE(1);
  const header = JSON.parse(buf.subarray(5, 5 + hl).toString('utf-8'));
  return { header, data: Buffer.from(buf.subarray(5 + hl)) };
}

export class SecureChannel extends EventEmitter {
  private socket: net.Socket;
  private sendLayers: AesLayer[];
  private recvLayers: AesLayer[];
  private sendCounter = 0;
  private recvCounter = 0;
  private textKeys?: TextKeys;
  private textStrength: Strength = 256;
  private textSendCounter = 0;
  private textRecvCounter = 0;
  private textLayerCache = new Map<string, AesLayer[]>();
  private recvBuf = Buffer.alloc(0);
  private closed = false;
  private closeEmitted = false;

  constructor(
    socket: net.Socket,
    keys: { send: AesLayer[]; recv: AesLayer[] },
    text?: TextKeys & { strength: Strength },
  ) {
    super();
    this.socket = socket;
    this.sendLayers = keys.send;
    this.recvLayers = keys.recv;
    if (text) {
      this.textKeys = { sendMat: text.sendMat, recvMat: text.recvMat, seedSend: text.seedSend, seedRecv: text.seedRecv };
      this.textStrength = text.strength;
    }
    this.socket.setKeepAlive(true, 10_000);
    // 关键：清除连接超时残留，避免空闲 recv 抛超时杀死会话
    this.socket.setTimeout(0);
    this.socket.on('data', (d) => this.onData(d as Buffer));
    this.socket.on('close', () => this.emitClose());
    this.socket.on('error', (err) => {
      if (!this.closeEmitted) this.emit('error', err);
    });
  }

  private emitClose(): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.closed = true;
    this.emit('close');
  }

  send(msg: WireMessage): void {
    if (this.closed) throw new Error('通道已关闭');
    const plain = encodeMessage(msg);
    const frame = sealLayers(this.sendLayers, this.sendCounter, plain, 'frame');
    this.sendCounter++;
    const len = Buffer.alloc(4);
    len.writeUInt32BE(frame.length, 0);
    this.socket.write(Buffer.concat([len, frame]));
  }

  /** 文本：mode 0 = 与文件同一通道；1..100 = 独立通道（占比递增） */
  sendText(payload: any, mode: number): void {
    // 超长文字已由豪密层转为明文标记，必须走文件通道，避免再套文字层
    if (payload?.t === 'TEXT' && typeof payload.text === 'string' && payload.text.startsWith('H2P.')) mode = 0;
    const m = Math.min(100, Math.max(0, Math.round(mode || 0)));
    if (m === 0 || !this.textKeys) {
      this.send({ json: payload });
      return;
    }
    if (this.closed) throw new Error('通道已关闭');
    const plain = encodeMessage({ json: payload });
    const layers = this.textLayers('send', m);
    const sealed = sealLayers(layers, this.textSendCounter++, plain, 'text');
    const body = Buffer.concat([Buffer.from([m]), sealed]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE((body.length | 0x80000000) >>> 0, 0);
    this.socket.write(Buffer.concat([len, body]));
  }

  private textLayers(dir: 'send' | 'recv', mode: number): AesLayer[] {
    const key = `${dir}|${mode}`;
    const hit = this.textLayerCache.get(key);
    if (hit) return hit;
    const tk = this.textKeys!;
    const mat = textMaterial(
      dir === 'send' ? tk.sendMat : tk.recvMat,
      dir === 'send' ? tk.seedSend : tk.seedRecv,
      this.textStrength,
      mode,
    );
    const layers = toLayers(mat, this.textStrength);
    this.textLayerCache.set(key, layers);
    return layers;
  }

  private onData(chunk: Buffer): void {
    this.recvBuf = Buffer.concat([this.recvBuf, chunk]);
    for (;;) {
      if (this.recvBuf.length < 4) return;
      const raw = this.recvBuf.readUInt32BE(0);
      const isText = (raw & 0x80000000) !== 0;
      const len = raw & 0x7fffffff;
      if (len > 16 * 1024 * 1024 + 512) {
        this.destroy(new Error('密文帧过大'));
        return;
      }
      if (this.recvBuf.length < 4 + len) return;
      const frame = this.recvBuf.subarray(4, 4 + len);
      this.recvBuf = this.recvBuf.subarray(4 + len);
      try {
        if (isText) {
          if (!this.textKeys || len < 2) throw new Error('文本通道异常');
          const mode = frame[0];
          if (mode < 1 || mode > 100) throw new Error('文本通道参数异常');
          const plain = openLayers(this.textLayers('recv', mode), this.textRecvCounter++, frame.subarray(1), 'text');
          this.emit('message', decodeMessage(plain));
          continue;
        }
        const plain = openLayers(this.recvLayers, this.recvCounter, frame, 'frame');
        this.recvCounter++;
        this.emit('message', decodeMessage(plain));
      } catch (e) {
        this.destroy(e as Error);
        return;
      }
    }
  }

  destroy(err?: Error): void {
    if (this.closeEmitted) return;
    this.closed = true;
    try { this.socket.destroy(); } catch {}
    if (err) this.emit('error', err);
    this.emitClose();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get remoteHost(): string {
    const a = this.socket.remoteAddress || '';
    return a.startsWith('::ffff:') ? a.slice(7) : a;
  }
}

/** 客户端：对服务端发起加密握手 */
export async function clientHandshake(
  socket: net.Socket,
  identity: IdentityKey,
  self: PeerInfo,
  opts: HandshakeOptions,
): Promise<HandshakeResult> {
  let strength = normalizeStrength(opts.strength);
  // 候选密钥种子：好友记录的对方密钥 / 本机全局密钥（按调用方给出的顺序），最后兜底 null（无密钥）
  const seeds: (Buffer | null)[] = [];
  const seen = new Set<string>();
  const push = (s: Buffer | null) => {
    const tag = s ? s.toString('base64') : '<plain>';
    if (!seen.has(tag)) { seen.add(tag); seeds.push(s); }
  };
  if (opts.pskSeeds && opts.pskSeeds.length) for (const s of opts.pskSeeds) push(s);
  if (opts.negotiate !== false) push(null);
  if (!seeds.length) push(null);
  const maxTries = seeds.length + 4;

  const epk = crypto.generateKeyPairSync('x25519');
  const mkH1 = (s: Strength, p: Buffer | null) => {
    const epPub = epk.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    return {
      v: PROTO_VERSION,
      epk: epPub,
      spk: identity.pub,
      id: self.id,
      name: self.name,
      port: self.port || 0,
      s,
      k: p ? 1 : 0,
      hc: 1, // 支持每连接盐（book.salt）；旧版忽略此字段
    };
  };

  let seedIdx = 0;
  for (let attempt = 0; attempt < maxTries; attempt++) {
    const seed = seeds[seedIdx];
    const psk = seed ? pskMaterial(seed, strength) : null;
    writeRawFrame(socket, Buffer.from(JSON.stringify(mkH1(strength, psk)), 'utf-8'));

    const h2aFrame = await readRawFrame(socket);
    const h2a = JSON.parse(h2aFrame.toString('utf-8'));
    if (h2a.v !== PROTO_VERSION) throw new Error('对方版本过旧，请双方都升级到 v7.0.0.0 或更高版本');
    // 对端要求按它的配置重新协商（以被连接方为准）：强度取其值；仅密钥状态不符时才切换候选
    if (h2a.code === 'NEGO') {
      strength = normalizeStrength(h2a.s);
      const wantPsk = !!h2a.k;
      const hadPsk = !!seed;
      if (wantPsk === hadPsk) {
        // 仅强度不一致：保留当前密钥候选，按对方强度重试，避免错误丢弃正确密钥
        if (attempt >= maxTries - 1) throw new Error('加密配置协商失败，请检查双方密钥与强度设置');
        continue;
      }
      let next = -1;
      const match = (s: Buffer | null) => (wantPsk ? !!s : s === null);
      for (let i = seedIdx + 1; i < seeds.length; i++) if (match(seeds[i])) { next = i; break; }
      if (next < 0) for (let i = 0; i < seedIdx; i++) if (match(seeds[i])) { next = i; break; }
      if (next < 0) {
        throw new Error(wantPsk
          ? '密钥不一致：对方设置了自定义密钥，请在本机「添加好友」里填入对方的密钥'
          : '对方未设置自定义密钥：请将「添加好友」里的密钥留空');
      }
      seedIdx = next;
      if (attempt >= maxTries - 1) throw new Error('加密配置协商失败，请检查双方密钥与强度设置');
      continue;
    }
    if (h2a.err) throw new Error(String(h2a.err));

    const peerStrength = normalizeStrength(h2a.s);
    if (peerStrength !== strength) {
      throw new Error(`加密强度不一致：本机 ${strength} 位，对方 ${peerStrength} 位，请在设置中调成一致`);
    }
    const peerHasPsk = !!h2a.k;
    if (peerHasPsk !== !!psk) {
      throw new Error(psk
        ? '对方没有设置自定义密钥，请对方在设置中填入相同密钥，或本机留空'
        : '对方设置了自定义密钥，请在本机「添加好友」里填入对方的密钥');
    }

    const epPriv = epk.privateKey;
    const s1 = crypto.diffieHellman({ privateKey: epPriv, publicKey: importPub(h2a.epk) });
    const s2 = crypto.diffieHellman({ privateKey: importPriv(identity.priv), publicKey: importPub(h2a.epk) });
    const k = deriveSessionKeys(s1, s2, strength, psk);
    const { kCs, kSc } = k;

    const h2bFrame = await readRawFrame(socket);
    let h2: any;
    try {
      h2 = JSON.parse(openLayers(kCs, 0, h2bFrame, 'hs').toString('utf-8'));
    } catch {
      throw new Error('密钥不一致：对方设置的密钥与本机填写的不一致，请在「添加好友」中填写对方的密钥');
    }
    const channel = new SecureChannel(socket, { send: kCs, recv: kSc }, {
      sendMat: k.matCs, recvMat: k.matSc, seedSend: k.seedCs, seedRecv: k.seedSc, strength,
    });

    channel.send({ json: { t: 'H3', id: self.id, name: self.name, port: self.port || 0, ok: true, s: strength } });
    return {
      channel,
      peer: { id: h2.id, name: h2.name, port: h2.port || 0 },
      peerStaticPub: h2.spk,
      book: h2.book as HaoMiBook,
      strength,
      hasPsk: !!psk,
    };
  }
  throw new Error('加密配置协商失败，请检查双方密钥与强度设置');
}

/** 服务端：接受一个连接并完成加密握手，book 由服务端生成（每次会话不同） */
export async function serverHandshake(
  socket: net.Socket,
  identity: IdentityKey,
  self: PeerInfo,
  book: HaoMiBook,
  opts: HandshakeOptions,
  pskForPeer: (peerId: string) => Buffer | null,
): Promise<HandshakeResult> {
  const strength = normalizeStrength(opts.strength);
  const reply = (extra: Record<string, unknown>) => {
    try {
      writeRawFrame(socket, Buffer.from(JSON.stringify({ v: PROTO_VERSION, s: strength, ...extra }), 'utf-8'));
    } catch {}
  };

  // 以被连接方（本机）配置为准：客户端强度/密钥状态不一致时发 NEGO，让其按本机配置重发 H1
  let h1: any;
  let psk: Buffer | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const h1Frame = await readRawFrame(socket);
    h1 = JSON.parse(h1Frame.toString('utf-8'));
    if (h1.v !== PROTO_VERSION) {
      reply({ err: '对方版本不匹配，请升级到 v7.0.0.0 或更高' });
      throw new Error('对方版本过旧，无法建立加密通道');
    }
    const clientStrength = normalizeStrength(h1.s);
    psk = pskForPeer(String(h1.id || ''));
    if (clientStrength !== strength || !!h1.k !== !!psk) {
      reply({ code: 'NEGO', k: psk ? 1 : 0, err: '加密配置不一致，正在按被连接方配置重新协商（需要 v7.0.0.0 或更高版本）' });
      continue;
    }
    break;
  }
  if (normalizeStrength(h1.s) !== strength || !!h1.k !== !!psk) {
    throw new Error('加密配置协商失败：对方客户端过旧，或密钥/强度确实不一致');
  }

  const epk = crypto.generateKeyPairSync('x25519');
  const epPriv = epk.privateKey;
  const epPub = (epk.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
  const s1 = crypto.diffieHellman({ privateKey: epPriv, publicKey: importPub(h1.epk) });
  const s2 = crypto.diffieHellman({ privateKey: epPriv, publicKey: importPub(h1.spk) });
  const k = deriveSessionKeys(s1, s2, strength, psk);
  const { kCs, kSc } = k;

  writeRawFrame(socket, Buffer.from(JSON.stringify({
    v: PROTO_VERSION,
    epk: epPub,
    spk: identity.pub,
    s: strength,
    k: psk ? 1 : 0,
  }), 'utf-8'));
  // 仅对支持 hc 的新客户端启用每连接盐，旧版仍用无盐表密钥
  if (h1.hc === 1) book.salt = crypto.randomBytes(8).toString('hex');
  const h2 = { id: self.id, name: self.name, port: self.port || 0, spk: identity.pub, book };
  writeRawFrame(socket, sealLayers(kCs, 0, Buffer.from(JSON.stringify(h2), 'utf-8'), 'hs'));

  // 服务端：发送 kSc，接收 kCs
  const channel = new SecureChannel(socket, { send: kSc, recv: kCs }, {
    sendMat: k.matSc, recvMat: k.matCs, seedSend: k.seedSc, seedRecv: k.seedCs, strength,
  });
  await new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('握手超时')), 10_000);
    channel.once('message', (m: WireMessage) => {
      clearTimeout(timer);
      if ('json' in m && m.json.t === 'H3') resolve(m.json);
      else reject(new Error('握手失败'));
    });
    channel.once('error', (e: { message?: string }) => { clearTimeout(timer); reject(e); });
  }).catch((e: Error) => {
    channel.destroy();
    throw new Error(e?.message === '握手超时' ? '握手超时：对方未响应' : '握手失败：自定义密钥不一致或连接异常');
  });

  return {
    channel,
    peer: { id: h1.id, name: h1.name, port: h1.port || 0 },
    peerStaticPub: h1.spk,
    strength,
    hasPsk: !!psk,
  };
}
