/**
 * 会话管理器：
 *  - IPv4/IPv6 双栈监听 + 主动外连（联系人），心跳保活、自动重连、幂等去重
 *  - 文字：豪密层 → AES-256-GCM 通道；离线暂存、重连自动重投、送达/已读回执、去重
 *  - 文件：分块流式、窗口控速、SHA-256 校验、断线/重启后断点续传
 */
import * as net from 'net';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as os from 'os';
import { EventEmitter } from 'events';
import { app, nativeImage, type NativeImage } from 'electron';
import { uuidv4, cryptSecret, decryptSecret } from '../util';
import { Store } from './store';
import {
  SecureChannel, clientHandshake, serverHandshake,
  IdentityKey, WireMessage,
} from './channel';
import { createBook, haomiEncipher, haomiDecipher, HaoMiBook } from './haomi';
import {
  DEFAULT_STRENGTH,
  Strength,
  normalizeStrength,
  pskMaterial,
  pskSeedFromPassword,
  pskVerifier,
} from './keys';
import { DiscoveryService } from '../discovery/discovery-service';
import { Peer } from '../discovery/types';

const DEFAULT_PORT = 42815;
const PING_INTERVAL = 15_000;
const DEAD_TIMEOUT = 45_000;
const CHUNK = 64 * 1024;
const ACK_EVERY = 256 * 1024;
const WINDOW = 2 * 1024 * 1024;
const SEEN_CAP = 2000;
const DIAL_INTERVAL = 3000;

export interface Contact {
  id: string;
  name: string;
  host: string;
  port: number;
  online: boolean;
  /** 正在尝试建立连接（界面显示“连接中…”） */
  connecting?: boolean;
  lan?: boolean;
  /** 是否为已通过申请的好友（false = 局域网设备，选中时先弹发送申请提示） */
  friend?: boolean;
  fp?: string;
  /** 该好友是否设置了双向连接密钥 */
  hasCustomKey?: boolean;
  /** 当前会话实际使用的加密强度（在线时才有） */
  strength?: Strength;
}

interface ChatMsg {
  id: string;
  peer: string;
  dir: 'in' | 'out';
  ts: number;
  text: string;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
  name?: string;
  /** 气泡消息：voice=语音气泡 / file=文件气泡（均经文件通道传输，聊天流以气泡呈现） */
  kind?: 'voice' | 'file';
  file?: string;
  secs?: number;
  /** 文件大小（字节，气泡展示用） */
  size?: number;
  fname?: string;
  pending?: boolean;
  failed?: boolean;
  /** 媒体代理文件绝对路径（图片缩略 / 视频封面；聊天流预览用，随缓存一并清理） */
  preview?: string;
}

export interface FileProgress {
  id: string;
  name: string;
  percent: number;
  bytes: number;
  size: number;
  direction: 'in' | 'out';
  status: 'waiting' | 'transferring' | 'done' | 'failed' | 'rejected';
  error?: string;
  peerName?: string;
  savePath?: string;
}

interface ContactRecord {
  id: string;
  name: string;
  host: string;
  port: number;
  fp: string;
  /** 双向连接密钥种子（PBKDF2 结果 base64，双方相同）；缺省 = 使用默认 ECDH 派生 */
  sharedKey?: string;
  /** 连接该好友时使用的加密强度；缺省 = 跟随本机全局强度 */
  encStrength?: Strength;
}

interface OutboxEntry {
  id: string;
  peer: string;
  ts: number;
  text: string;
  name: string;
}

interface TransferRecord {
  id: string;
  peer: string;
  path: string;
  name: string;
  size: number;
  sent: number;
  /** 发送缓存镜像的基准偏移（镜像内 offset k 对应原文件 offset base+k）；旧记录缺省为 0 */
  base?: number;
  /** 气泡标记：随 FOFFER 带给接收方，接收方落盘后生成对应气泡 */
  kind?: 'voice' | 'file';
  secs?: number;
  /** 发送端生成气泡时的时间（毫秒，单调递增），用于接收端保持顺序与时间一致 */
  ts?: number;
}

interface Conn {
  id: string;
  name: string;
  channel: SecureChannel;
  role: 'client' | 'server';
  book: HaoMiBook;
  strength: Strength;
  lastActive: number;
  timers: ReturnType<typeof setInterval>[];
  /** 对端可达地址（client 侧为发起时填写，server 侧为实际来源 IP） */
  host: string;
  port: number;
  fp: string;
  /** 当前连接握手是否使用了共享密钥 */
  hasPsk: boolean;
}

interface RecvState {
  name: string;
  size: number;
  received: number;
  partPath: string;
  fd: number | null;
  hash: crypto.Hash;
  lastAck: number;
  kind?: 'voice' | 'file';
  secs?: number;
}

function fingerprint(pubB64: string): string {
  return crypto.createHash('sha256').update(pubB64).digest('hex').slice(0, 16);
}

function localIps(): string[] {
  const out: string[] = [];
  for (const iface of Object.values(os.networkInterfaces())) {
    if (!iface) continue;
    for (const a of iface) {
      if (!a.internal && !a.address.startsWith('169.254')) out.push(a.address);
    }
  }
  return out;
}

export class PeerManager extends EventEmitter {
  private store: Store;
  private identity: IdentityKey;
  private discovery: DiscoveryService;
  private self: { id: string; name: string };
  private server: net.Server | null = null;
  private listenPort = DEFAULT_PORT;

