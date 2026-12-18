/**
 * 简易模式入口：Windows 原生风格界面，无动效、无阴影、无毛玻璃，纯色高对比。
 * 功能与完整模式一致（聊天、文件、语音、表情、好友申请、传输、设置、更新）。
 */
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useContacts, useChat, useTransfers, useFriendRequests } from './hooks';
import { WavRecorder } from './services/wav';
import { EMOJI_LIST, emojiUrl, splitRich, getRecent, pushRecent } from './emoji';
import { CountdownDialog } from './components/CountdownDialog';
import { UpdateDialog, type UpdateInfoLike } from './components/UpdateDialog';
import { LiteSettings } from './components/LiteSettings';
import type { Contact, ChatMessage, FileProgress, EncryptionStrength, SendKeyMode, NetworkInfo } from './types';
import { ENCRYPTION_STRENGTHS, DEFAULT_ENCRYPTION_STRENGTH } from './types';
import './lite.css';

/** 语音内置播放：模块级单例，同时只播一条 */
const voiceCbs = new Set<(id: string | null) => void>();
let voiceAudio: HTMLAudioElement | null = null;
let voiceId: string | null = null;

function toFileUrl(p: string): string {
  const parts = p.split(/[\\/]/);
  const head = parts.shift() || '';
  return 'file:///' + head + '/' + parts.map(encodeURIComponent).join('/');
}

function stopVoice(): void {
  if (voiceAudio) { voiceAudio.pause(); voiceAudio = null; }
  if (voiceId !== null) {
    voiceId = null;
    voiceCbs.forEach((cb) => cb(null));
  }
}

function toggleVoice(msg: ChatMessage): void {
  if (!msg.file) return;
  if (voiceId === msg.id) { stopVoice(); return; }
  stopVoice();
  const a = new Audio();
  a.onended = () => { if (voiceId === msg.id) stopVoice(); };
  a.onerror = () => { if (voiceId === msg.id) stopVoice(); };
  a.src = toFileUrl(msg.file);
  voiceAudio = a;
  voiceId = msg.id;
  voiceCbs.forEach((cb) => cb(msg.id));
  a.play().catch(() => stopVoice());
}

const RichText: React.FC<{ text: string }> = ({ text }) => (
  <>
    {splitRich(text).map((seg, i) =>
      seg.type === 'text' ? (
        <span key={i}>{seg.value}</span>
      ) : (
        <img key={i} className="emoji-inline" src={emojiUrl(seg.id)} alt={seg.token} title={seg.token} draggable={false} />
      ),
    )}
  </>
);

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

function fmtBytes(n?: number): string {
  if (n == null || n < 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

const STATUS_TEXT: Record<string, string> = {
  read: '已读',
  delivered: '已送达',
  sent: '已发送',
  sending: '发送中',
  failed: '发送失败',
};

/** 一条消息：时间 + 发送者 + 内容；语音单击播放，文件单击打开 */
const MsgRow: React.FC<{ m: ChatMessage }> = ({ m }) => {
  const mine = m.dir === 'out';
  const time = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (m.kind !== 'voice') return;
    const cb = (id: string | null) => setPlaying(id === m.id);
    voiceCbs.add(cb);
    return () => {
      voiceCbs.delete(cb);
      if (voiceId === m.id) stopVoice();
    };
  }, [m.id, m.kind]);

  const openFile = async () => {
    if (!m.file) return;
    const r = await window.api.openPath(m.file);
    if (!r?.success) alert(mine ? '源文件已不在原位置' : '文件不存在或已被清理');
  };

  return (
    <div className={`msg ${mine ? 'mine' : 'theirs'}`}>
      <span className="msg-time">{time}</span>
      <span className="msg-who">{mine ? '我' : m.name || '对方'}</span>
      {m.kind === 'voice' ? (
        <span className="msg-link" onClick={() => toggleVoice(m)} title={playing ? '停止播放' : '播放语音'}>
          {playing ? '■ 停止' : '▶ 播放'} 语音 {m.secs || 0}″
        </span>
      ) : m.kind === 'file' ? (
        <span className="msg-link" onClick={openFile} title="点击打开文件">
          [文件] {m.file ? baseName(m.file) : '文件'} {fmtBytes(m.size)}
        </span>
      ) : (
        <RichText text={m.text} />
      )}
      {mine && <span className={`msg-status ${m.status === 'failed' ? 'failed' : ''}`}>{STATUS_TEXT[m.status] || ''}</span>}
    </div>
  );
};

