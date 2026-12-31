/**
 * 简易模式入口：Windows 原生风格界面，无动效、无阴影、无毛玻璃，纯色高对比。
 * 功能与完整模式一致（聊天、文件、语音、表情、好友申请、传输、设置、更新）。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { initHintLevel } from './hint-level';
import { createRoot } from 'react-dom/client';
import { useContacts, useChat, useTransfers, useFriendRequests } from './hooks';
import { WavRecorder } from './services/wav';
import { EMOJI_LIST, emojiUrl, splitRich, getRecent, pushRecent } from './emoji';
import { isImage, isVideo, isAudioFile, extOf, toFileUrl } from './services/media';
import { VideoThumb } from './components/VideoThumb';
import { CountdownDialog } from './components/CountdownDialog';
import { UpdateDialog, type UpdateInfoLike } from './components/UpdateDialog';
import { LiteSettings } from './components/LiteSettings';
import { AiChatPane, PinSeparator, ContactActionPopover, PinSeparatorSettings } from './components/AiAssistant';
import { AI_FRIEND_ID, DEFAULT_META, buildListSections, aiConfigured, type ContactMetaState, type ContactMetaItem } from './contact-list-utils';
import type { Contact, ChatMessage, FileProgress, EncryptionStrength, SendKeyMode, NetworkInfo, FriendRequest } from './types';
import { ENCRYPTION_STRENGTHS, DEFAULT_ENCRYPTION_STRENGTH } from './types';
import './lite.css';
import './refine-lite-7108.css';
import { applyLiteTheme, drawLiteIcon } from './lite-theme';
import { resolveTheme } from './appearance';

/** 语音内置播放：模块级单例，同时只播一条 */
const voiceCbs = new Set<(id: string | null) => void>();
let voiceAudio: HTMLAudioElement | null = null;
let voiceId: string | null = null;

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

const LiteHeaderMenus: React.FC<{
  transfers: FileProgress[];
  modeBusy: boolean;
  modePct: number | null;
  fullReady: boolean;
  onSwitchFull: () => void;
  onCancelBusy: () => void;
}> = ({ transfers, modeBusy, modePct, fullReady, onSwitchFull, onCancelBusy }) => {
  const [open, setOpen] = useState<'' | 'transfer' | 'mode'>('');
  const active = transfers.filter((t) => t.status === 'waiting' || t.status === 'transferring');
  const failed = transfers.filter((t) => t.status === 'failed').slice(-4);
  const count = active.length;

  const cancelMode = async () => {
    await window.api.cancelModeDownload().catch(() => null);
    onCancelBusy();
    setOpen('');
  };

  return (
    <span className="lite-head-tools">
      {open && <span className="lite-menu-backdrop" onClick={() => setOpen('')} />}
      <span className={`lite-menu ${open === 'transfer' ? 'open' : ''}`}>
        <button className="lite-head-chip" onClick={() => setOpen(open === 'transfer' ? '' : 'transfer')}>
          传输列表{count > 0 ? ` ${count}` : ''}
        </button>
        {open === 'transfer' && (
          <span className="lite-menu-pop transfer-pop">
            <b>传输列表</b>
            {active.length === 0 && failed.length === 0 && <span className="lite-menu-empty">暂无等待或进行中的传输</span>}
            {active.map((t) => (
              <span className="lite-tr" key={t.id}>
                <span>{t.direction === 'in' ? '接收' : '发送'} · {t.peerName || '未知设备'} · {t.name}</span>
                <progress max={100} value={t.percent || 0} />
                <em>{t.status === 'waiting' ? (t.error || '等待对方连接') : `${t.percent || 0}%`}</em>
              </span>
            ))}
            {failed.map((t) => (
              <span className="lite-tr failed" key={t.id}>
                <span>{t.name}</span>
                <em>{t.error || '失败'}</em>
              </span>
            ))}
          </span>
        )}
      </span>

      <span className={`lite-menu ${open === 'mode' ? 'open' : ''}`}>
        <button className="lite-head-chip framed" onClick={() => setOpen(open === 'mode' ? '' : 'mode')}>简易模式</button>
        {open === 'mode' && (
          <span className="lite-menu-pop">
            {modeBusy ? (
              <>
                <span className="lite-menu-info">正在准备完整界面… {modePct ?? 0}%</span>
                <button className="lite-menu-item danger" onClick={() => void cancelMode()}>取消下载并清理临时文件</button>
              </>
            ) : (
              <>
                <button className="lite-menu-item primary" onClick={() => { setOpen(''); onSwitchFull(); }}>
                  {fullReady ? '切换到完整模式' : '下载并替换为完整界面'}
                </button>
              </>
            )}
          </span>
        )}
      </span>
    </span>
  );
};

