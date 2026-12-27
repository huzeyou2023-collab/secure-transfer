import * as crypto from 'crypto';
import { PeerManager } from './secure/session';
import { Store } from './secure/store';
import { haomiEncipher, haomiDecipher } from './secure/haomi';

interface PeerProfileCache {
  name: string;
  avatar: string;
  hash: string;
  updatedAt: number;
}

type AnyConn = {
  id: string;
  channel: { on(ev: string, cb: (m: any) => void): void; send(msg: any): void; isClosed?: boolean };
  book: any;
  __stProfBound?: boolean;
  __stProfSent?: string;
};

let peersRef: PeerManager | null = null;
let storeRef: Store | null = null;
let profiles: Record<string, PeerProfileCache> = {};
let saveTimer: NodeJS.Timeout | null = null;
let emitCb: (() => void) | null = null;

const digest = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 32);
const hashOf = (name: string, avatar: string): string => digest(JSON.stringify({ n: name, a: avatar }));

function readSelf(): { name: string; avatar: string; hash: string } {
  const info = peersRef!.getSelfInfo();
  return { name: info.name || '', avatar: info.avatar || '', hash: hashOf(info.name || '', info.avatar || '') };
}

function getConns(): AnyConn[] {
  const m = (peersRef as any)?.conns as Map<string, AnyConn> | undefined;
  return m && typeof m.values === 'function' ? Array.from(m.values()) : [];
}

function isFriend(peerId: string): boolean {
  const list = ((peersRef as any)?.contacts || []) as Array<{ id?: string }>;
  return Array.isArray(list) && list.some((c) => c && c.id === peerId);
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { storeRef?.writeJson('peer-profiles.json', profiles); } catch { /* 忽略 */ }
  }, 250);
  saveTimer.unref?.();
}

function pushProfile(conn: AnyConn, myHash: string): void {
  if (!isFriend(conn.id) || conn.channel.isClosed) return;
  try {
    const info = readSelf();
    const payload = JSON.stringify({ n: info.name, a: info.avatar, t: Date.now(), h: myHash });
    // 在 SecureChannel 密文帧之上再套会话豪密层（与聊天文字同级的二次加密），不进入聊天历史
    const p = haomiEncipher(payload, conn.book);
    conn.channel.send({ json: { t: 'ST_PROF', v: 1, p } });
    conn.__stProfSent = myHash;
  } catch { /* 通道关闭中忽略 */ }
}

function onWire(conn: AnyConn, m: any): void {
  const body = m && 'json' in m ? m.json : m?.header;
  if (!body || typeof body !== 'object') return;
  if (body.t === 'ST_PROF' && typeof body.p === 'string' && body.p.length > 0 && body.p.length < 1200000) {
    if (!isFriend(conn.id)) return;
    try {
      const plain = haomiDecipher(body.p, conn.book);
      const data = JSON.parse(plain);
      const avatar = typeof data?.a === 'string' && data.a.length < 1000000 && (data.a === '' || data.a.startsWith('data:image/')) ? data.a : null;
      if (avatar === null) return;
      const name = typeof data?.n === 'string' ? data.n.trim().slice(0, 64) : '';
      const h = hashOf(name, avatar);
      const prev = profiles[conn.id];
      if (!prev || prev.hash !== h) {
        profiles[conn.id] = { name, avatar, hash: h, updatedAt: Date.now() };
        scheduleSave();
        emitCb?.();
      }
    } catch { /* 解密或格式异常丢弃 */ }
    return;
  }
  if (body.t === 'ST_PROF_Q' && typeof body.kh === 'string') {
    // kh 是对方持有的“我的资料哈希”，与自身当前哈希不一致才回传完整资料（图片不重复空转）
    const cur = readSelf().hash;
    if (body.kh !== cur) pushProfile(conn, cur);
  }
}

function bindConn(conn: AnyConn): void {
  if (conn.__stProfBound) return;
  conn.__stProfBound = true;
  conn.channel.on('message', (m: any) => {
    try { onWire(conn, m); } catch { /* 隔离异常 */ }
  });
  pushProfile(conn, readSelf().hash);
}

export function withPeerAvatars<T extends { id?: string }>(list: T[]): Array<T & { avatar?: string }> {
  return (list || []).map((c) => {
    const id = String(c?.id || '');
    const p = profiles[id];
    return p && p.avatar ? { ...c, avatar: p.avatar } : c;
  });
}

/** 本机保存昵称/头像后立即（微延迟合并）推送给全部已连接好友 */
export function notifySelfProfileChanged(): void {
  const hash = readSelf().hash;
  for (const conn of getConns()) {
    if (!isFriend(conn.id)) continue;
    setTimeout(() => pushProfile(conn, hash), 80).unref?.();
  }
}

export function initProfileSync(peers: PeerManager, store: Store, onProfilesChanged: () => void): void {
  peersRef = peers;
  storeRef = store;
  emitCb = onProfilesChanged;
  profiles = store.readJson<Record<string, PeerProfileCache>>('peer-profiles.json', {}) || {};

  // 新建会话立刻绑定并首发头像资料
  try {
    const origEmit = (peers as any).emitContacts?.bind(peers);
    if (origEmit) {
      (peers as any).emitContacts = (...args: any[]) => {
        try { for (const c of getConns()) if (isFriend(c.id)) bindConn(c); } catch { /* 忽略 */ }
        return origEmit(...args);
      };
    }
  } catch { /* 忽略 */ }

  // 2 秒连接扫描：新连接补发 + 本地资料哈希变化补发（定时静默同步）
  const sweep = setInterval(() => {
    try {
      const myHash = readSelf().hash;
      for (const conn of getConns()) {
        if (!isFriend(conn.id)) continue;
        bindConn(conn);
        if (conn.__stProfSent !== myHash) pushProfile(conn, myHash);
      }
    } catch { /* 忽略 */ }
  }, 2000);
  sweep.unref?.();

  // 5 秒哈希握手定时核对：仅交换哈希摘要，不一致才传图，哈希未变不触发界面重绘
  const verify = setInterval(() => {
    try {
      for (const conn of getConns()) {
        if (!isFriend(conn.id) || conn.channel.isClosed) continue;
        const kh = profiles[conn.id]?.hash || '';
        conn.channel.send({ json: { t: 'ST_PROF_Q', kh } });
      }
    } catch { /* 忽略 */ }
  }, 5000);
  verify.unref?.();
}