interface ChatProps {
  contact: Contact;
  messages: ChatMessage[];
  transfers: FileProgress[];
  sendKey: SendKeyMode;
  myStrength: EncryptionStrength;
  onSend: (t: string) => void;
  onFile: (p: string, o?: { kind?: 'voice'; secs?: number }) => Promise<boolean>;
  onConnect: (id: string) => Promise<{ success: boolean; pending?: boolean; error?: string }>;
  onBack: () => void;
}

const ChatPane: React.FC<ChatProps> = ({ contact, messages, transfers, sendKey, myStrength, onSend, onFile, onConnect, onBack }) => {
  const [text, setText] = useState('');
  const [pendingFiles, setPendingFiles] = useState<{ path: string; name: string }[]>([]);
  const [pendingVoices, setPendingVoices] = useState<{ path: string; secs: number }[]>([]);
  const [rec, setRec] = useState<'idle' | 'ready' | 'recording'>('idle');
  const [secs, setSecs] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => getRecent());
  const [connErr, setConnErr] = useState('');
  const [connecting, setConnecting] = useState(false);
  const recRef = useRef<WavRecorder | null>(null);
  const recStart = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const mine = transfers.filter((t) => t.peerName === contact.name).slice(-6);
  const active = mine.filter((t) => t.status === 'waiting' || t.status === 'transferring');
  const failed = mine.filter((t) => t.status === 'failed' || t.status === 'rejected');
  const peerEnc = contact.enc ?? myStrength;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, mine.length]);

  useEffect(() => { setConnErr(''); }, [contact.id]);

  useEffect(() => {
    if (rec !== 'recording') { setSecs(0); return; }
    recStart.current = Date.now();
    const t = window.setInterval(() => setSecs(Math.max(1, Math.round((Date.now() - recStart.current) / 1000))), 500);
    return () => window.clearInterval(t);
  }, [rec]);

  const send = async () => {
    const t = text.trim();
    if (t) { onSend(t); setText(''); }
    const files = pendingFiles;
    const voices = pendingVoices;
    setPendingFiles([]);
    setPendingVoices([]);
    for (const f of files) await onFile(f.path);
    for (const v of voices) await onFile(v.path, { kind: 'voice', secs: v.secs });
  };

  const browse = async () => {
    const files = await window.api.selectFiles();
    if (!files.length) return;
    setPendingFiles((prev) => [...prev, ...files.map((f) => ({ path: f, name: baseName(f) }))]);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const next: { path: string; name: string }[] = [];
    for (const f of Array.from(e.dataTransfer.files || [])) {
      const p = window.api.getPathForFile?.(f) || (f as any).path;
      if (p) next.push({ path: p, name: f.name || baseName(p) });
    }
    if (next.length) setPendingFiles((prev) => [...prev, ...next]);
  };

  const startRec = async () => {
    try {
      const r = new WavRecorder();
      await r.start();
      recRef.current = r;
      setRec('recording');
    } catch {
      setRec('idle');
      alert('无法访问麦克风');
    }
  };

  const stopRec = async () => {
    const r = recRef.current;
    recRef.current = null;
    if (!r) { setRec('idle'); return; }
    const s = Math.max(1, Math.round((Date.now() - recStart.current) / 1000));
    const wav = r.stop();
    setRec('idle');
    const blob = new Blob([wav], { type: 'audio/wav' });
    const b64 = await new Promise<string>((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result as string);
      fr.readAsDataURL(blob);
    });
    const saved = await window.api.saveVoice(contact.id, b64, '语音.wav');
    if (saved?.success && saved.path) setPendingVoices((prev) => [...prev, { path: saved.path as string, secs: s }]);
  };

  const cancelRec = () => {
    recRef.current?.cancel();
    recRef.current = null;
    setRec('idle');
  };

  const pickEmoji = (id: string) => {
    const def = EMOJI_LIST.find((e) => e.id === id);
    if (!def) return;
    setRecent(pushRecent(id));
    setEmojiOpen(false);
    const el = inputRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + def.token + text.slice(end));
    window.requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + def.token.length, start + def.token.length);
    });
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || (e.nativeEvent as any).isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod || (sendKey === 'enter' ? !e.shiftKey : e.shiftKey)) {
      e.preventDefault();
      void send();
    }
  };

  const connect = async () => {
    if (connecting) return;
    setConnecting(true);
    setConnErr('');
    try {
      const r = await onConnect(contact.id);
      if (r.pending) setConnErr('好友申请已发送，等待对方同意');
      else if (!r.success) setConnErr(r.error || '连接失败，请确认对方已上线');
    } catch (e: any) {
      setConnErr('连接失败：' + (e?.message || '未知错误'));
    } finally {
      setConnecting(false);
    }
  };

  const copyAddr = () => {
    if (!contact.host) return;
    void window.api.copyText(contact.host);
  };

  const emojiCell = (id: string) => {
    const def = EMOJI_LIST.find((e) => e.id === id);
    if (!def) return null;
    return (
      <button key={id} className="emoji-cell" onClick={() => pickEmoji(id)} title={def.name}>
        <img src={emojiUrl(id)} alt={def.token} draggable={false} />
      </button>
    );
  };

  return (
    <div className="chat" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div className="chat-head">
        <button className="lite-btn" onClick={onBack}>‹ 返回</button>
        <b className="chat-name">{contact.name}</b>
        <span className={`chat-state ${contact.online ? 'on' : contact.connecting ? 'wait' : ''}`}>
          {contact.online ? '在线' : contact.connecting ? '连接中…' : '离线'}
        </span>
        {contact.host && <span className="chat-addr" title="点击复制地址" onClick={copyAddr}>{contact.host}</span>}
        {!contact.online && (
          <button className="lite-btn" onClick={() => void connect()} disabled={connecting || contact.connecting}>
            {connecting || contact.connecting ? '连接中…' : '连接'}
          </button>
        )}
        <span className="flex1" />
        {peerEnc !== myStrength && (
          <select
            value={peerEnc}
            title="连接该好友时使用的加密强度（以对方设置为准）"
            onChange={(e) => void window.api.setContactEnc(contact.id, Number(e.target.value) as EncryptionStrength)}
          >
            {ENCRYPTION_STRENGTHS.map((s) => <option key={s} value={s}>对方 {s} 位 / 我方 {myStrength} 位</option>)}
          </select>
        )}
        <button className="lite-btn" onClick={() => void window.api.openDownloads()}>聊天文件</button>
      </div>

      {(!contact.online || connErr) && (
        <div className="chat-banner">
          {connErr || (contact.connecting ? '正在连接对方，请稍候…' : '对方不在线，消息会在对方上线后送达')}
        </div>
      )}

      <div className="chat-list" ref={scrollRef}>
        {messages.length === 0 && failed.length === 0 && <div className="chat-empty">发个消息，开始聊天吧</div>}
        {messages.map((m) => <MsgRow key={m.id} m={m} />)}
        {failed.map((t) => <div className="chat-fail" key={t.id}>发送失败：{t.name}（{t.error || '失败'}）</div>)}
      </div>

      {active.length > 0 && (
        <div className="chat-transfers">
          {active.map((t) => (
            <div className="tr" key={t.id}>
              <span className="tr-name">{t.direction === 'in' ? '接收' : '发送'} {t.name}</span>
              <progress max={100} value={t.percent} />
              <span className="tr-pct">{t.status === 'waiting' ? (t.error || '等待续传') : `${t.percent}%`}</span>
            </div>
          ))}
        </div>
      )}

      {(pendingFiles.length > 0 || pendingVoices.length > 0) && (
        <div className="chat-pending">
          {pendingFiles.map((f, i) => (
            <span className="chip" key={`f${i}`}>
              {f.name}
              <button onClick={() => setPendingFiles((p) => p.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
          {pendingVoices.map((v, i) => (
            <span className="chip" key={`v${i}`}>
              语音 {v.secs}s
              <button onClick={() => setPendingVoices((p) => p.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
        </div>
      )}

      {emojiOpen && (
        <div className="emoji-panel">
          {recent.length > 0 && (
            <>
              <div className="emoji-sec">最近使用</div>
              <div className="emoji-grid">{recent.map(emojiCell)}</div>
            </>
          )}
          <div className="emoji-sec">全部表情</div>
          <div className="emoji-grid">{EMOJI_LIST.map((e) => emojiCell(e.id))}</div>
        </div>
      )}

      <div className="chat-input">
        <div className="chat-tools">
          <button className="lite-btn" onClick={() => void browse()}>文件</button>
          {rec === 'idle' && <button className="lite-btn" onClick={() => setRec('ready')}>语音</button>}
          {rec === 'ready' && (
            <>
              <button className="lite-btn primary" onClick={() => void startRec()}>开始录制</button>
              <button className="lite-btn" onClick={cancelRec}>取消</button>
            </>
          )}
          {rec === 'recording' && (
            <>
              <span className="rec-dot" />
              <span>{secs}s</span>
              <button className="lite-btn primary" onClick={() => void stopRec()}>结束录音</button>
            </>
          )}
          <button className="lite-btn" onClick={() => setEmojiOpen((v) => !v)}>表情</button>
        </div>
        <textarea
          ref={inputRef}
          className="chat-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder="发消息…"
        />
        <button
          className="lite-btn primary"
          onClick={() => void send()}
          disabled={!text.trim() && !pendingFiles.length && !pendingVoices.length}
        >发送</button>
      </div>
      <div className="chat-hint">
        {sendKey === 'enter' ? 'Enter 发送 · Shift+Enter 换行' : 'Shift+Enter 发送 · Enter 换行'} · 可直接把文件拖进窗口
      </div>
    </div>
  );
};

function LiteApp() {
  const { contacts, self, refreshSelf } = useContacts();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { messages, sendText } = useChat(selectedId);
  const { transfers } = useTransfers();
  const { requests, respond } = useFriendRequests();
  const [view, setView] = useState<'chat' | 'settings'>('chat');
  const [sendKey, setSendKey] = useState<SendKeyMode>('enter');
  const [myStrength, setMyStrength] = useState<EncryptionStrength>(DEFAULT_ENCRYPTION_STRENGTH);
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [runtime, setRuntime] = useState<{ version: string; isPortable: boolean }>({ version: '', isPortable: false });

  const [addOpen, setAddOpen] = useState(false);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('42815');
  const [key, setKey] = useState('');
  const [addStrength, setAddStrength] = useState<EncryptionStrength>(DEFAULT_ENCRYPTION_STRENGTH);
  const [addErr, setAddErr] = useState('');
  const [reqOpen, setReqOpen] = useState(false);
  const [gate, setGate] = useState<Contact | null>(null);
  const [gateSent, setGateSent] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<Contact | null>(null);

  // 界面模式与更新
  const [simple, setSimple] = useState(true);
  const [fullReady, setFullReady] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [modePct, setModePct] = useState<number | null>(null);
  const [modeAsk, setModeAsk] = useState<null | 'simple' | 'full'>(null);
  const [modeErr, setModeErr] = useState('');
  const [notice, setNotice] = useState('');
  const [upd, setUpd] = useState<UpdateInfoLike | null>(null);
  const [updOpen, setUpdOpen] = useState(false);
  const [updBusy, setUpdBusy] = useState(false);
  const [updPct, setUpdPct] = useState<number | null>(null);
  const [updErr, setUpdErr] = useState('');

  useEffect(() => {
    const api = window.api as any;
    api.getRuntimeInfo().then((r: any) => {
      setRuntime({ version: r.version || '', isPortable: !!r.isPortable });
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
    });
    api.getCryptoInfo?.().then((c: any) => { if (c?.strength) setMyStrength(c.strength); }).catch(() => { /* 忽略 */ });
    api.getModeInfo().then((m: any) => {
      setSimple(m.simpleMode !== false);
      setFullReady(!!m.fullUiReady);
      if (m.notice === 'simple') setNotice('已切换到简易模式。完整界面代码已删除，如需恢复请在「设置 → 运行偏好」中重新联网下载。');
      else if (m.notice === 'full') setNotice('已切换到完整模式，界面已重新加载。');
      else if (m.notice === 'missing') setNotice('完整界面资源缺失或与当前版本不匹配，已自动切回简易模式。请在「设置 → 运行偏好」中重新下载完整界面。');
      if (m.update?.hasUpdate) { setUpd(m.update); setUpdOpen(true); }
    });
    api.onUpdate?.((info: any) => { setUpd(info); setUpdErr(''); setUpdOpen(true); });
    api.onUpdateProgress?.((p: any) => setUpdPct(p.percent));
    api.onModeProgress?.((p: any) => setModePct(p.percent));
    const loadNet = () => api.getNetworkInfo().then((n: NetworkInfo) => setNet(n)).catch(() => { /* 忽略 */ });
    loadNet();
    const t = window.setInterval(loadNet, 60000);
    return () => window.clearInterval(t);
  }, []);

  const pickContact = (c: Contact) => {
    if (c.friend === false) {
      setGateSent(false);
      setGate(c);
      return;
    }
    setSelectedId(c.id);
    setView('chat');
  };

  const sendFile = async (filePath: string, opts?: { kind?: 'voice'; secs?: number }): Promise<boolean> => {
    if (!selectedId) return false;
    const r = await window.api.sendFile(selectedId, filePath, opts);
    return !!r?.success;
  };

  const doAdd = async () => {
    setAddErr('');
    const r = await window.api.addFriend(host.trim(), Number(port) || 42815, key.trim() || undefined, addStrength);
    if (!r?.success) { setAddErr(r?.error || '添加失败'); return; }
    setAddOpen(false);
    setHost('');
    setKey('');
    if (r.pending) alert('好友申请已发送，等待对方同意');
  };

  const applyMode = async () => {
    const toSimple = modeAsk === 'simple';
    setModeAsk(null);
    setModeBusy(true);
    setModePct(0);
    setModeErr('');
    const r = await window.api.setMode(toSimple);
    // 成功后主进程会重启应用；只有失败才需要恢复界面
    if (!r?.success) {
      setModeBusy(false);
      setModePct(null);
      setModeErr(r?.error || '切换失败');
    }
  };

  const checkUpdate = async () => {
    setUpdErr('');
    setUpdBusy(false);
    setUpdPct(null);
    const info = await window.api.checkUpdate();
    setUpd(info);
    setUpdOpen(true);
  };

  const startUpdate = async () => {
    setUpdBusy(true);
    setUpdPct(0);
    setUpdErr('');
    const r = await window.api.downloadUpdate();
    if (!r?.ok) {
      setUpdBusy(false);
      setUpdErr(r?.error || '下载失败');
    }
  };

  const friends = contacts.filter((c) => !c.lan);
  const lan = contacts.filter((c) => c.lan);
  const selected = contacts.find((c) => c.id === selectedId) || null;

  const row = (c: Contact) => (
    <div
      key={c.id}
      className={`contact ${selectedId === c.id ? 'active' : ''} ${c.online ? 'on' : c.connecting ? 'wait' : ''}`}
      onClick={() => pickContact(c)}
    >
      <span className="dot" />
      <span className="contact-name">{c.name}</span>
      {c.lan && <span className="contact-tag">{c.friend === false ? '未通过申请' : '局域网'}</span>}
      {!c.lan && (
        <button
          className="contact-del"
          title="删除好友"
          onClick={(e) => { e.stopPropagation(); setRemoveTarget(c); }}
        >×</button>
      )}
    </div>
  );

  return (
    <div className="lite-root">
      <div className="lite-side">
        <div className="side-top">
          <div className="name">{self.name || '安全传输'}</div>
          <div className="ver">{runtime.version || ''} · {runtime.isPortable ? '便携版' : '安装版'} · 简易模式</div>
        </div>
        <div className="side-actions">
          <button className="lite-btn" onClick={() => { setAddErr(''); setAddOpen(true); }}>添加好友</button>
          <button className="lite-btn" onClick={() => setReqOpen(true)}>申请{requests.length ? `（${requests.length}）` : ''}</button>
          <button className="lite-btn" onClick={() => setView((v) => (v === 'settings' ? 'chat' : 'settings'))}>设置</button>
        </div>
        <div className="side-list">
          <div className="side-sec">好友（{friends.length}）</div>
          {friends.map(row)}
          {lan.length > 0 && <div className="side-sec">局域网设备（{lan.length}）</div>}
          {lan.map(row)}
          {contacts.length === 0 && (
            <div className="side-empty">同一网络下的设备会自动出现在这里；也可以点「添加好友」输入对方 IP 直接添加。</div>
          )}
        </div>
        <div className="side-net">
          <div>固定 IPv6：<span className="ip" onClick={() => net?.fixedIpv6 && void window.api.copyText(net.fixedIpv6)}>{net?.fixedIpv6 || '检测中…'}</span></div>
          <div>公网 IPv4：<span className="ip" onClick={() => net?.publicIpv4 && void window.api.copyText(net.publicIpv4)}>{net?.publicIpv4 || '检测中…'}</span></div>
          <div>本机 IPv4：<span className="ip" onClick={() => (net?.localIpv4 || []).length > 0 && void window.api.copyText(net!.localIpv4.join(', '))}>{net?.localIpv4?.join(' · ') || '检测中…'}</span></div>
        </div>
      </div>

      <div className="lite-main">
        {view === 'settings' ? (
          <LiteSettings
            self={self}
            version={runtime.version}
            isPortable={runtime.isPortable}
            simple={simple}
            fullReady={fullReady}
            modeBusy={modeBusy}
            modePct={modePct}
            modeErr={modeErr}
            onPickMode={(s) => { setModeErr(''); setModeAsk(s ? 'simple' : 'full'); }}
            onCheckUpdate={() => void checkUpdate()}
            onClose={() => setView('chat')}
            onProfileSaved={refreshSelf}
            onSendKeyChange={setSendKey}
            onStrengthChange={setMyStrength}
          />
        ) : selected ? (
          <ChatPane
            contact={selected}
            messages={messages}
            transfers={transfers}
            sendKey={sendKey}
            myStrength={myStrength}
            onSend={(t) => sendText(selected.id, t)}
            onFile={sendFile}
            onConnect={(id) => window.api.connectPeer(id)}
            onBack={() => setSelectedId(null)}
          />
        ) : (
          <>
            <div className="lite-set-head"><b>安全传输</b><span className="flex1" /><span>简易模式</span></div>
            <div className="lite-set">
              <div className="lite-note">
                选择左侧的联系人开始聊天。文字、文件、语音、表情全部可用；文件可以直接拖进窗口，语音点击即可播放。
              </div>
            </div>
          </>
        )}
      </div>

      {/* 添加好友 */}
      {addOpen && (
        <div className="cd-mask" onClick={() => setAddOpen(false)}>
          <div className="cd-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">添加好友</div>
            <div className="lite-row"><label>地址</label><input className="lite-input flex1" value={host} onChange={(e) => setHost(e.target.value)} placeholder="对方 IP 或主机名" /></div>
            <div className="lite-row"><label>端口</label><input className="lite-input" value={port} onChange={(e) => setPort(e.target.value)} /></div>
            <div className="lite-row"><label>密钥</label><input className="lite-input flex1" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="对方设置了自定义密钥时填写" /></div>
            <div className="lite-row">
              <label>加密强度</label>
              <select value={addStrength} onChange={(e) => setAddStrength(Number(e.target.value) as EncryptionStrength)}>
                {ENCRYPTION_STRENGTHS.map((s) => <option key={s} value={s}>{s} 位</option>)}
              </select>
            </div>
            {addErr && <div className="err">{addErr}</div>}
            <div className="cd-actions">
              <button className="cd-btn" onClick={() => setAddOpen(false)}>取消</button>
              <button className="cd-btn primary" onClick={() => void doAdd()} disabled={!host.trim()}>添加</button>
            </div>
          </div>
        </div>
      )}

      {/* 好友申请列表 */}
      {reqOpen && (
        <div className="cd-mask" onClick={() => setReqOpen(false)}>
          <div className="cd-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">好友申请</div>
            {requests.length === 0 && <div className="cd-desc">暂无申请</div>}
            {requests.map((r) => (
              <div className="lite-row" key={r.id}>
                <span className="flex1">{r.name}（{r.host}:{r.port}）</span>
                <button className="lite-btn primary" onClick={() => void respond(r.id, true)}>同意</button>
                <button className="lite-btn" onClick={() => void respond(r.id, false)}>拒绝</button>
              </div>
            ))}
            <div className="cd-actions"><button className="cd-btn" onClick={() => setReqOpen(false)}>关闭</button></div>
          </div>
        </div>
      )}

      {/* 未通过好友申请：不进入聊天界面 */}
      <CountdownDialog
        open={!!gate}
        seconds={0}
        title={`「${gate?.name || ''}」还不是你的好友`}
        description={gateSent
          ? '好友申请已发送，对方同意后才能进入聊天。'
          : '好友申请通过前不能进入聊天界面。需要先发送好友申请，等对方同意。'}
        confirmText={gateSent ? '知道了' : '发送好友申请'}
        cancelText={gateSent ? '关闭' : '取消'}
        onCancel={() => { setGate(null); setGateSent(false); }}
        onConfirm={async () => {
          if (!gate) return;
          if (gateSent) { setGate(null); setGateSent(false); return; }
          const r = await window.api.connectPeer(gate.id).catch(() => null);
          if (r?.success) {
            if (r.pending) setGateSent(true);
            else { setGate(null); setSelectedId(gate.id); }
          } else {
            alert(r?.error || '连接失败，对方可能不在线');
          }
        }}
      />

      {/* 删除好友 */}
      <CountdownDialog
        open={!!removeTarget}
        seconds={0}
        danger
        title={`删除好友「${removeTarget?.name || ''}」？`}
        description="将解除与对方的配对，并清除本机保存的该好友信息；聊天记录仍保留在本机。"
        confirmText="删除"
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => {
          if (removeTarget) {
            window.api.removeFriend(removeTarget.id);
            if (selectedId === removeTarget.id) setSelectedId(null);
          }
          setRemoveTarget(null);
        }}
      />

      {/* 切换到简易模式：5 秒倒计时警告 */}
      <CountdownDialog
        open={modeAsk === 'simple'}
        seconds={5}
        danger
        title="切换到简易模式？"
        description="完整界面的全部代码将被删除，且不可恢复；之后若要恢复，只能重新联网下载。确认前请确认已不需要完整界面。"
        confirmText="删除并切换"
        onCancel={() => setModeAsk(null)}
        onConfirm={() => void applyMode()}
      />

      {/* 切换到完整模式：联网下载资源包 */}
      <CountdownDialog
        open={modeAsk === 'full'}
        seconds={0}
        title="切换到完整模式？"
        description={fullReady
          ? '完整界面已下载，切换后程序会重新加载界面。'
          : '将从网络下载完整界面资源包，下载完成后程序会自动重启并切换。'}
        confirmText={fullReady ? '切换' : '下载并切换'}
        onCancel={() => setModeAsk(null)}
        onConfirm={() => void applyMode()}
      />

      {/* 模式切换后的一次性提示：只剩「关闭」 */}
      <CountdownDialog
        open={!!notice}
        single
        title="界面模式"
        description={notice}
        onCancel={() => setNotice('')}
        onConfirm={() => setNotice('')}
      />

      <UpdateDialog
        open={updOpen}
        info={upd}
        busy={updBusy}
        progress={updPct}
        error={updErr}
        onUpdate={() => void startUpdate()}
        onClose={() => setUpdOpen(false)}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LiteApp />
  </React.StrictMode>
);