/** 一条消息：时间 + 发送者 + 内容；语音单击播放，图片/视频显示缩略，音频文件进播放器，其他文件单击打开 */
const MsgRow: React.FC<{ m: ChatMessage; onOpenImage: (m: ChatMessage) => void; onOpenAudio: (m: ChatMessage) => void; onOpenVideo: (m: ChatMessage) => void }> = ({ m, onOpenImage, onOpenAudio, onOpenVideo }) => {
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

  const loading = !mine && !!m.pending;
  const failed = !mine && !!m.failed;
  const name = m.file ? baseName(m.file) : (m.fname || '文件');

  // 图片：缩略预览（优先代理图），点击内置大图预览
  if (m.kind === 'file' && m.file && isImage(name) && !loading && !failed) {
    const src = m.preview ? toFileUrl(m.preview) : toFileUrl(m.file);
    return (
      <div className={`msg ${mine ? 'mine' : 'theirs'}`}>
        <span className="msg-time">{time}</span>
        <span className="msg-who">{mine ? '我' : m.name || '对方'}</span>
        <img className="msg-img" src={src} alt={name} title={`${name}（点击预览）`} onClick={() => onOpenImage(m)} draggable={false} />
        {mine && <span className={`msg-status ${m.status === 'failed' ? 'failed' : ''}`}>{STATUS_TEXT[m.status] || ''}</span>}
      </div>
    );
  }
  // 视频：封面（代理图 / 首帧）+ 播放键，点击用系统播放器打开
  if (m.kind === 'file' && m.file && isVideo(name) && !loading && !failed) {
    return (
      <div className={`msg ${mine ? 'mine' : 'theirs'}`}>
        <span className="msg-time">{time}</span>
        <span className="msg-who">{mine ? '我' : m.name || '对方'}</span>
        <span className="msg-video" onClick={() => onOpenVideo(m)} title={`${name}（点击播放）`}>
          <VideoThumb msgId={m.id} file={m.file} preview={m.preview} className="msg-video-img" />
          <span className="msg-video-play">▶</span>
        </span>
        {mine && <span className={`msg-status ${m.status === 'failed' ? 'failed' : ''}`}>{STATUS_TEXT[m.status] || ''}</span>}
      </div>
    );
  }
  // 音频文件：与内置语音消息（kind='voice'）区分，点开弹播放框
  if (m.kind === 'file' && m.file && isAudioFile(name) && !loading && !failed) {
    return (
      <div className={`msg ${mine ? 'mine' : 'theirs'}`}>
        <span className="msg-time">{time}</span>
        <span className="msg-who">{mine ? '我' : m.name || '对方'}</span>
        <span className="msg-link" onClick={() => onOpenAudio(m)} title={`播放音频 ${name}`}>
          ▶ 音频 {name}（{extOf(name).toUpperCase()} · {fmtBytes(m.size)}）
        </span>
        {mine && <span className={`msg-status ${m.status === 'failed' ? 'failed' : ''}`}>{STATUS_TEXT[m.status] || ''}</span>}
      </div>
    );
  }
  return (
    <div className={`msg ${mine ? 'mine' : 'theirs'}`}>
      <span className="msg-time">{time}</span>
      <span className="msg-who">{mine ? '我' : m.name || '对方'}</span>
      {m.kind === 'voice' ? (
        <span
          className={`msg-link${loading || failed ? ' disabled' : ''}`}
          onClick={() => { if (!loading && !failed) toggleVoice(m); }}
          title={loading ? '正在接收语音' : failed ? '语音接收失败' : playing ? '停止播放' : '播放语音'}
        >
          {loading ? `语音 ${m.secs || 0}″（接收中…）` : failed ? `语音 ${m.secs || 0}″（接收失败）` : `${playing ? '■ 停止' : '▶ 播放'} 语音 ${m.secs || 0}″`}
        </span>
      ) : m.kind === 'file' ? (
        <span
          className={`msg-link${loading || failed ? ' disabled' : ''}`}
          onClick={() => { if (!loading && !failed) void openFile(); }}
          title={loading ? '正在接收文件' : failed ? '文件接收失败' : '点击打开文件'}
        >
          [文件] {name}{loading ? '（接收中…）' : failed ? '（接收失败）' : ` ${fmtBytes(m.size)}`}
        </span>
      ) : (
        <RichText text={m.text} />
      )}
      {mine && <span className={`msg-status ${m.status === 'failed' ? 'failed' : ''}`}>{STATUS_TEXT[m.status] || ''}</span>}
    </div>
  );
};

/** 待发条目：文件和语音共用一条有序队列，保持添加/录制顺序 */
interface PendingItem {
  key: string;
  kind: 'file' | 'voice';
  path: string;
  name: string;
  secs?: number;
  saving?: boolean;
}

interface ChatProps {
  contact: Contact;
  contacts: Contact[];
  messages: ChatMessage[];
  transfers: FileProgress[];
  sendKey: SendKeyMode;
  myStrength: EncryptionStrength;
  onSend: (t: string) => void;
  onFile: (p: string, o?: { kind?: 'voice'; secs?: number }) => Promise<boolean>;
  onConnect: (id: string) => Promise<{ success: boolean; pending?: boolean; error?: string }>;
  onBack: () => void;
  headerExtra?: React.ReactNode;
}