  private contacts: ContactRecord[] = [];
  private conns = new Map<string, Conn>();
  private backoff = new Map<string, number>();
  private recv = new Map<string, RecvState>();
  private seen: string[] = [];
  private outbox: OutboxEntry[] = [];
  private transfers: TransferRecord[] = [];
  private resumeLocks = new Set<string>();
  private lanPeers: Peer[] = [];
  private started = false;
  /** 首次添加好友时暂存的共享密钥与强度，对方同意后写入联系人 */
  private pendingFriend = new Map<string, { sharedKey?: string; encStrength?: Strength }>();
  /** 收到的好友申请元数据（是否要求输入密钥、密钥校验值） */
  private incomingReq = new Map<string, { keyRequired: boolean; verifier?: string }>();
  private pendingDial = new Map<string, ReturnType<typeof setTimeout>>();
  /** 正在尝试连接的 peer（用于界面显示“连接中…”） */
  private dialing = new Set<string>();
  /** 最近一次拨号时间（“连接中…”状态在拨号结束后再保留一小段时间，避免界面闪烁） */
  private lastDialAttempt = new Map<string, number>();
  private lastMsgTs = 0;
  private nextTs(): number {
    const n = Date.now();
    this.lastMsgTs = n > this.lastMsgTs ? n : this.lastMsgTs + 1;
    return this.lastMsgTs;
  }
  /** 图片 / 视频代理文件：优先系统自带缩略图（视频封面），最长边 480px 的 JPEG；失败返回空，由渲染层回退取帧 */
  private async makePreview(filePath: string, id: string, name: string): Promise<string> {
    try {
      let img: NativeImage;
      if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(name)) {
        img = nativeImage.createFromPath(filePath);
      } else if (/\.(mp4|webm|mov|mkv|avi|m4v|ts|flv|wmv|mpg|mpeg|3gp)$/i.test(name)) {
        try { img = await nativeImage.createThumbnailFromPath(filePath, { width: 480, height: 480 }); } catch { return ''; }
      } else {
        return '';
      }
      if (!img || img.isEmpty()) return '';
      const s = img.getSize();
      const max = 480;
      const r = s.width > max || s.height > max ? Math.min(max / s.width, max / s.height) : 1;
      const small = r < 1
        ? img.resize({ width: Math.max(1, Math.round(s.width * r)), height: Math.max(1, Math.round(s.height * r)), quality: 'good' })
        : img;
      const out = this.store.previewPath(id + '.jpg');
      fs.writeFileSync(out, small.toJPEG(82));
      return out;
    } catch {
      return '';
    }
  }
  /** 当前加密配置：全局强度（连接密钥按好友关系单独保存） */
  private cryptoConfig: { strength: Strength } = { strength: DEFAULT_STRENGTH };
  /** 文字通道位置：0 = 与文件同一通道，1..100 = 独立通道（越大越独立） */
  private textChannel = 0;

  constructor(store: Store, discovery: DiscoveryService) {
    super();
    this.store = store;
    this.discovery = discovery;
    this.identity = store.getIdentity();
    this.self = { id: discovery.selfId, name: discovery.selfName };
    this.contacts = store
      .readJson<any[]>('contacts.json', [])
      .filter((c) => c.id !== this.self.id)
      .map((c) => {
        // 旧版 pskSeed 是“对方的本机密钥”，新模型改为双方共用的 sharedKey，旧字段直接丢弃
        const { pskSeed: _legacy, ...rest } = c || {};
        return rest.sharedKey ? { ...rest, sharedKey: decryptSecret(rest.sharedKey) } : rest;
      });
    this.seen = store.readJson<string[]>('seen.json', []);
    this.outbox = store.readJson<OutboxEntry[]>('outbox.json', []);
    this.transfers = store.readJson<TransferRecord[]>('transfers.json', []);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.listen();
    this.discovery.on('peers', (peers) => this.onLanPeers(peers));
    this.discovery.publish(this.listenPort);
    this.discovery.start();
    const dial = setInterval(() => this.dialLoop(), 3000);
    const presence = setInterval(() => this.presenceSweep(), 2000);
    presence.unref?.();
    dial.unref?.();
    const watchdog = setInterval(() => this.watchdog(), 10_000);
    watchdog.unref?.();
  }

  getSelfInfo(): { id: string; name: string; ips: string[]; avatar: string } {
    const prof = this.store.readJson<{ name?: string; avatar?: string }>('profile.json', {});
    if (prof.name) this.self.name = prof.name;
    return { id: this.self.id, name: this.self.name, ips: localIps(), avatar: prof.avatar || '' };
  }

  setSelfProfile(name: string, avatar: string): void {
    if (name.trim()) this.self.name = name.trim();
    this.store.writeJson('profile.json', { name: this.self.name, avatar });
  }

  shutdown(): void {
    for (const conn of this.conns.values()) {
      conn.timers.forEach(clearInterval);
      conn.channel.destroy();
    }
    this.conns.clear();
    this.server?.close();
    this.server = null;
  }

  // ── 联系人 ─────────────────────────────────────────────────────
  getContacts(): Contact[] {
    const now = Date.now();
    const connectingOf = (id: string): boolean =>
      !this.conns.has(id) && (this.dialing.has(id) || now - (this.lastDialAttempt.get(id) || 0) < 2500);
    const out: Contact[] = this.contacts.map(({ sharedKey, ...c }) => ({
      ...c,
      friend: true,
      online: this.conns.has(c.id),
      connecting: connectingOf(c.id),
      hasCustomKey: !!sharedKey,
      strength: this.conns.get(c.id)?.strength,
      enc: c.encStrength ?? this.cryptoConfig.strength,
    }));
    const friendIds = new Set(this.contacts.map((c) => c.id));
    for (const p of this.lanPeers) {
      if (!friendIds.has(p.id)) {
        out.push({
          ...p,
          friend: false,
          online: this.conns.has(p.id),
          connecting: connectingOf(p.id),
          lan: true,
        });
      }
    }
    return out.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  }

  private emitContacts(): void {
    this.emit('contacts', this.getContacts());
  }

  /** 添加好友：先加密握手，非好友则发送好友申请，对方同意后双方才互为好友（未经同意无法互传任何数据）
   *  key：可选的双向连接密钥；设置后对方同意申请时必须输入相同密钥，留空则使用默认加密直接连接 */
  async addFriend(host: string, port: number, key?: string, strength?: Strength): Promise<{ ok: boolean; pending?: boolean; error?: string }> {
    const encStrength = normalizeStrength(strength ?? this.cryptoConfig.strength);
    const keySeed = key && key.trim() ? pskSeedFromPassword(key.trim()) : null;
    const socket = net.createConnection({ host, port });
    socket.setTimeout(8000);
    // 新好友先以无密钥握手送达申请，好友关系建立后再按共享密钥重连；已是好友且带密钥时自动切换到该密钥
    const r = await clientHandshake(
      socket, this.identity, { ...this.self, port: this.listenPort },
      { strength: encStrength, candidates: keySeed ? [null, keySeed] : [null] },
    );
    socket.setTimeout(0);
    const fp = fingerprint(r.peerStaticPub);
    const existing = this.contacts.find((c) => c.id === r.peer.id);
    if (existing?.fp && fp !== existing.fp) {
      r.channel.destroy();
      this.emit('secwarn', { id: existing.id, name: existing.name });
      return { ok: false, error: '对方身份密钥已更改，连接已拒绝。请核实对方身份后重新添加好友。' };
    }
    if (existing) {
      if (keySeed && !existing.sharedKey) {
        r.channel.destroy();
        return { ok: false, error: '该好友当前没有设置连接密钥；如需更换密钥，请双方先删除好友后重新添加。' };
      }
      // 已是好友：更新地址后直接连接，连接密钥保持双方已有的共享密钥
      existing.host = host;
      existing.port = port;
      existing.name = r.peer.name;
      existing.fp = fp;
      existing.encStrength = r.strength;
      this.pendingFriend.delete(r.peer.id);
      this.saveContacts();
      this.attach(r.channel, r.peer, 'client', r.book!, fp, r.strength, { host, port, hasPsk: r.hasPsk });
      return { ok: true };
    }
    // 非好友：暂存共享密钥，待对方输入相同密钥并同意后写入联系人
    this.pendingFriend.set(r.peer.id, {
      sharedKey: keySeed ? keySeed.toString('base64') : undefined,
      encStrength: r.strength,
    });
    this.attach(r.channel, r.peer, 'client', r.book!, fp, r.strength, { host, port, hasPsk: r.hasPsk });
    this.sendFriendRequest(r.peer.id, keySeed);
    return { ok: true, pending: true };
  }

  /** 通过已有连接向对端发送好友申请（对方尚未同意前连接处于“申请中”状态） */
  private sendFriendRequest(peerId: string, keySeed?: Buffer | null): void {
    const conn = this.conns.get(peerId);
    if (!conn) return;
    const payload: any = { t: 'FREQ' };
    if (keySeed) {
      payload.kr = 1;
      payload.kv = pskVerifier(keySeed);
    }
    conn.channel.send({ json: payload });
    // 120 秒无响应自动断开，避免空挂连接（对方需要时间输入连接密钥）
    const timer = setTimeout(() => {
      const c = this.conns.get(conn.id);
      if (c === conn && !this.contacts.find((x) => x.id === conn.id)) {
        c.channel.destroy();
        this.pendingFriend.delete(conn.id);
        this.emit('frienddeny', { id: conn.id, name: conn.name });
      }
    }, 120_000);
    timer.unref?.();
    conn.timers.push(timer);
  }

  /** 处理收到的好友申请：同意后互加好友；拒绝则断开连接。带密钥的申请必须输入相同密钥才能同意 */
  respondFriendRequest(id: string, accept: boolean, key?: string): { success: boolean; error?: string } {
    const conn = this.conns.get(id);
    if (!conn) return { success: false, error: '对方连接已断开，请稍后重试' };
    if (!accept) {
      this.incomingReq.delete(id);
      try { conn.channel.send({ json: { t: 'FDEN' } }); } catch {}
      conn.channel.destroy();
      this.conns.delete(id);
      return { success: true };
    }
    if (this.contacts.find((c) => c.id === id)) {
      try { conn.channel.send({ json: { t: 'FACC' } }); } catch {}
      this.incomingReq.delete(id);
      return { success: true };
    }
    const req = this.incomingReq.get(id) || { keyRequired: false };
    let sharedKey: string | undefined;
    if (req.keyRequired) {
      const raw = typeof key === 'string' ? key.trim() : '';
      if (!raw) return { success: false, error: '对方给好友申请设置了连接密钥，请输入相同密钥' };
      const seed = pskSeedFromPassword(raw);
      let ok = false;
      try {
        const got = Buffer.from(pskVerifier(seed), 'base64');
        const expect = Buffer.from(req.verifier || '', 'base64');
        ok = expect.length === 32 && got.length === expect.length && crypto.timingSafeEqual(got, expect);
      } catch { ok = false; }
      if (!ok) return { success: false, error: '连接密钥不一致，无法同意该好友申请' };
      sharedKey = seed.toString('base64');
    }
    this.incomingReq.delete(id);
    this.contacts.push({
      id: conn.id, name: conn.name, host: conn.host || '', port: conn.port || 0, fp: conn.fp || '',
      sharedKey, encStrength: conn.strength,
    });
    this.saveContacts();
    try { conn.channel.send({ json: { t: 'FACC' } }); } catch {}
    this.emitContacts();
    if (sharedKey && !conn.hasPsk) {
      // 申请阶段走的是无密钥临时连接；同意后按共享密钥重新建立正式连接
      const timer = setTimeout(() => {
        const cur = this.conns.get(id);
        if (cur === conn) conn.channel.destroy();
      }, 300);
      timer.unref?.();
    }
    return { success: true };
  }

  private onFriendRequest(conn: Conn, body?: any): void {
    // 已是好友则直接确认（双方状态同步）
    if (this.contacts.find((c) => c.id === conn.id)) {
      try { conn.channel.send({ json: { t: 'FACC' } }); } catch {}
      return;
    }
    const keyRequired = !!body?.kr;
    const verifier = typeof body?.kv === 'string' ? body.kv : '';
    if (keyRequired && !verifier) {
      try { conn.channel.send({ json: { t: 'FDEN' } }); } catch {}
      try { conn.channel.destroy(); } catch {}
      return;
    }
    this.incomingReq.set(conn.id, { keyRequired, verifier: keyRequired ? verifier : undefined });
    this.emit('friendreq', { id: conn.id, name: conn.name, host: conn.host || '', port: conn.port || 0, keyRequired });
  }

  private onFriendAccept(conn: Conn): void {
    const meta = this.pendingFriend.get(conn.id);
    this.pendingFriend.delete(conn.id);
    const existing = this.contacts.find((c) => c.id === conn.id);
    if (!existing) {
      this.contacts.push({
        id: conn.id,
        name: conn.name,
        host: conn.host || '',
        port: conn.port || 0,
        fp: conn.fp || '',
        sharedKey: meta?.sharedKey,
        encStrength: meta?.encStrength ?? conn.strength,
      });
      this.saveContacts();
    } else if (meta) {
      // 双方同时互加时，联系人可能已由 respondFriendRequest 提前建立：合并本次的共享密钥与强度
      if (meta.sharedKey && !existing.sharedKey) existing.sharedKey = meta.sharedKey;
      if (meta.encStrength) existing.encStrength = meta.encStrength;
      this.saveContacts();
    }
    this.emit('friendaccept', { id: conn.id, name: conn.name });
    this.emitContacts();
    const contact = this.contacts.find((c) => c.id === conn.id);
    if (contact?.sharedKey && !conn.hasPsk) {
      // 申请阶段走的是无密钥临时连接；双方都保存共享密钥后关闭它，按密钥重新连接
      const timer = setTimeout(() => {
        const cur = this.conns.get(conn.id);
        if (cur === conn) conn.channel.destroy();
      }, 100);
      timer.unref?.();
    }
  }

  private onFriendDeny(conn: Conn): void {
    this.pendingFriend.delete(conn.id);
    this.incomingReq.delete(conn.id);
    this.emit('frienddeny', { id: conn.id, name: conn.name });
    try { conn.channel.destroy(); } catch {}
    this.conns.delete(conn.id);
  }

  /** 设置当前加密配置（仅全局强度；连接密钥按好友关系单独保存） */
  setCryptoConfig(cfg: { strength: Strength }): void {
    this.cryptoConfig = { strength: normalizeStrength(cfg.strength) };
  }

  /** 供界面显示：当前强度与是否启用自定义密钥（已无本机全局密钥） */
  getCryptoInfo(): { strength: Strength; hasCustomKey: boolean } {
    return { strength: this.cryptoConfig.strength, hasCustomKey: false };
  }

  /** 文字通道位置 0..100（0 = 与文件同通道，100 = 全独立） */
  setTextChannel(v: number): void {
    this.textChannel = Math.min(100, Math.max(0, Math.round(Number(v) || 0)));
  }

  /** 好友记录中的共享密钥种子 */
  private contactSeed(contact?: ContactRecord): Buffer | null {
    if (!contact?.sharedKey) return null;
    try {
      return Buffer.from(contact.sharedKey, 'base64');
    } catch {
      return null;
    }
  }

  /** 入站连接按对方 ID 查找已保存的共享密钥（双向共用同一把密钥） */
  private inboundPskForPeer(peerId: string, strength: Strength): Buffer | null {
    const seed = this.contactSeed(this.contacts.find((c) => c.id === peerId));
    return seed ? pskMaterial(seed, strength) : null;
  }

  removeFriend(id: string): void {
    this.contacts = this.contacts.filter((c) => c.id !== id);
    this.pendingFriend.delete(id);
    this.incomingReq.delete(id);
    this.saveContacts();
    const conn = this.conns.get(id);
    if (conn) {
      conn.channel.destroy();
      this.conns.delete(id);
    }
    this.emitContacts();
  }

  renameFriend(id: string, name: string): void {
    const c = this.contacts.find((x) => x.id === id);
    if (c && name.trim()) {
      c.name = name.trim();
      this.saveContacts();
      this.emitContacts();
    }
  }

  /** 设置连接某好友时使用的加密强度（= 对方强度；聊天页头部选择器） */
  setContactEncStrength(id: string, strength: Strength): void {
    const c = this.contacts.find((x) => x.id === id);
    if (!c) return;
    c.encStrength = normalizeStrength(strength);
    this.saveContacts();
    this.emitContacts();
  }

  private saveContacts(): void {
    this.store.writeJson('contacts.json', this.contacts.map((c) => (c.sharedKey ? { ...c, sharedKey: cryptSecret(c.sharedKey) } : c)));
  }

  // ── 监听 ───────────────────────────────────────────────────────
  private listen(): void {
    let port = Number(process.env.SECURE_TRANSFER_PORT) || DEFAULT_PORT;
    const tryPort = () => {
      const srv = net.createServer((sock) => this.onInbound(sock));
      srv.on('error', () => {
        port += 1; // 同机多实例：端口占用自动递增
        tryPort();
      });
      srv.listen(port, '::', () => {
        this.server = srv;
        this.listenPort = (srv.address() as net.AddressInfo).port;
        this.discovery.publish(this.listenPort);
      });
    };
    tryPort();
  }

  private async onInbound(socket: net.Socket): Promise<void> {
    try {
      const book: HaoMiBook = createBook();
      const strength = this.cryptoConfig.strength;
      const r = await serverHandshake(
        socket, this.identity, { ...this.self, port: this.listenPort }, book,
        { strength },
        (peerId) => this.inboundPskForPeer(peerId, strength),
      );
      const fp = fingerprint(r.peerStaticPub);
      const known = this.contacts.find((c) => c.id === r.peer.id);
      if (known?.fp && fp !== known.fp) {
        r.channel.destroy();
        this.emit('secwarn', { id: known.id, name: known.name });
        this.store.log('warn', `已拒绝 ${known.name || known.id} 的身份变更连接`);
        return;
      }
      this.attach(r.channel, r.peer, 'server', book, fp, r.strength, { hasPsk: r.hasPsk });
    } catch (e) {
      console.error('入站握手失败:', (e as Error).message);
      try { socket.destroy(); } catch {}
    }
  }

  // ── 外连与重连 ─────────────────────────────────────────────────
  /** 本机地址统一走回环（同机多实例 / 本机局域网地址，才能绕过防火墙） */
  private resolveHost(host: string): string {
    if (!host) return '';
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return host;
    const local = localIps();
    return local.includes(host) ? '127.0.0.1' : host;
  }

  /** 单次拨号：拨号循环、手动「连接」、发现到局域网设备后即时连接都复用它 */
  private async dialPeer(id: string, host: string, port: number): Promise<boolean> {
    if (id === this.self.id) return false;
    // 并发防护：同一联系人同一时刻只允许一条拨号（手动连接 / 拨号循环 / 局域网发现共用）
    if (this.dialing.has(id)) return false;
    const contact = this.contacts.find((c) => c.id === id);
    this.dialing.add(id);
    this.lastDialAttempt.set(id, Date.now());
    this.emitContacts();
    const socket = net.createConnection({ host, port });
    socket.setTimeout(6000);
    try {
      // 强度优先用「好友记录的强度」；连接密钥使用该好友的共享密钥（双方相同，无密钥则留空）
      const encStrength = normalizeStrength(contact?.encStrength ?? this.cryptoConfig.strength);
      const seed = this.contactSeed(contact);
      const r = await clientHandshake(
        socket, this.identity, { ...this.self, port: this.listenPort },
        { strength: encStrength, candidates: [seed] },
      );
      socket.setTimeout(0);
      const fp = fingerprint(r.peerStaticPub);
      if (contact?.fp && fp !== contact.fp) {
        r.channel.destroy();
        this.emit('secwarn', { id, name: contact.name });
        return false;
      }
      // 握手成功后回填对端实际强度，供聊天页强度选择器展示
      if (contact && contact.encStrength !== r.strength) {
        contact.encStrength = r.strength;
        this.saveContacts();
      }
      this.attach(r.channel, r.peer, 'client', r.book!, fp, r.strength, { host, port, hasPsk: r.hasPsk });
      this.backoff.set(id, 0);
      return true;
    } catch (e) {
      try { socket.destroy(); } catch {}
      throw e;
    } finally {
      this.dialing.delete(id);
      this.emitContacts();
    }
  }

  /** 手动连接（聊天页「连接」按钮） */
  async connectNow(peerId: string): Promise<{ success: boolean; pending?: boolean; error?: string }> {
    if (peerId === this.self.id) return { success: false, error: '不能连接本机自己' };
    if (this.conns.has(peerId)) return { success: true };
    if (this.dialing.has(peerId)) return { success: false, error: '正在连接，请稍候' };
    const contact = this.contacts.find((c) => c.id === peerId);
    const lan = this.lanPeers.find((p) => p.id === peerId);
    const host = this.resolveHost(contact?.host || lan?.host || '');
    const port = contact?.port || lan?.port || 0;
    if (!host || !port) return { success: false, error: '还没有对方的网络地址，请让对方先向你发起一次连接' };
    this.backoff.set(peerId, 0);
    try {
      const ok = await this.dialPeer(peerId, host, port);
      if (ok && !contact) {
        // 局域网设备：建立通道后发送好友申请，对方同意后才互加好友
        this.sendFriendRequest(peerId);
        this.emitContacts();
        return { success: true, pending: true };
      }
      this.emitContacts();
      return ok ? { success: true } : { success: false, error: '连接失败，对方可能不在线' };
    } catch (e: any) {
      this.backoff.set(peerId, 2000);
      const msg = String(e?.message || '');
      if (msg.includes('密钥')) return { success: false, error: msg };
      // 常见于对方换网后地址过期：告知会自动重试，并提示反向连接兜底
      return { success: false, error: '连接失败，将自动重试；若对方在线仍连不上，可让对方先向你发起一次连接' };
    }
  }

  /** 局域网发现到设备后 600ms 内立即拨号（上线监测：好友一上线就直连）；未加好友的设备不自动连接 */
  private scheduleDial(id: string, host: string, port: number): void {
    if (id === this.self.id) return;
    if (this.conns.has(id) || this.dialing.has(id) || !host || !port) return;
    if (!this.contacts.find((c) => c.id === id)) return;
    const old = this.pendingDial.get(id);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      this.pendingDial.delete(id);
      if (this.conns.has(id)) return;
      const h = this.resolveHost(host);
      if (!h || !port) return;
      this.dialPeer(id, h, port)
        .then((ok) => { if (ok) this.emitContacts(); })
        .catch(() => { this.backoff.set(id, 2000); });
    }, 600);
    timer.unref?.();
    this.pendingDial.set(id, timer);
  }

  /** 局域网在线监测：每 2 秒对已发现且已是好友的设备发起一次快速拨号 */
  private presenceSweep(): void {
    for (const p of this.lanPeers) {
      if (p.id === this.self.id || this.conns.has(p.id)) continue;
      if (!this.contacts.find((c) => c.id === p.id)) continue;
      this.scheduleDial(p.id, p.host, p.port);
    }
  }

  private async dialLoop(): Promise<void> {
    // 只对已同意的好友自动重连；局域网陌生设备需手动发起好友申请
    // 注意：退避时间到 0 必须再次拨号——否则拨一次失败后就永远停拨，
    // 对方之后上线也发现不了（一端上线另一端必须能自动感知）
    // 各联系人并发拨号，避免单个 6s 超时拖慢整轮（串行会导致多人时永远排不上队）
    const targets = this.contacts.map((c) => ({ id: c.id, host: c.host, port: c.port }));
    await Promise.allSettled(targets.map(async (t) => {
      if (t.id === this.self.id || this.conns.has(t.id) || this.dialing.has(t.id)) return;
      const delay = this.backoff.get(t.id) ?? 0;
      if (delay > 0) {
        this.backoff.set(t.id, Math.max(delay - DIAL_INTERVAL, 0));
        return;
      }
      const host = this.resolveHost(t.host);
      if (!host || !t.port) return;
      try {
        await this.dialPeer(t.id, host, t.port);
      } catch {
        // 拨号失败后退避 3 秒，随后持续重试，直到对方上线
        this.backoff.set(t.id, 3000);
      }
    }));
  }

  // ── 连接注册 / 去重 / 心跳 ─────────────────────────────────────
  private attach(
    channel: SecureChannel,
    peer: { id: string; name: string; port?: number },
    role: 'client' | 'server',
    book: HaoMiBook,
    fp: string,
    strength: Strength,
    extra?: { host?: string; port?: number; hasPsk?: boolean },
  ): void {
    // 防御：同机自连接（历史遗留的好友记录等）直接拒绝，避免自连风暴
    if (peer.id === this.self.id) {
      channel.destroy();
      return;
    }
    const old = this.conns.get(peer.id);
    // 双向同时连接去重：ID 较大方保留“服务端”连接，ID 较小方保留“客户端”连接。
    // 无旧连接时先接受，偏好角色的连接到达后再替换。
    const keepThis = role === 'server'
      ? this.self.id > peer.id
      : this.self.id < peer.id;
    if (old && !keepThis) {
      channel.destroy();
      return;
    }
    if (old && keepThis) {
      old.channel.destroy();
      this.conns.delete(peer.id);
    }

    // 已知好友：server 侧用实际来源地址回填（双方都能主动重连）
    const contact = this.contacts.find((c) => c.id === peer.id);
    if (contact) {
      if (role === 'server' && channel.remoteHost) {
        contact.host = channel.remoteHost;
        contact.port = peer.port || contact.port;
        contact.fp = fp;
        contact.name = contact.name || peer.name;
        this.saveContacts();
      }
    }
    // 非好友不自动持久化：必须先通过好友申请同意（否则任何人连上来都会自动变成好友）

    const conn: Conn = {
      id: peer.id,
      name: peer.name,
      channel,
      role,
      book,
      strength,
      lastActive: Date.now(),
      timers: [],
      host: role === 'client' ? (extra?.host || '') : (channel.remoteHost || ''),
      port: role === 'client' ? (extra?.port || peer.port || 0) : (peer.port || 0),
      fp,
      hasPsk: !!extra?.hasPsk,
    };
    this.conns.set(peer.id, conn);
    this.backoff.set(peer.id, 0);
    this.store.log('info', `连接建立 ${role === 'client' ? '→' : '←'} ${peer.name || peer.id} (${conn.host || channel.remoteHost || '未知地址'})`);

    channel.on('message', (m: WireMessage) => {
      conn.lastActive = Date.now();
      this.onMessage(conn, m).catch((e) => console.error('消息处理失败:', e));
    });
    // 只处理“自己”的关闭事件：双向同时建连去重时，旧连接迟到的 close 不能误删新连接
    channel.on('close', () => {
      if (this.conns.get(conn.id) === conn) this.onConnClose(conn.id);
    });
    channel.on('error', (e) => console.error('通道错误:', e.message));

    const ping = setInterval(() => {
      if (channel.isClosed) return;
      try {
        channel.send({ json: { t: 'PING' } });
      } catch {}
    }, PING_INTERVAL);
    ping.unref?.();
    conn.timers.push(ping);

    this.emitContacts();
    this.onSessionReady(conn).catch((e) => console.error('会话恢复失败:', e));
  }

  private onConnClose(id: string): void {
    const conn = this.conns.get(id);
    if (!conn) return;
    conn.timers.forEach(clearInterval);
    this.conns.delete(id);
    this.incomingReq.delete(id);
    this.backoff.set(id, 0);
    this.store.log('warn', `连接断开 ${conn.name || id}`);
    // 断线后立即安排一次快速重连（对方重新上线可秒连）
    const c = this.contacts.find((x) => x.id === id);
    if (c) this.scheduleDial(c.id, c.host, c.port);
    // 中断的接收分片保留，等待重连续传
    this.emitContacts();
  }

  private watchdog(): void {
    const now = Date.now();
    for (const conn of this.conns.values()) {
      if (now - conn.lastActive > DEAD_TIMEOUT) {
        conn.channel.destroy();
      }
    }
  }

  private onLanPeers(peers: Peer[]): void {
    this.lanPeers = peers;
    // 已加好友：发现更可靠的地址则更新；未连接则立即拨号（上线监测）。未加好友的设备只展示、不自动连接
    for (const p of peers) {
      const c = this.contacts.find((x) => x.id === p.id);
      if (c && (c.host !== p.host || c.port !== p.port)) {
        c.host = p.host;
        c.port = p.port;
        this.saveContacts();
      }
      if (c && !this.conns.has(p.id)) this.scheduleDial(p.id, p.host, p.port);
    }
    this.emitContacts();
  }

  // ── 会话就绪：重投文字 / 续传文件 ─────────────────────────────
  private async onSessionReady(conn: Conn): Promise<void> {
    const pendingText = this.outbox.filter((o) => o.peer === conn.id);
    for (const o of pendingText) {
      try {
        conn.channel.sendText({ t: 'TEXT', id: o.id, ts: o.ts, name: o.name, text: haomiEncipher(o.text, conn.book) }, this.textChannel);
        this.updateOutHistory(conn.id, o.id, 'sent');
      } catch {}
    }
    // 断点续传：未发完的重发数据；数据已全部发出但完成通知（FDONE）没送达的补发通知
    for (const tr of this.transfers.filter((t) => t.peer === conn.id)) {
      this.resumeTransfer(conn, tr).catch((e) => console.error('续传失败:', e));
    }
  }

  // ── 消息分发 ───────────────────────────────────────────────────
  private async onMessage(conn: Conn, m: WireMessage): Promise<void> {
    const body: any = 'json' in m ? m.json : m.header;
    switch (body.t) {
      case 'PING':
        conn.channel.send({ json: { t: 'PONG' } });
        return;
      case 'PONG':
        return;
      case 'TEXT':
        this.onText(conn, body);
        return;
      case 'TACK':
        this.updateOutHistory(conn.id, body.id, 'delivered');
        this.removeOutbox(body.id);
        return;
      case 'TREAD':
        this.updateOutHistory(conn.id, body.id, 'read');
        return;
      case 'FOFFER':
        await this.onFileOffer(conn, body);
        return;
      case 'FREQ':
        this.onFriendRequest(conn, body);
        return;
      case 'FACC':
        this.onFriendAccept(conn);
        return;
      case 'FDEN':
        this.onFriendDeny(conn);
        return;
      case 'FACCEPT':
        // streamOut 内的监听器负责消费续传起点
        return;
      case 'FREJECT':
        this.failTransfer(body.id, '对方拒绝接收');
        return;
      case 'FDATA':
        this.onFileData(conn, body, (m as any).data as Buffer);
        return;
      case 'FACK':
        this.onFileAck(conn, body);
        return;
      case 'FDONE':
        await this.onFileDone(conn, body);
        return;
    }
  }

  // ── 文字 ───────────────────────────────────────────────────────
  private historyFile(peerId: string): string {
    return 'history/' + peerId.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json';
  }

  private loadHistory(peerId: string): ChatMsg[] {
    return this.store.readJson<ChatMsg[]>(this.historyFile(peerId), []);
  }

  private saveHistory(peerId: string, list: ChatMsg[]): void {
    this.store.writeJson(this.historyFile(peerId), list);
  }

  getHistory(peerId: string): ChatMsg[] {
    return this.loadHistory(peerId);
  }

  private pushHistory(peerId: string, msg: ChatMsg): void {
    const list = this.loadHistory(peerId);
    const idx = list.findIndex((x) => x.id === msg.id);
    if (idx >= 0) list[idx] = msg;
    else list.push(msg);
    this.saveHistory(peerId, list);
  }

  private updateOutHistory(peerId: string, id: string, status: ChatMsg['status']): void {
    const list = this.loadHistory(peerId);
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) {
      list[idx].status = status;
      this.saveHistory(peerId, list);
      this.emit('chat-status', { peer: peerId, id, status });
    }
  }

  private removeOutbox(id: string): void {
    const n = this.outbox.filter((o) => o.id !== id);
    if (n.length !== this.outbox.length) {
      this.outbox = n;
      this.store.writeJson('outbox.json', this.outbox);
    }
  }

  sendText(peerId: string, text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    // 非好友（申请未通过）不能发消息
    if (!this.contacts.find((c) => c.id === peerId)) return;
    const id = uuidv4();
    const ts = this.nextTs();
    const msg: ChatMsg = {
      id, peer: peerId, dir: 'out', ts, text: trimmed,
      status: this.conns.has(peerId) ? 'sending' : 'failed',
      name: this.self.name,
    };
    this.pushHistory(peerId, msg);
    this.emit('chat', msg);

    // 离线也暂存，上线后自动重投；同时给出失败提示
    this.outbox.push({ id, peer: peerId, ts, text: trimmed, name: this.self.name });
    this.store.writeJson('outbox.json', this.outbox);

    const conn = this.conns.get(peerId);
    if (!conn) {
      this.emit('chat-status', { peer: peerId, id, status: 'failed' });
      return;
    }
    try {
      conn.channel.sendText(
        { t: 'TEXT', id, ts, name: this.self.name, text: haomiEncipher(trimmed, conn.book) },
        this.textChannel,
      );
      this.updateOutHistory(peerId, id, 'sent');
    } catch {
      this.emit('chat-status', { peer: peerId, id, status: 'failed' });
    }
  }

  private onText(conn: Conn, body: { id: string; ts: number; name: string; text: string }): void {
    // 非好友（申请未通过）的消息一律丢弃，避免陌生内容进入聊天记录
    if (!this.contacts.find((c) => c.id === conn.id)) return;
    if (this.seen.includes(body.id)) {
      conn.channel.send({ json: { t: 'TACK', id: body.id } });
      return;
    }

    let text: string;
    try {
      text = haomiDecipher(body.text, conn.book);
    } catch {
      // 解不开先不回执，保留发送方待投队列；旧格式/密钥不一致时不会静默丢消息
      this.emit('secwarn', { id: conn.id, name: conn.name });
      return;
    }
    conn.channel.send({ json: { t: 'TACK', id: body.id } });
    this.seen.push(body.id);
    if (this.seen.length > SEEN_CAP) this.seen = this.seen.slice(-SEEN_CAP);
    this.store.writeJson('seen.json', this.seen);

    const msg: ChatMsg = {
      id: body.id, peer: conn.id, dir: 'in', ts: body.ts, text,
      status: 'delivered', name: body.name || conn.name,
    };
    this.pushHistory(conn.id, msg);
    this.emit('chat', msg);
  }

  markRead(peerId: string): void {
    const conn = this.conns.get(peerId);
    if (!conn) return;
    const list = this.loadHistory(peerId);
    for (const m of list) {
      if (m.dir === 'in' && m.status !== 'read') {
        m.status = 'read';
        try { conn.channel.send({ json: { t: 'TREAD', id: m.id } }); } catch {}
      }
    }
    this.saveHistory(peerId, list);
  }

  // ── 文件：发送 ─────────────────────────────────────────────────
  private emitFile(p: FileProgress): void {
    this.emit('file', p);
  }

  /** 传输中心快照：持久化的断点续传记录（等待重连续传） */
  listTransfers(): FileProgress[] {
    return this.transfers.map((t) => {
      const c = this.contacts.find((x) => x.id === t.peer);
      return {
        id: t.id,
        name: t.name,
        percent: t.size ? Math.min(99, Math.round((t.sent / t.size) * 100)) : 0,
        bytes: t.sent,
        size: t.size,
        direction: 'out' as const,
        status: 'waiting' as const,
        error: t.sent >= t.size ? '已发完，等待补发完成确认' : t.sent > 0 ? '连接中断，重连后自动续传' : '等待对方上线后续传',
        peerName: c?.name || t.peer,
      };
    });
  }

  /** 返回是否受理：离线/非好友/文件无效等路径直接以失败传输记录结束（与 v5.4.1.0 机制一致） */
  async sendFile(peerId: string, filePath: string, opts?: { kind?: 'voice'; secs?: number }): Promise<{ ok: boolean; error?: string }> {
    const contact = this.contacts.find((c) => c.id === peerId);
    // 非好友（申请未通过）不能发文件
    if (!contact) {
      this.emitFile({
        id: uuidv4(), name: path.basename(filePath), percent: 0, bytes: 0, size: 0,
        direction: 'out', status: 'failed', error: '对方还不是好友，请先通过好友申请', peerName: peerId,
      });
      return { ok: false, error: '对方还不是好友，请先通过好友申请' };
    }
    const conn = this.conns.get(peerId);
    if (!conn) {
      // 未连接：直接以失败传输记录结束
      this.emitFile({
        id: uuidv4(), name: path.basename(filePath), percent: 0, bytes: 0, size: 0,
        direction: 'out', status: 'failed', error: '对方不在线，文件未发送', peerName: contact.name,
      });
      return { ok: false, error: '对方不在线，文件未发送' };
    }
    let localPath = filePath;
    let displayName = path.basename(filePath);
    if (/^https?:\/\//i.test(filePath)) {
      const r = await fetch(filePath);
      if (!r.ok || !r.body) throw new Error('云端文件下载失败: HTTP ' + r.status);
      displayName = path.basename(new URL(filePath).pathname) || 'download';
      localPath = path.join(os.tmpdir(), 'st-' + uuidv4() + '-' + displayName);
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(localPath);
        (r.body as any).pipe(ws);
        ws.on('finish', resolve);
        ws.on('error', reject);
      });
    }
    const stat = fs.statSync(localPath);
    const id = uuidv4();
    const msgTs = this.nextTs();
    const record: TransferRecord = {
      id, peer: peerId, path: localPath, name: displayName, size: stat.size, sent: 0,
      kind: opts?.kind === 'voice' ? 'voice' : 'file', ts: msgTs,
    };
    if (record.kind === 'voice') record.secs = Math.max(1, Math.round(opts?.secs || 1));
    this.transfers.push(record);
    this.saveTransfers();
    this.emitFile({
      id, name: displayName, percent: 0, bytes: 0, size: stat.size,
      direction: 'out', status: 'waiting', peerName: conn.name,
    });
    // 文件邀约由 streamOut 注册接收响应监听后发出，避免本机回环过快时漏掉 FACCEPT
    // 发送侧同步落一条气泡消息（语音/文件），聊天流呈现气泡，双击打开本地文件
    const msg: ChatMsg = {
      id, peer: peerId, dir: 'out', ts: msgTs, text: '',
      status: 'sending', name: this.self.name,
      kind: record.kind, file: localPath, secs: record.secs,
      size: stat.size, preview: await this.makePreview(localPath, id, displayName),
    };
    this.pushHistory(peerId, msg);
    this.emit('chat', msg);
    this.store.log('info', `发送开始 ${displayName} (${stat.size}B) → ${conn.name}`);
    this.streamOut(conn, record, localPath, () => {
      conn.channel.send({ json: { t: 'FOFFER', id, name: displayName, size: stat.size, kind: record.kind, secs: record.secs, ts: msgTs } });
    }).catch((e) => this.failTransfer(id, e.message));
    return { ok: true };
  }

  private saveTransfers(): void {
    try {
      this.store.writeJson('transfers.json', this.transfers);
    } catch (e: any) {
      // 持久化失败不能中断传输或拖垮主进程
      this.store.log('warn', '保存传输记录失败: ' + (e?.message || e));
    }
  }

  /** 发送缓存镜像路径：边发边把未传部分从尾到头缓存到这里，源文件丢失时可续传 */
  private sendMirrorPath(id: string): string {
    return this.store.partPath(id) + '.send';
  }

  /**
   * 收缩发送缓存：镜像只保留 [sent, size) 未传区间（重写为相对偏移存储），
   * 已发出的部分随之释放。失败不致命，缓存顶多多占些空间。
   */
  private shrinkMirror(tr: TransferRecord): void {
    const m = this.sendMirrorPath(tr.id);
    try {
      if (!fs.existsSync(m)) return;
      const base = tr.base ?? 0;
      if (tr.sent <= base) return; // 没比镜像起点多传出任何内容
      const end = tr.size - base;
      const start = tr.sent - base;
      const tmp = m + '.tmp';
      const rfd = fs.openSync(m, 'r');
      const wfd = fs.openSync(tmp, 'w');
      const B = 1024 * 1024;
      const buf = Buffer.allocUnsafe(B);
      let p = start;
      let w = 0;
      try {
        while (p < end) {
          const n = fs.readSync(rfd, buf, 0, Math.min(B, end - p), p);
          if (n <= 0) break;
          fs.writeSync(wfd, buf, 0, n, w);
          w += n;
          p += n;
        }
      } finally {
        fs.closeSync(rfd);
        fs.closeSync(wfd);
      }
      fs.renameSync(tmp, m);
      tr.base = tr.sent;
      this.store.log('info', `发送缓存收缩 ${tr.name}: 保留未传部分 ${tr.sent}/${tr.size}`);
    } catch (e: any) {
      this.store.log('warn', `发送缓存收缩失败 ${tr.name}: ${e?.message || e}`);
    }
  }

  /** 源文件丢失时用发送镜像续传；镜像也没有则走报错通道（界面可见） */
  private resolveSendSource(tr: TransferRecord): string | null {
    if (fs.existsSync(tr.path)) return tr.path;
    const m = this.sendMirrorPath(tr.id);
    if (fs.existsSync(m)) {
      this.store.log('warn', `原文件不在原目录，改用发送缓存续传 ${tr.name}`);
      return m;
    }
    return null;
  }

  private async resumeTransfer(conn: Conn, tr: TransferRecord): Promise<void> {
    if (this.resumeLocks.has(tr.id)) return;
    this.resumeLocks.add(tr.id);
    try {
      const src = this.resolveSendSource(tr);
      if (!src) {
        this.failTransfer(tr.id, '原文件不在原目录，也没有未发完的缓存，无法续传');
        return;
      }
      // 数据已全部发出（上次断在完成确认前）：只补发 FDONE，让对方完成校验落盘
      if (tr.sent >= tr.size) {
        const sha = await this.hashFile(src);
        conn.channel.send({ json: { t: 'FDONE', id: tr.id, sha } });
        this.store.log('info', `续传补发完成通知 ${tr.name} (${tr.id})`);
        this.finishTransfer(tr, conn.name);
        return;
      }
      this.store.log('info', `续传发起 ${tr.name} 从 ${tr.sent}/${tr.size}`);
      await this.streamOut(conn, tr, src, () => {
        conn.channel.send({ json: { t: 'FOFFER', id: tr.id, name: tr.name, size: tr.size, kind: tr.kind, secs: tr.secs, ts: tr.ts } });
      });
    } catch (e: any) {
      this.failTransfer(tr.id, e?.message || '续传失败');
    } finally {
      this.resumeLocks.delete(tr.id);
    }
  }

  /**
   * 边发边缓存：发送循环从头发块，缓存任务同时从尾到头把未传部分写进镜像。
   * 源文件随时被删/移动都不丢数据——发送读源失败即改读镜像；镜像缺失则报错。
   * 传出去的部分不留在镜像里（中断时收缩镜像，完成后删除）。
   */
  private async streamOut(conn: Conn, tr: TransferRecord, src: string, announce?: () => void): Promise<void> {
    // 先挂响应监听，再发文件邀约，避免极快回环时错过 FACCEPT
    const accepted = new Promise<number>((resolve, reject) => {
      const onMsg = (m: WireMessage) => {
        const b: any = 'json' in m ? m.json : m.header;
        if (b.id === tr.id && b.t === 'FACCEPT') {
          cleanup();
          resolve(b.from);
        } else if (b.id === tr.id && b.t === 'FREJECT') {
          cleanup();
          reject(new Error('对方拒绝接收'));
        }
      };
      const onClose = () => { cleanup(); reject(new Error('连接中断，等待重连续传')); };
      const cleanup = () => {
        conn.channel.removeListener('message', onMsg);
        conn.channel.removeListener('close', onClose);
      };
      conn.channel.on('message', onMsg);
      conn.channel.on('close', onClose);
      setTimeout(() => { cleanup(); reject(new Error('接收方响应超时')); }, 30_000);
    });
    announce?.();
    const from = await accepted;

    // 续传起点以接收方实际落盘大小为准（未确认的数据重发）
    tr.sent = from;
    const mirror = this.sendMirrorPath(tr.id);
    const fromMirror = src === mirror;
    const base = tr.base ?? 0; // 镜像内 offset k 对应原文件 offset base+k
    // 缓存水位：镜像中「偏移 >= covered」的部分已写入；镜像模式整个文件都已在缓存里
    let covered = fromMirror ? base : tr.size;
    const fd = fs.openSync(src, 'r');
    let mfd = -1;
    let acked = tr.sent;
    let lastSaved = tr.sent; // 传输记录持久化节流：每 2MB 写一次盘

    // 缓存任务（从尾到头）：只在用源文件发送时运行；镜像模式数据本来就在缓存里
    if (!fromMirror) {
      try {
        mfd = fs.openSync(mirror, 'w');
        const MR = 1024 * 1024; // 缓存块 1MB
        void (async () => {
          try {
            while (covered > tr.sent) {
              const want = Math.min(MR, covered - tr.sent);
              const pos = covered - want;
              const buf = Buffer.allocUnsafe(want);
              const n = fs.readSync(fd, buf, 0, want, pos);
              // 镜像按相对偏移存储（镜像内 offset = 原文件 offset - base）
              if (n > 0) fs.writeSync(mfd, buf, 0, n, pos - base);
              covered = pos;
            }
          } catch (e: any) {
            // 源文件中途丢失：镜像保留已缓存部分，发送循环会切换到镜像
            this.store.log('warn', `发送缓存任务中断 ${tr.name}: ${e?.message || e}`);
          }
        })();
      } catch {
        // 镜像打不开不影响发送，只失去容灾能力
        this.store.log('warn', `无法创建发送缓存 ${tr.name}`);
      }
    }

    /** 读一块：优先源文件；失败改读镜像；镜像还没缓存到该区间就等（最多 10s） */
    const readAt = (pos: number, len: number): Buffer => {
      const buf = Buffer.allocUnsafe(len);
      try {
        const n = fs.readSync(fd, buf, 0, len, pos);
        return buf.subarray(0, Math.max(n, 0));
      } catch {
        if (mfd < 0) throw new Error('原文件不可读，且没有发送缓存可用');
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          if (pos >= covered) {
            try {
              const n = fs.readSync(mfd, buf, 0, len, pos - base);
              return buf.subarray(0, Math.max(n, 0));
            } catch {
              if (!fs.existsSync(mirror)) throw new Error('发送缓存已损坏，无法续传');
            }
          }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        }
        throw new Error('发送缓存写入超时，无法续传');
      }
    };

    let done = false;
    try {
      this.emitFile({
        id: tr.id, name: tr.name, percent: Math.round((tr.sent / tr.size) * 100),
        bytes: tr.sent, size: tr.size, direction: 'out', status: 'transferring', peerName: conn.name,
      });
      while (tr.sent < tr.size) {
        const n0 = readAt(tr.sent, CHUNK);
        const n = n0.length;
        if (n === 0) throw new Error('读取不到文件数据，可能已被其他程序修改');
        const off = tr.sent;
        while (tr.sent + n - acked > WINDOW) {
          await new Promise<void>((resolve) => {
            const onMsg2 = (m: WireMessage) => {
              const b: any = 'json' in m ? m.json : m.header;
              if (b.t === 'FACK' && b.id === tr.id) {
                acked = Math.max(acked, b.recv);
                conn.channel.removeListener('message', onMsg2);
                resolve();
              }
            };
            conn.channel.on('message', onMsg2);
            setTimeout(() => { conn.channel.removeListener('message', onMsg2); resolve(); }, 5000);
          });
        }
        conn.channel.send({ header: { t: 'FDATA', id: tr.id, off }, data: n0 });
        tr.sent += n;
        if (tr.sent % (256 * 1024) < CHUNK) {
          this.emitFile({
            id: tr.id, name: tr.name, percent: Math.round((tr.sent / tr.size) * 100),
            bytes: tr.sent, size: tr.size, direction: 'out', status: 'transferring', peerName: conn.name,
          });
          // 降低落盘频率，避免杀软锁文件导致 writeJson 反复重试
          if (tr.sent - lastSaved >= 2 * 1024 * 1024) {
            lastSaved = tr.sent;
            this.saveTransfers();
          }
        }
      }
      const sha = fromMirror
        ? (tr.sent === 0 && base === 0 ? await this.hashFile(src) : '')
        : await this.hashFile(src);
      conn.channel.send({ json: { t: 'FDONE', id: tr.id, sha } });
      this.finishTransfer(tr, conn.name);
      done = true;
    } finally {
      try { fs.closeSync(fd); } catch {}
      try { if (mfd >= 0) fs.closeSync(mfd); } catch {}
      // 全部发完：发送缓存使命完成，删除（Windows 需先关句柄）
      if (done) { try { fs.unlinkSync(mirror); } catch {} }
    }
  }

  /** 发送完成：移除记录并通知界面 */
  private finishTransfer(tr: TransferRecord, peerName: string): void {
    this.transfers = this.transfers.filter((t) => t.id !== tr.id);
    this.saveTransfers();
    this.emitFile({
      id: tr.id, name: tr.name, percent: 100, bytes: tr.size, size: tr.size,
      direction: 'out', status: 'done', peerName,
    });
    if (tr.kind) this.updateOutHistory(tr.peer, tr.id, 'sent');
    this.store.log('info', `发送完成 ${tr.name}`);
  }

  private async hashFile(p: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      const s = fs.createReadStream(p);
      s.on('data', (c) => h.update(c));
      s.on('end', () => resolve(h.digest('hex')));
      s.on('error', reject);
    });
  }

  private failTransfer(id: string, error: string): void {
    const tr = this.transfers.find((t) => t.id === id);
    if (!tr) return;
    // 传一部分删一部分：把发送缓存收缩为「未传区间」，已传出的数据不再占用缓存
    this.shrinkMirror(tr);
    // 数据已全部发出但完成确认没送达：保留记录，等重连后补发 FDONE
    if (tr.sent >= tr.size) {
      this.saveTransfers();
      this.store.log('warn', `发送中断（已发完待确认） ${tr.name}: ${error}`);
      this.emitFile({
        id, name: tr.name, percent: 99, bytes: tr.sent, size: tr.size, direction: 'out',
        status: 'waiting', error: '连接中断，重连后自动续传',
      });
      return;
    }
    if (tr.sent > 0) {
      // 已传一部分：保留记录，等会话恢复自动续传
      this.saveTransfers();
      this.store.log('warn', `发送中断（${tr.sent}/${tr.size}） ${tr.name}: ${error}`);
      this.emitFile({
        id, name: tr.name, percent: Math.round((tr.sent / tr.size) * 100),
        bytes: tr.sent, size: tr.size, direction: 'out',
        status: 'waiting', error: '连接中断，重连后自动续传',
      });
      return;
    }
    this.transfers = this.transfers.filter((t) => t.id !== id);
    this.saveTransfers();
    this.store.log('error', `发送失败 ${tr?.name || id}: ${error}`);
    this.emitFile({
      id, name: tr?.name || id, percent: 0, bytes: 0, size: tr?.size || 0,
      direction: 'out', status: 'failed', error,
    });
    if (tr?.kind) this.updateOutHistory(tr.peer, id, 'failed');
  }

  // ── 文件：接收 ─────────────────────────────────────────────────
  // 好友之间免二次确认：文件/语音到达后直接自动接收（只有通过好友申请的对端才能建立连接）

  private async onFileOffer(conn: Conn, body: { id: string; name: string; size: number; kind?: 'voice' | 'file'; secs?: number; ts?: number }): Promise<void> {
    // 只有已同意的好友才能自动接收；非好友（申请未通过）一律拒绝，不做任何二次确认弹窗
    if (!this.contacts.find((c) => c.id === conn.id)) {
      conn.channel.send({ json: { t: 'FREJECT', id: body.id } });
      return;
    }
    // 气泡类型仅来自 FOFFER 显式声明：语音按钮发的=voice（语音气泡），手动发文件=file（文件气泡）；
    // 旧版本不带标记，按 file 气泡呈现
    const kind = body.kind === 'voice' ? 'voice' as const : 'file' as const;
    const secs = kind === 'voice' ? Math.max(1, Math.round(body.secs || 1)) : undefined;
    // 按 FOFFER 到达顺序先落占位消息：并发传输完成顺序不定，这样聊天流顺序与发送顺序一致
    const ts = Number(body.ts) || Date.now();
    if (!this.loadHistory(conn.id).some((m) => m.id === body.id)) {
      const placeholder: ChatMsg = {
        id: body.id, peer: conn.id, dir: 'in', ts, text: '', status: 'delivered',
        name: conn.name, kind, secs, size: body.size, fname: body.name, pending: true,
      };
      this.pushHistory(conn.id, placeholder);
      this.emit('chat', placeholder);
    }
    const partPath = this.store.partPath(body.id);
    if (fs.existsSync(partPath)) {
      // 断点续传：此前已接收过，自动续传
      const resume = fs.statSync(partPath).size;
      await this.openRecv(body.id, body.name, body.size, partPath, resume, kind, secs);
      conn.channel.send({ json: { t: 'FACCEPT', id: body.id, from: resume } });
      return;
    }
    await this.openRecv(body.id, body.name, body.size, partPath, 0, kind, secs);
    conn.channel.send({ json: { t: 'FACCEPT', id: body.id, from: 0 } });
  }

  private async openRecv(id: string, name: string, size: number, partPath: string, resume: number, kind?: 'voice' | 'file', secs?: number): Promise<void> {
    const fd = fs.openSync(partPath, resume > 0 ? 'a' : 'w');
    const hash = crypto.createHash('sha256');
    if (resume > 0) {
      await new Promise<void>((resolve, reject) => {
        const s = fs.createReadStream(partPath);
        s.on('data', (c) => hash.update(c));
        s.on('end', () => resolve());
        s.on('error', reject);
      });
    }
    this.recv.set(id, {
      name, size, received: resume, partPath, fd, hash, lastAck: resume, kind, secs,
    });
  }

  private onFileData(conn: Conn, body: { id: string; off: number }, data: Buffer): void {
    const st = this.recv.get(body.id);
    if (!st || st.fd === null) return;
    if (body.off !== st.received) {
      conn.channel.send({ json: { t: 'FACCEPT', id: body.id, from: st.received } });
      return;
    }
    fs.writeSync(st.fd, data);
    st.hash.update(data);
    st.received += data.length;
    if (st.received - st.lastAck >= ACK_EVERY || st.received >= st.size) {
      st.lastAck = st.received;
      conn.channel.send({ json: { t: 'FACK', id: body.id, recv: st.received } });
      this.emitFile({
        id: body.id, name: st.name, percent: Math.round((st.received / st.size) * 100),
        bytes: st.received, size: st.size, direction: 'in', status: 'transferring', peerName: conn.name,
      });
    }
  }

  private onFileAck(_conn: Conn, _body: { id: string; recv: number }): void {
    // 窗口推进已在 streamOut 内处理；此处仅同步进度
  }

  private async onFileDone(conn: Conn, body: { id: string; sha: string }): Promise<void> {
    const st = this.recv.get(body.id);
    if (!st) return;
    if (st.fd !== null) {
      fs.closeSync(st.fd);
      st.fd = null;
    }
    const actual = st.hash.digest('hex');
    // 空 sha = 发送端源文件丢失、用发送缓存续传（无法提供完整校验值），跳过校验直接落盘
    if (body.sha && actual !== body.sha) {
      this.recv.delete(body.id);
      try { fs.unlinkSync(st.partPath); } catch {}
      this.emitFile({
        id: body.id, name: st.name, percent: 0, bytes: 0, size: st.size,
        direction: 'in', status: 'failed', error: '校验失败（SHA-256 不一致）', peerName: conn.name,
      });
      this.markRecvFailed(conn.id, body.id);
      this.store.log('error', `接收校验失败 ${st.name}（SHA-256 不一致）`);
      return;
    }
    const dest = this.uniquePath(st.name);
    try {
      fs.renameSync(st.partPath, dest);
    } catch (e: any) {
      if (e.code !== 'EXDEV') throw e;
      // 分片与下载目录不在同一卷（如下载目录重定向到其他盘）：复制后删除
      fs.copyFileSync(st.partPath, dest);
      fs.unlinkSync(st.partPath);
    }
    this.recv.delete(body.id);
    this.emitFile({
      id: body.id, name: st.name, percent: 100, bytes: st.size, size: st.size,
      direction: 'in', status: 'done', peerName: conn.name, savePath: dest,
    });
    // 落盘后更新占位气泡为完整消息（保留 FOFFER 时的顺序与时间）
    if (st.kind) {
      const old = this.loadHistory(conn.id).find((m) => m.id === body.id);
      const msg: ChatMsg = {
        id: body.id, peer: conn.id, dir: 'in', ts: old?.ts ?? Date.now(), text: '',
        status: 'delivered', name: conn.name,
        kind: st.kind, file: dest, secs: st.secs, size: st.size, fname: st.name,
        preview: await this.makePreview(dest, body.id, st.name),
      };
      this.pushHistory(conn.id, msg);
      this.emit('chat', msg);
    }
    this.store.log('info', `接收完成 ${st.name} → ${dest}`);
  }

  private markRecvFailed(peerId: string, id: string): void {
    const old = this.loadHistory(peerId).find((m) => m.id === id);
    if (!old) return;
    const msg: ChatMsg = { ...old, pending: false, failed: true };
    this.pushHistory(peerId, msg);
    this.emit('chat', msg);
  }

  private uniquePath(name: string): string {
    const dir = this.store.getDownloadsDir();
    let p = path.join(dir, name);
    let i = 1;
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    while (fs.existsSync(p)) {
      p = path.join(dir, `${base} (${i})${ext}`);
      i++;
    }
    return p;
  }

  getDownloadsDir(): string {
    return this.store.getDownloadsDir();
  }

  /** 缓存统计（设置页展示与清理用） */
  getCacheInfo(): { path: string; size: number } {
    return this.store.cacheInfo();
  }

  /** 清理统一缓存目录（分片/语音临时文件/未送达消息/日志） */
  clearCache(): void {
    this.store.clearCache();
  }

  /** 语音临时文件路径（统一缓存目录） */
  voicePath(name: string): string {
    return this.store.voicePath(name);
  }

  previewPath(name: string): string {
    return this.store.previewPath(name);
  }

  /** 双击语音气泡打开文件：只允许打开下载目录与语音缓存内的现存文件 */
  resolveOpenable(p: string): string | null {
    try {
      const rp = path.resolve(p);
      if (!fs.existsSync(rp) || !fs.statSync(rp).isFile()) return null;
      const roots = [path.resolve(this.getDownloadsDir()), path.resolve(this.store.voiceDir)];
      if (roots.some((r) => rp === r || rp.startsWith(r + path.sep))) return rp;
      const key = (x: string) => (process.platform === 'win32' ? path.resolve(x).toLowerCase() : path.resolve(x));
      const norm = key(rp);
      for (const f of fs.readdirSync(this.store.historyDir)) {
        if (!f.endsWith('.json')) continue;
        const list = this.store.readJson<any[]>(path.join('history', f), []);
        if (Array.isArray(list) && list.some((m) => typeof m?.file === 'string' && key(m.file) === norm)) return rp;
      }
      return null;
    } catch {
      return null;
    }
  }
}