const ChatPane: React.FC<ChatProps> = ({ contact, contacts, messages, transfers, sendKey, myStrength, onSend, onFile, onConnect, onBack, headerExtra }) => {
  const [text, setText] = useState('');
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchRef = useRef(false);
  const pendingSeq = useRef(0);
  const pendingSaving = pending.some((p) => p.saving);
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
  /** 音频文件播放框（与内置语音消息区分）：暂停/进度由原生控件承担，另加倍速与上一条/下一条 */
  const [audio, setAudio] = useState<ChatMessage | null>(null);
  const [audioRate, setAudioRate] = useState(1);
  const [audioErr, setAudioErr] = useState(false);
  const [video, setVideo] = useState<ChatMessage | null>(null);
  const [videoErr, setVideoErr] = useState(false);
  const videoFallbackRef = useRef('');
  const audioFallbackRef = useRef('');
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioList = messages.filter((m) => m.kind === 'file' && m.file && isAudioFile(m.file));
  /** 图片内置预览、转发弹窗与轻提示 */
  const [image, setImage] = useState<ChatMessage | null>(null);
  const [forwardMsg, setForwardMsg] = useState<ChatMessage | null>(null);
  const [forwardBusy, setForwardBusy] = useState('');
  const [forwardDone, setForwardDone] = useState('');
  const [forwardErr, setForwardErr] = useState('');
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef(0);
  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2200);
  };
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const forwardTargets = contacts.filter((c) => c.id !== contact.id && c.friend !== false);

  const sysOpen = async (file: string, fallbackMsg = '无法调用系统默认程序') => {
    const r = await window.api.openPath(file);
    if (!r?.success) flashNotice(r?.error || fallbackMsg);
  };
  const downloadMedia = async (m: ChatMessage) => {
    if (!m.file) return;
    const r = await (window.api as any).saveFileAs?.(m.file);
    if (r?.success) flashNotice(`已保存到 ${r.path}`);
    else if (!r?.canceled) alert(r?.error || '保存失败');
  };
  const openForward = (m: ChatMessage) => {
    if (!m.file) return;
    setImage(null);
    setVideo(null);
    setForwardMsg(m);
    setForwardDone('');
    setForwardErr('');
    setForwardBusy('');
  };
  const doForward = async (target: Contact) => {
    if (!forwardMsg?.file) return;
    setForwardBusy(target.id);
    setForwardErr('');
    setForwardDone('');
    try {
      const r = await window.api.sendFile(target.id, forwardMsg.file);
      if (r?.success) {
        setForwardDone(target.name);
        flashNotice(`已转发给「${target.name}」`);
      } else {
        setForwardErr(r?.error || '转发失败');
      }
    } catch (e: any) {
      setForwardErr(e?.message || '转发失败');
    } finally {
      setForwardBusy('');
    }
  };
  useEffect(() => { setAudioErr(false); audioFallbackRef.current = ''; }, [audio?.id]);
  useEffect(() => { setVideoErr(false); videoFallbackRef.current = ''; }, [video?.id]);
  useEffect(() => { setForwardMsg(null); setImage(null); setVideo(null); setAudio(null); }, [contact.id]);
  const handleAudioError = () => {
    setAudioErr(true);
    if (audio?.file && audioFallbackRef.current !== audio.id) {
      audioFallbackRef.current = audio.id;
      void sysOpen(audio.file, '无法调用系统默认播放器');
    }
  };
  const handleVideoError = () => {
    setVideoErr(true);
    if (video?.file && videoFallbackRef.current !== video.id) {
      videoFallbackRef.current = video.id;
      void sysOpen(video.file, '无法调用系统默认播放器');
    }
  };

  const mine = transfers.filter((t) => t.peerName === contact.name);
  const active = mine.filter((t) => t.status === 'waiting' || t.status === 'transferring');
  const failed = mine.filter((t) => t.status === 'failed' || t.status === 'rejected').slice(-6);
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

  const addFiles = (list: { path: string; name: string }[]) => {
    if (!list.length) return;
    const items: PendingItem[] = list.map((f) => ({
      key: `f${++pendingSeq.current}`, kind: 'file', path: f.path, name: f.name,
    }));
    setPending((prev) => [...prev, ...items]);
  };

  const send = async () => {
    if (batchRef.current || pendingSaving) return;
    const t = text.trim();
    if (t) { onSend(t); setText(''); }
    const items = pending;
    if (!items.length) return;
    setPending([]);
    batchRef.current = true;
    setBatchBusy(true);
    try {
      for (const it of items) {
        if (it.kind === 'voice') await onFile(it.path, { kind: 'voice', secs: it.secs });
        else await onFile(it.path);
      }
    } finally {
      batchRef.current = false;
      setBatchBusy(false);
    }
  };

  const browse = async () => {
    const files = await window.api.selectFiles();
    addFiles(files.map((f) => ({ path: f, name: baseName(f) })));
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const next: { path: string; name: string }[] = [];
    for (const f of Array.from(e.dataTransfer.files || [])) {
      const p = window.api.getPathForFile?.(f) || (f as any).path;
      if (p) next.push({ path: p, name: f.name || baseName(p) });
    }
    addFiles(next);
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
    // 结束录制时立即按录制顺序占位，避免保存耗时导致语音插到后面
    const key = `v${++pendingSeq.current}`;
    setPending((prev) => [...prev, { key, kind: 'voice', path: '', name: '语音.wav', secs: s, saving: true }]);
    try {
      const blob = new Blob([wav], { type: 'audio/wav' });
      const b64 = await new Promise<string>((res) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result as string);
        fr.readAsDataURL(blob);
      });
      const saved = await window.api.saveVoice(contact.id, b64, '语音.wav');
      if (!saved?.success || !saved.path) throw new Error(saved?.error || '语音保存失败');
      setPending((prev) => prev.map((p) => (
        p.key === key ? { ...p, path: saved.path as string, name: baseName(saved.path as string), saving: false } : p
      )));
    } catch {
      setPending((prev) => prev.filter((p) => p.key !== key));
      alert('语音保存失败');
    }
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
        {headerExtra}
      </div>

      {(!contact.online || connErr) && (
        <div className="chat-banner">
          {connErr || (contact.connecting ? '正在连接对方，请稍候…' : '对方不在线，消息会在对方上线后送达')}
        </div>
      )}

      <div className="chat-list" ref={scrollRef}>
        {messages.length === 0 && failed.length === 0 && <div className="chat-empty">发个消息，开始聊天吧</div>}
        {messages.map((m) => <MsgRow key={m.id} m={m} onOpenImage={setImage} onOpenAudio={setAudio} onOpenVideo={setVideo} />)}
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

      {(pending.length > 0) && (
        <div className="chat-pending">
          {pending.map((p) => (
            <span className="chip" key={p.key}>
              {p.kind === 'voice' ? `语音 ${p.secs}s${p.saving ? '（保存中…）' : ''}` : p.name}
              <button onClick={() => setPending((prev) => prev.filter((x) => x.key !== p.key))}>×</button>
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
          <button className="lite-btn tool-btn" onClick={() => void browse()}>文件</button>
          {rec === 'idle' && <button className="lite-btn tool-btn" onClick={() => setRec('ready')}>语音</button>}
          {rec === 'ready' && (
            <>
              <button className="lite-btn primary" onClick={() => void startRec()}>开始录音</button>
              <button className="lite-btn" onClick={cancelRec}>取消</button>
            </>
          )}
          {rec === 'recording' && (
            <>
              <span className="rec-dot" />
              <span className="rec-secs">{secs}s</span>
              <button className="lite-btn danger" onClick={() => void stopRec()}>结束录音</button>
            </>
          )}
          <button className="lite-btn tool-btn" onClick={() => setEmojiOpen((v) => !v)}>表情</button>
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
          disabled={batchBusy || pendingSaving || (!text.trim() && pending.length === 0)}
        >发送</button>
      </div>
      <div className="chat-hint">
        {sendKey === 'enter' ? 'Enter 发送 · Shift+Enter 换行' : 'Shift+Enter 发送 · Enter 换行'} · 可直接把文件拖进窗口
      </div>

      {/* 音频文件简易播放框；解码失败自动调用系统默认播放器 */}
      {audio && audio.file && (
        <div className="cd-mask" onClick={() => setAudio(null)}>
          <div className="cd-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">{baseName(audio.file)}</div>
            {audioErr ? (
              <div className="lite-audio-fail">
                <div>内置引擎无法解码该音频格式（{extOf(baseName(audio.file)).toUpperCase()}），已尝试用系统默认播放器打开；若系统未配置关联程序，会弹出系统提示。</div>
                <div className="lite-audio-fail-btns">
                  <button className="lite-btn primary" onClick={() => void sysOpen(audio.file!, '无法调用系统默认播放器')}>再次用系统播放器打开</button>
                </div>
              </div>
            ) : (
              <audio
                key={audio.id}
                ref={(el) => { audioElRef.current = el; }}
                className="lite-audio"
                src={toFileUrl(audio.file)}
                controls
                autoPlay
                onError={handleAudioError}
                onLoadedMetadata={() => { if (audioElRef.current) audioElRef.current.playbackRate = audioRate; }}
              />
            )}
            <div className="lite-audio-ctrl">
              <button
                className="lite-btn"
                disabled={audioList.findIndex((x) => x.id === audio.id) <= 0}
                onClick={() => { const i = audioList.findIndex((x) => x.id === audio.id); if (i > 0) setAudio(audioList[i - 1]); }}
              >‹ 上一条</button>
              <span className="flex1" />
              {[0.75, 1, 1.25, 1.5, 2].map((r) => (
                <button
                  key={r}
                  className={`lite-btn ${audioRate === r ? 'primary' : ''}`}
                  onClick={() => { setAudioRate(r); if (audioElRef.current) audioElRef.current.playbackRate = r; }}
                >{r}×</button>
              ))}
              <button
                className="lite-btn"
                disabled={audioList.findIndex((x) => x.id === audio.id) >= audioList.length - 1}
                onClick={() => { const i = audioList.findIndex((x) => x.id === audio.id); if (i < audioList.length - 1) setAudio(audioList[i + 1]); }}
              >下一条 ›</button>
            </div>
          </div>
        </div>
      )}

      {/* 图片内置预览：支持下载、转发 */}
      {image && image.file && (
        <div className="cd-mask lite-media-mask" onClick={() => setImage(null)}>
          <div className="lite-media-card" onClick={(e) => e.stopPropagation()}>
            <img className="lite-media-img" src={toFileUrl(image.file)} alt={baseName(image.file)} draggable={false} />
            <div className="lite-media-bar">
              <span className="lite-media-name">{baseName(image.file)}</span>
              <button className="lite-btn" onClick={() => void downloadMedia(image)}>下载</button>
              <button className="lite-btn" onClick={() => openForward(image)}>转发</button>
              <button className="lite-btn" onClick={() => void sysOpen(image.file!, '无法打开文件')}>打开原文件</button>
              <button className="lite-btn" onClick={() => setImage(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 视频播放框：内置引擎失败时自动调用系统默认播放器，支持下载、转发 */}
      {video && video.file && (
        <div className="cd-mask" onClick={() => setVideo(null)}>
          <div className="cd-card lite-video-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">{baseName(video.file)}</div>
            {videoErr ? (
              <div className="lite-audio-fail">
                <div>内置引擎无法解码该视频格式（{extOf(baseName(video.file)).toUpperCase()}），已尝试用系统默认播放器打开；若系统未配置关联程序，会弹出系统提示。</div>
                <div className="lite-audio-fail-btns">
                  <button className="lite-btn primary" onClick={() => void sysOpen(video.file!, '无法调用系统默认播放器')}>再次用系统播放器打开</button>
                </div>
              </div>
            ) : (
              <video
                key={video.id}
                className="lite-video"
                src={toFileUrl(video.file)}
                controls
                autoPlay
                onError={handleVideoError}
              />
            )}
            <div className="lite-video-foot">
              <button className="lite-btn" onClick={() => void downloadMedia(video)}>下载</button>
              <button className="lite-btn" onClick={() => openForward(video)}>转发</button>
              <button className="lite-btn" onClick={() => void sysOpen(video.file!, '无法调用系统默认播放器')}>用系统播放器打开</button>
              <button className="lite-btn" onClick={() => setVideo(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 转发给其他好友 */}
      {forwardMsg && forwardMsg.file && (
        <div className="cd-mask lite-media-mask" onClick={() => { if (!forwardBusy) setForwardMsg(null); }}>
          <div className="cd-card lite-forward-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">转发给好友</div>
            <div className="lite-forward-file">{baseName(forwardMsg.file)}</div>
            {forwardDone ? (
              <div className="lite-forward-ok">已转发给「{forwardDone}」</div>
            ) : (
              <div className="lite-forward-list">
                {forwardTargets.length === 0 && <div className="lite-forward-empty">暂无其他好友可转发</div>}
                {forwardTargets.map((c) => (
                  <button key={c.id} className="lite-forward-item" disabled={!!forwardBusy} onClick={() => void doForward(c)}>
                    <span className="lite-forward-name">{c.name}</span>
                    <span className={`lite-forward-state${c.online ? ' on' : ''}`}>
                      {forwardBusy === c.id ? '转发中…' : c.online ? '在线' : '离线'}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {forwardErr && <div className="lite-forward-err">{forwardErr}</div>}
            <div className="lite-audio-fail-btns">
              <button className="lite-btn" disabled={!!forwardBusy} onClick={() => setForwardMsg(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
      {notice && <div className="lite-toast">{notice}</div>}
    </div>
  );
};

function LiteApp() {
  const { contacts, self, refreshSelf } = useContacts();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const isAiSelected = selectedId === AI_FRIEND_ID;
  const { messages, sendText } = useChat(isAiSelected ? null : selectedId);
  const [aiCfg, setAiCfg] = useState<any>(null);
  const [contactMeta, setContactMeta] = useState<ContactMetaState>(DEFAULT_META);
  const [search, setSearch] = useState('');
  const [menuState, setMenuState] = useState<{ x: number; y: number; id: string; name: string } | null>(null);
  const [sepPopOpen, setSepPopOpen] = useState(false);
  const [aiDelOpen, setAiDelOpen] = useState(false);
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
  const [reqKeyFor, setReqKeyFor] = useState<FriendRequest | null>(null);
  const [reqKeyInput, setReqKeyInput] = useState('');
  const [reqKeyErr, setReqKeyErr] = useState('');
  const [gate, setGate] = useState<Contact | null>(null);
  const [gateSent, setGateSent] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<Contact | null>(null);

  // 界面模式与更新
  const [simple, setSimple] = useState(true);
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'system' | 'time'>('light');
  const [themeSchedule, setThemeSchedule] = useState<any>(null);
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
  // 首次启动模式选择 + 完整界面自动恢复
  const [needChoice, setNeedChoice] = useState(false);
  const [fullMissing, setFullMissing] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreErr, setRestoreErr] = useState('');

  useEffect(() => {
    const api = window.api as any;
    api.getRuntimeInfo().then((r: any) => {
      setRuntime({ version: r.version || '', isPortable: !!r.isPortable });
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
      const mode = ['dark', 'system', 'time'].includes(r.settings?.simpleTheme) ? r.settings.simpleTheme : 'light';
      const schedule = r.settings?.simpleSchedule || null;
      setThemeMode(mode);
      setThemeSchedule(schedule);
      setGuideOpen(!r.settings?.onboardingDone);
      applyLiteTheme(resolveTheme(mode, schedule));
    });
    api.getCryptoInfo?.().then((c: any) => { if (c?.strength) setMyStrength(c.strength); }).catch(() => { /* 忽略 */ });
    api.getModeInfo().then((m: any) => {
      setSimple(m.simpleMode !== false);
      setFullReady(!!m.fullUiReady);
      if (m.notice === 'full') setNotice('已切换到完整模式，界面已重新加载。');
      if (m.needModeChoice) setNeedChoice(true);
      if (m.pendingFullDownload && !m.fullUiReady) setFullMissing(true);
      setRestoring(!!m.restoringFull);
      setRestoreErr(m.restoreError || '');
      if (m.update?.hasUpdate) { setUpd(m.update); setUpdOpen(true); }
    });
    const offSet = (api as any).onSettingsChanged?.((s: any) => {
      if (!s) return;
      const mode = ['dark', 'system', 'time'].includes(s.simpleTheme) ? s.simpleTheme : 'light';
      setThemeMode(mode);
      setThemeSchedule(s.simpleSchedule || null);
    });
    api.onUpdate?.((info: any) => { setUpd(info); setUpdErr(''); setUpdOpen(true); });
    api.onUpdateProgress?.((p: any) => setUpdPct(p.percent));
    api.onModeProgress?.((p: any) => setModePct(p.percent));
    api.onRestoreError?.((err: string) => { setRestoring(false); setRestoreErr(err || '下载失败'); });
    const loadNet = () => api.getNetworkInfo().then((n: NetworkInfo) => setNet(n)).catch(() => { /* 忽略 */ });
    loadNet();
    const t = window.setInterval(loadNet, 60000);
    Promise.allSettled([api.getRuntimeInfo(), api.getModeInfo?.()]).finally(() => {
      document.documentElement.dataset.boot = '1';
    });
    return () => { window.clearInterval(t); if (offSet) offSet(); };
  }, []);

  useEffect(() => {
    const apply = () => applyLiteTheme(resolveTheme(themeMode, themeSchedule));
    apply();
    if (themeMode !== 'system' && themeMode !== 'time') return;
    const timer = window.setInterval(apply, 30000);
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onChange = apply;
    try { mq?.addEventListener?.('change', onChange); } catch { /* 旧版 Electron */ }
    return () => {
      window.clearInterval(timer);
      try { mq?.removeEventListener?.('change', onChange); } catch { /* ignore */ }
    };
  }, [themeMode, themeSchedule]);

  const pickContact = (c: Contact) => {
    if (c.id !== AI_FRIEND_ID && c.friend === false) {
      setGateSent(false);
      setGate(c);
      return;
    }
    if (chatOpen && selectedId === c.id) { setChatOpen(false); setView('chat'); return; }
    if (!chatOpen && selectedId === c.id) { setChatOpen(true); setView('chat'); return; }
    setSelectedId(c.id);
    setChatOpen(false);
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

  const acceptReq = async (r: FriendRequest) => {
    setReqKeyErr('');
    const res = await respond(r.id, true);
    if (res?.success === false) alert(res.error || '操作失败');
  };

  const confirmReqKey = async () => {
    if (!reqKeyFor) return;
    if (!reqKeyInput.trim()) { setReqKeyErr('请输入对方设置的连接密钥'); return; }
    setReqKeyErr('');
    const res = await respond(reqKeyFor.id, true, reqKeyInput);
    if (res?.success === false) { setReqKeyErr(res.error || '操作失败'); return; }
    setReqKeyFor(null);
    setReqKeyInput('');
  };

  const applyMode = async () => {
    const toSimple = modeAsk === 'simple';
    setModeAsk(null);
    setModeBusy(true);
    setModePct(0);
    setModeErr('');
    try {
      const r = await window.api.setMode(toSimple);
      if (!r?.success) {
        setModeBusy(false);
        setModePct(null);
        if (!(r as any).canceled) setModeErr(r?.error || '切换失败');
      }
    } catch (e: any) {
      setModeBusy(false);
      setModePct(null);
      setModeErr(e?.message || '切换失败');
    }
  };

  /** 首次启动界面选择：直接落盘；选完整界面时主进程下载完成后自动重启 */
  const chooseMode = async (simpleMode: boolean) => {
    setModeErr('');
    if (!simpleMode) { setModeBusy(true); setModePct(0); }
    try {
      const r = await window.api.chooseStartMode(simpleMode);
      setModeBusy(false);
      setModePct(null);
      if (r?.success) {
        if (!r.restarting) { setNeedChoice(false); setFullMissing(false); }
        return;
      }
      if (!(r as any).canceled) setModeErr(r?.error || '操作失败');
    } catch (e: any) {
      setModeBusy(false);
      setModePct(null);
      setModeErr(e?.message || '操作失败');
    }
  };

  const cancelFirstDownload = async () => {
    await (window.api as any).cancelModeDownload?.().catch(() => null);
    setModeBusy(false);
    setModePct(null);
    setRestoring(false);
    setRestoreErr('');
  };

  const finishGuide = async () => {
    setGuideOpen(false);
    await window.api.setSettings({ onboardingDone: true });
  };

  const retryRestore = async () => {
    setRestoreErr('');
    setModePct(0);
    const r = await window.api.retryRestoreFull();
    if (!r?.success) setRestoreErr(r?.error || '下载失败');
    else { setFullMissing(false); setRestoring(true); }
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
    if (r?.canceled) {
      setUpdBusy(false);
      setUpdPct(null);
      return;
    }
    if (!r?.ok) {
      setUpdBusy(false);
      setUpdErr(r?.error || '下载失败');
    }
  };

  const cancelUpdate = async () => {
    await window.api.cancelDownload();
    setUpdBusy(false);
    setUpdPct(null);
  };

  const friends = contacts.filter((c) => !c.lan);
  const aiContact = useMemo<Contact>(() => ({
    id: AI_FRIEND_ID, name: 'AI 助手', host: '', port: 0, online: aiConfigured(aiCfg), friend: true,
  } as any), [aiCfg]);
  const listSections = useMemo(
    () => buildListSections(contacts, aiContact, aiCfg, contactMeta, search),
    [contacts, aiContact, aiCfg, contactMeta, search],
  );
  const hiddenCount = useMemo(
    () => Object.values(contactMeta.items || {}).filter((it) => it?.hidden).length,
    [contactMeta],
  );
  const saveMetaItem = (id: string, patch: Partial<ContactMetaItem>) => {
    void (window as any).api.contactMeta.setItem(id, patch).then((m: ContactMetaState) => { if (m) setContactMeta(m); });
  };
  const selected = contacts.find((c) => c.id === selectedId) || null;
  const liteTheme = resolveTheme(themeMode, themeSchedule);
  const brandIcon = useMemo(() => drawLiteIcon(liteTheme, 256), [liteTheme]);
  const headerMenus = (
    <LiteHeaderMenus
      transfers={transfers}
      modeBusy={modeBusy}
      modePct={modePct}
      fullReady={fullReady}
      onSwitchFull={() => { setModeErr(''); setModeAsk('full'); }}
      onCancelBusy={() => { setModeBusy(false); setModePct(null); setRestoring(false); setRestoreErr(''); }}
    />
  );

  const row = (c: Contact) => {
    const isAi = c.id === AI_FRIEND_ID;
    const m = contactMeta.items[c.id] || {};
    const isPinned = !listSections.searching && !!m.pinned;
    const online = isAi ? aiConfigured(aiCfg) : c.online;
    return (
      <div
        key={c.id}
        className={`contact ${selectedId === c.id ? 'active' : ''} ${online ? 'on' : c.connecting ? 'wait' : ''}`}
        onClick={() => pickContact(c)}
        onContextMenu={(e) => { if (c.friend === false) return; e.preventDefault(); setMenuState({ x: e.clientX, y: e.clientY, id: c.id, name: c.name }); }}
      >
        <span className="dot" />
        <span className="contact-name" title={m.remark ? `备注：${m.remark}（原名：${c.name}）` : c.name}>{m.remark || c.name}</span>
        {isPinned && <span className="contact-tag">置顶</span>}
        {isAi && <span className="contact-tag">AI</span>}
        {!isAi && m.hidden && <span className="contact-tag">隐藏</span>}
        {!isAi && c.lan && <span className="contact-tag">{c.friend === false ? '未通过申请' : '局域网'}</span>}
        {c.friend !== false && (
          <button
            className="lite-row-menu"
            title="置顶 / 隐藏 / 备注"
            onClick={(e) => { e.stopPropagation(); const r = (e.currentTarget.parentElement || e.currentTarget).getBoundingClientRect(); setMenuState({ x: r.left, y: r.bottom + 4, id: c.id, name: c.name }); }}
          >⋯</button>
        )}
        {(isAi || (!c.lan && c.friend !== false)) && (
          <button
            className="contact-del"
            title={isAi ? '删除 AI（清除本地 API 配置）' : '删除好友'}
            onClick={(e) => { e.stopPropagation(); if (isAi) setAiDelOpen(true); else setRemoveTarget(c); }}
          >×</button>
        )}
      </div>
    );
  };

  useEffect(() => {
    const api = (window as any).api;
    api.contactMeta?.get?.().then((m: any) => { if (m) setContactMeta(m); }).catch(() => {});
    api.ai?.getConfig?.().then((c: any) => setAiCfg(c)).catch(() => {});
    const off1 = api.contactMeta?.onChanged?.((m: any) => { if (m) setContactMeta(m); });
    const off2 = api.ai?.onConfigChanged?.((c: any) => setAiCfg(c));
    return () => { off1 && off1(); off2 && off2(); };
  }, []);

  return (
    <div className="lite-root">
      <div className="lite-side">
        <div className="side-top">
          <div className="name">{self.name || '安全传输'}</div>
          <div className="ver">{runtime.version || ''} · {runtime.isPortable ? '便携版' : '安装版'} · 简易模式</div>
        </div>
        <div className="side-search-lite">
          <div className="side-search-box">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索好友 / IP / 备注（含隐藏）" />
            {search && <button className="search-clear" onClick={() => setSearch('')}>×</button>}
          </div>
          <button className="side-pin-btn" onClick={() => setSepPopOpen((v) => !v)} title="置顶分隔样式"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="18.5" cy="12" r="2" fill="currentColor"/></svg></button>
          {sepPopOpen && (
            <div className="sep-quick-pop">
              <div className="sep-quick-title">置顶分隔样式（全部好友通用）</div>
              <PinSeparatorSettings variant="lite" />
            </div>
          )}
        </div>
        <div className="side-actions">
          <button className="lite-btn" onClick={() => { setAddErr(''); setAddOpen(true); }}>添加好友</button>
          <button className="lite-btn" onClick={() => { setReqOpen(true); setReqKeyFor(null); setReqKeyInput(''); setReqKeyErr(''); }}>申请{requests.length ? `（${requests.length}）` : ''}</button>
          <button className="lite-btn" onClick={() => setView((v) => (v === 'settings' ? 'chat' : 'settings'))}>设置</button>
        </div>
        <div className="side-list">
          <div className="side-sec">{listSections.searching ? '搜索结果（含已隐藏项，无数量上限）' : '好友列表（右键或 ⋯ 可置顶 / 隐藏 / 备注）'}</div>
          {listSections.pinned.map(row)}
          {listSections.pinned.length > 0 && listSections.unpinned.length > 0 && (
            <PinSeparator prefs={contactMeta.prefs} variant="lite" />
          )}
          {listSections.unpinned.map(row)}
          {listSections.pinned.length === 0 && listSections.unpinned.length === 0 && (
            <div className="side-empty">
              {listSections.searching
                ? '未找到匹配的好友；隐藏的好友也可通过名称、备注或 IP 搜索到。'
                : hiddenCount > 0
                  ? '部分好友已设为隐藏，可在上方搜索名称找回。'
                  : '同一网络下的设备会自动出现在这里；也可以点「添加好友」输入对方 IP 直接添加。'}
            </div>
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
            onCancelMode={() => void cancelFirstDownload()}
            onCheckUpdate={() => void checkUpdate()}
            onClose={() => setView('chat')}
            onProfileSaved={refreshSelf}
            onSendKeyChange={setSendKey}
            onStrengthChange={setMyStrength}
            onThemeChange={(mode, schedule) => { setThemeMode(mode); setThemeSchedule(schedule); }}
          />
        ) : chatOpen && isAiSelected ? (
          <AiChatPane variant="lite" onBackHome={() => setChatOpen(false)} onDeleteDone={() => { setSelectedId(null); setChatOpen(false); }} />
        ) : chatOpen && selected ? (
          <ChatPane
            key={selected.id}
            contact={selected}
            contacts={friends}
            messages={messages}
            transfers={transfers}
            sendKey={sendKey}
            myStrength={myStrength}
            onSend={(t) => sendText(selected.id, t)}
            onFile={sendFile}
            onConnect={(id) => window.api.connectPeer(id)}
            onBack={() => setChatOpen(false)}
            headerExtra={headerMenus}
          />
        ) : (selected || isAiSelected) ? (
          <>
            <div className="lite-set-head">
              <b>安全传输</b>
              <span className="flex1" />
              {headerMenus}
            </div>
            <div className="lite-home-panel" data-lite-home-for={isAiSelected ? AI_FRIEND_ID : selected!.id} style={{ padding: '22px 18px' }}>
              <div style={{ fontSize: '16px', fontWeight: 700, marginBottom: '6px' }}>{isAiSelected ? 'AI 助手' : (contactMeta.items[selected!.id]?.remark || selected!.name)}</div>
              <div style={{ fontSize: '12.5px', color: '#555', marginBottom: '16px' }}>{isAiSelected ? 'AI 助手' : (selected!.online ? '在线' : '离线')}{!isAiSelected && selected?.host ? ` · ${selected.host}` : ''}</div>
              <button type="button" className="lite-btn primary" onClick={() => setChatOpen(true)} style={{ padding: '7px 18px' }}>进入聊天</button>
              <div style={{ fontSize: '11.5px', color: '#777', marginTop: '10px' }}>再点击一次左侧该好友即可进入聊天</div>
            </div>
          </>
        ) : (
          <>
            <div className="lite-set-head">
              <b>安全传输</b>
              <span className="flex1" />
              {headerMenus}
            </div>
            <div className="lite-empty-chat">
              <img className="lite-empty-logo" src={brandIcon} alt="" draggable={false} />
              <div className="lite-empty-title">选择一个好友开始聊天</div>
            </div>
          </>
        )}
      </div>

      <ContactActionPopover
        open={!!menuState && contacts.find((x: any) => x.id === menuState!.id)?.friend !== false}
        x={menuState?.x || 0}
        y={menuState?.y || 0}
        name={menuState?.name || ''}
        meta={menuState ? contactMeta.items[menuState.id] : undefined}
        variant="lite"
        isAi={menuState?.id === AI_FRIEND_ID}
        onClose={() => setMenuState(null)}
        onSave={(patch) => { if (menuState) saveMetaItem(menuState.id, patch); }}
        onDelete={(() => {
          if (!menuState) return undefined;
          if (menuState.id === AI_FRIEND_ID) return () => { setMenuState(null); setAiDelOpen(true); };
          const c = contacts.find((x: any) => x.id === menuState.id);
          if (c && !(c as any).lan) return () => { setMenuState(null); setRemoveTarget(c); };
          return undefined;
        })()}
      />
      <CountdownDialog
        open={aiDelOpen}
        title="删除 AI 好友并清除本地 API 配置"
        description={<>删除 AI 助手将<strong>同时删除保存在本地的 API Key 与接口配置</strong>，AI 会从好友列表移除（聊天历史保留）。此操作不可撤销。普通好友与软件其他功能不受影响。</>}
        seconds={5}
        confirmText="确认删除并清除配置"
        danger
        onCancel={() => setAiDelOpen(false)}
        onConfirm={() => {
          void (window as any).api.ai.removeAi().then(() => {
            if (selectedId === AI_FRIEND_ID) { setSelectedId(null); setChatOpen(false); }
            setAiDelOpen(false);
          });
        }}
      />
      {/* 添加好友 */}
      {addOpen && (
        <div className="cd-mask" onClick={() => setAddOpen(false)}>
          <div className="cd-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">添加好友</div>
            <div className="lite-row"><label>地址</label><input className="lite-input flex1" value={host} onChange={(e) => setHost(e.target.value)} placeholder="对方 IP 或主机名" /></div>
            <div className="lite-row"><label>端口</label><input className="lite-input" value={port} onChange={(e) => setPort(e.target.value)} /></div>
            <div className="lite-row"><label>密钥（可选）</label><input className="lite-input flex1" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="可留空；填写后对方同意申请时需输入相同密钥" /></div>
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

      {/* 好友申请列表：带密钥的申请需先输入相同密钥才能同意 */}
      {reqOpen && (
        <div className="cd-mask" onClick={() => { setReqOpen(false); setReqKeyFor(null); setReqKeyErr(''); }}>
          <div className="cd-card" onClick={(e) => e.stopPropagation()}>
            {reqKeyFor ? (
              <>
                <div className="cd-title">输入连接密钥</div>
                <div className="cd-desc">「{reqKeyFor.name}」的好友申请设置了连接密钥，请输入与对方相同的密钥后才能同意并建立连接。</div>
                <div className="lite-row">
                  <label>连接密钥</label>
                  <input
                    className="lite-input flex1"
                    type="password"
                    value={reqKeyInput}
                    autoFocus
                    onChange={(e) => setReqKeyInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void confirmReqKey(); }}
                    placeholder="输入对方设置的连接密钥"
                  />
                </div>
                {reqKeyErr && <div className="err">{reqKeyErr}</div>}
                <div className="cd-actions">
                  <button className="cd-btn" onClick={() => { setReqKeyFor(null); setReqKeyInput(''); setReqKeyErr(''); }}>取消</button>
                  <button className="cd-btn primary" onClick={() => void confirmReqKey()} disabled={!reqKeyInput.trim()}>同意并连接</button>
                </div>
              </>
            ) : (
              <>
                <div className="cd-title">好友申请</div>
                {requests.length === 0 && <div className="cd-desc">暂无申请</div>}
                {requests.map((r) => (
                  <div className="lite-row" key={r.id}>
                    <span className="flex1">{r.name}（{r.host}:{r.port}）{r.keyRequired ? ' · 需要连接密钥' : ''}</span>
                    <button
                      className="lite-btn primary"
                      onClick={() => {
                        if (r.keyRequired) {
                          setReqKeyFor(r);
                          setReqKeyInput('');
                          setReqKeyErr('');
                        } else {
                          void acceptReq(r);
                        }
                      }}
                    >同意</button>
                    <button className="lite-btn" onClick={() => void respond(r.id, false)}>拒绝</button>
                  </div>
                ))}
                <div className="cd-actions"><button className="cd-btn" onClick={() => setReqOpen(false)}>关闭</button></div>
              </>
            )}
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
            if (selectedId === removeTarget.id) { setSelectedId(null); setChatOpen(false); }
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
        description="确认后删除本机缓存的完整界面资源并切到简易模式（好友、聊天记录、密钥与接收的文件均保留）。之后切回完整模式需联网重新下载。"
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

      {/* 首次安装：选择简易模式或下载完整界面（避免用户找不到完整界面入口） */}
      {needChoice && (
        <div className="cd-mask">
          <div className="cd-card">
            <div className="cd-title">选择界面模式</div>
            <div className="cd-desc">
              简易模式轻量省资源、原生窗口；完整模式界面更精美（Liquid Glass 玻璃质感）。选择完整模式将联网下载界面资源包，之后可随时在「设置 → 运行偏好」中切换。
            </div>
            {modeErr && <div className="err">{modeErr}</div>}
            <div className="cd-progress">{modeBusy ? `正在下载… ${modePct ?? 0}%` : ''}</div>
            <div className="cd-actions">
              {modeBusy ? (
                <button className="cd-btn danger" onClick={() => void cancelFirstDownload()}>取消下载</button>
              ) : (
                <>
                  <button className="cd-btn" onClick={() => void chooseMode(true)}>使用简易模式</button>
                  <button className="cd-btn primary" onClick={() => void chooseMode(false)}>下载并使用完整界面</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {guideOpen && !needChoice && (
        <div className="cd-mask">
          <div className="cd-card lite-guide-card">
            <img className="lite-guide-logo" src={brandIcon} alt="" draggable={false} />
            <div className="cd-title">欢迎使用安全传输</div>
            <div className="cd-desc">
              同一网络下可直接发现设备；跨网络时输入对方的固定地址。文字、语音和文件均经端到端加密，原图原文件无损传输。
            </div>
            <div className="cd-actions">
              <button className="cd-btn primary" onClick={() => void finishGuide()}>开始使用</button>
            </div>
          </div>
        </div>
      )}

      {/* 完整界面手动下载确认（不自动下载） */}
      <CountdownDialog
        open={fullMissing && !needChoice}
        seconds={0}
        title="下载完整界面资源"
        description="完整界面资源尚未下载或与当前版本不匹配。你可以主动下载完整界面资源，或继续使用轻量省资源的简易模式。"
        confirmText="下载并使用完整界面"
        cancelText="使用简易模式"
        onCancel={() => void chooseMode(true)}
        onConfirm={() => void retryRestore()}
      />

      {/* 完整界面下载进度 / 失败重试：取消不重启 */}
      {(restoring || restoreErr) && !needChoice && (
        <div className="cd-mask">
          <div className="cd-card">
            <div className="cd-title">{restoreErr && !restoring ? '完整界面下载失败' : '正在下载完整界面'}</div>
            <div className="cd-desc">
              {restoreErr && !restoring
                ? restoreErr + '。可重新下载，或继续使用简易模式。'
                : `正在下载完整界面资源包（${modePct ?? 0}%），完成后自动重启进入完整界面。`}
            </div>
            <div className="cd-actions">
              <button
                className="cd-btn"
                onClick={() => {
                  void (window.api as any).cancelModeDownload?.();
                  setRestoring(false);
                  setModePct(null);
                  void window.api.setSettings({ simpleMode: true });
                  void chooseMode(true);
                }}
              >取消下载并使用简易模式</button>
              {(!restoring || !!restoreErr) && (
                <button className="cd-btn primary" onClick={() => void retryRestore()}>重新下载</button>
              )}
            </div>
          </div>
        </div>
      )}

      <UpdateDialog
        open={updOpen}
        info={upd}
        busy={updBusy}
        progress={updPct}
        error={updErr}
        onUpdate={() => void startUpdate()}
        onCancel={() => void cancelUpdate()}
        onClose={() => setUpdOpen(false)}
      />
    </div>
  );
}

/** 独立 AI 窗口根组件：随安装包内置，升级替换完整界面资源包期间也可独立打开与聊天 */
function StandaloneAiRoot() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    document.title = 'AI 助手 - 安全传输';
    const applySettings = (s: any) => {
      const mode = ['dark', 'system', 'time'].includes(s?.simpleTheme) ? s.simpleTheme : 'light';
      const resolved = resolveTheme(mode, s?.simpleSchedule || null);
      applyLiteTheme(resolved);
      setDark(resolved === 'dark');
      document.documentElement.dataset.boot = '1';
    };
    void window.api.getSettings?.().then((s: any) => applySettings(s)).catch(() => {
      document.documentElement.dataset.liteTheme = 'light';
      document.documentElement.dataset.boot = '1';
    });
    const off = (window.api as any).onSettingsChanged?.((s: any) => { if (s && (s.simpleTheme || s.simpleSchedule)) applySettings(s); });
    const timer = window.setInterval(() => {
      void window.api.getSettings?.().then((s: any) => {
        if (s && (s.simpleTheme === 'system' || s.simpleTheme === 'time')) applySettings(s);
      }).catch(() => {});
    }, 30000);
    return () => { if (off) off(); window.clearInterval(timer); };
  }, []);
  return (
    <div className="lite-ai-standalone-root" style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: dark ? '#000000' : '#ffffff' }}>
      <AiChatPane variant="lite" standalone />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {window.location.hash.replace(/^#/, '') === 'ai' ? <StandaloneAiRoot /> : <LiteApp />}
  </React.StrictMode>
);

void initHintLevel();
