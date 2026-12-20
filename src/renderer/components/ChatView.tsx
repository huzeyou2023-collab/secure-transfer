import React, { useState, useRef, useEffect, useCallback } from 'react';
import type { Contact, ChatMessage, FileProgress, EncryptionStrength } from '../types';
import { ENCRYPTION_STRENGTHS } from '../types';
import { getInitials, getAvatarGradient } from '../services/device';
import { WavRecorder } from '../services/wav';
import { isImage, isVideo, isAudioFile, extOf, toFileUrl } from '../services/media';
import { VideoThumb } from './VideoThumb';
import { Icon } from './Icons';
import { EMOJI_LIST, emojiUrl, splitRich, getRecent, pushRecent } from '../emoji';

/** 输入框高度：未聚焦单行 56px，聚焦两行 140px，放大默认 230px，可拖动顶部握条磁吸调整 */
const CARD_COLLAPSED = 140;
const EXPANDED_DETENTS = [230, 290, 350];
const CARD_MAX = 420;
const GRIP_HOLD_MS = 140;
function magnetHeight(raw: number): number {
  const v = Math.min(CARD_MAX, Math.max(EXPANDED_DETENTS[0] - 36, raw));
  for (const d of EXPANDED_DETENTS) {
    const diff = v - d;
    const tol = 26;
    if (Math.abs(diff) <= tol) {
      const x = Math.abs(diff) / tol;
      return d + Math.sign(diff) * tol * Math.pow(x, 1.65);
    }
  }
  return v;
}

/** 消息正文富文本：[表情名] 渲染为内联表情图 */
const RichText: React.FC<{ text: string }> = ({ text }) => (
  <>
    {splitRich(text).map((seg, i) =>
      seg.type === 'text' ? (
        <span key={i}>{seg.value}</span>
      ) : (
        <img
          key={i}
          className="emoji-inline"
          src={emojiUrl(seg.id)}
          alt={seg.token}
          title={seg.token}
          draggable={false}
        />
      ),
    )}
  </>
);

const StatusTag: React.FC<{ status: ChatMessage['status'] }> = ({ status }) => {
  if (status === 'read') {
    return <span className="msg-tag tag-read">已读</span>;
  }
  if (status === 'delivered' || status === 'sent') {
    return <span className="msg-tag tag-ok">已发送</span>;
  }
  if (status === 'sending') {
    return <span className="msg-tag tag-sending">发送中</span>;
  }
  return <span className="msg-tag tag-failed">发送失败</span>;
};

/** 语音内置播放器：模块级单例，同时只播一条；订阅集合让各气泡同步播放状态 */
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

/** 语音气泡：微信式——单击内置播放，播放中显示声波动画与时长，不跳系统播放器 */
const VoiceBubble: React.FC<{ msg: ChatMessage }> = ({ msg }) => {
  const time = new Date(msg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const mine = msg.dir === 'out';
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const cb = (id: string | null) => setPlaying(id === msg.id);
    voiceCbs.add(cb);
    return () => {
      voiceCbs.delete(cb);
      if (voiceId === msg.id) stopVoice();
    };
  }, [msg.id]);
  const loading = !mine && msg.pending;
  const failed = !mine && msg.failed;
  const label = loading ? '接收中…' : failed ? '接收失败' : `${msg.secs || 0}″`;
  return (
    <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
      <div
        className={`bubble voice${playing ? ' playing' : ''}${loading ? ' pending' : ''}${failed ? ' failed' : ''}`}
        onClick={() => { if (!loading && !failed) toggleVoice(msg); }}
        title={loading ? '正在接收语音' : failed ? '语音接收失败' : playing ? '停止播放' : '播放语音'}
      >
        {!mine && <div className="bubble-name">{msg.name}</div>}
        <div className="voice-body" style={{ width: Math.min(96 + (msg.secs || 0) * 4, 230) }}>
          <span className="voice-icon">
            {playing ? <span className="voice-bars"><i /><i /><i /></span> : <Icon name="mic" size={16} />}
          </span>
          <span className="voice-secs">{label}</span>
        </div>
        <div className="bubble-meta">
          {time}
          {mine && <StatusTag status={msg.status} />}
        </div>
      </div>
    </div>
  );
};

/** 从绝对路径取文件名（跨 Windows / POSIX 分隔符） */
function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

/** 文件大小显示（气泡用） */
function fmtBytes(n?: number): string {
  if (n == null || n < 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

/** 媒体弹层回调（图片大图 / 视频播放 / 音频播放器） */
interface MediaHandlers {
  onOpenImage: (m: ChatMessage) => void;
  onOpenVideo: (m: ChatMessage) => void;
  onOpenAudio: (m: ChatMessage) => void;
}

/** 文件气泡：图片→缩略预览、视频→封面+播放键、音频→播放简卡，其余走普通文件样式 */
const FileBubble: React.FC<{ msg: ChatMessage } & MediaHandlers> = ({ msg, onOpenImage, onOpenVideo, onOpenAudio }) => {
  const time = new Date(msg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const mine = msg.dir === 'out';
  const name = msg.file ? baseName(msg.file) : (msg.fname || '文件');
  const loading = !mine && msg.pending;
  const failed = !mine && msg.failed;
  const sizeText = loading ? '接收中…' : failed ? '接收失败' : fmtBytes(msg.size);
  const open = async () => {
    if (!msg.file) return;
    const r = await (window.api as any).openPath(msg.file);
    if (!r?.success) alert(mine ? '源文件已不在原位置' : '文件不存在或已被清理');
  };
  const mediaCls = `bubble media${loading ? ' pending' : ''}${failed ? ' failed' : ''}`;

  // 图片：优先代理缩略图，无代理时直接加载原图
  if (isImage(name) && !loading && !failed) {
    const src = msg.preview ? toFileUrl(msg.preview) : (msg.file ? toFileUrl(msg.file) : '');
    return (
      <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
        <div className={mediaCls}>
          {!mine && <div className="bubble-name">{msg.name}</div>}
          <div className="media-body" onClick={() => onOpenImage(msg)} title="点击查看大图">
            <img className="media-thumb" src={src} alt={name} draggable={false} loading="lazy" />
          </div>
          <div className="bubble-meta">
            {time}
            <span className="media-type">{extOf(name).toUpperCase()}</span>
            <button className="media-open-btn" onClick={open} title="打开原文件">{fmtBytes(msg.size)}</button>
            {mine && <StatusTag status={msg.status} />}
          </div>
        </div>
      </div>
    );
  }
  // 视频：封面（代理图 / 首帧）+ 播放键
  if (isVideo(name) && !loading && !failed) {
    return (
      <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
        <div className={mediaCls}>
          {!mine && <div className="bubble-name">{msg.name}</div>}
          <div className="media-body" onClick={() => onOpenVideo(msg)} title="点击播放视频">
            {msg.file && <VideoThumb msgId={msg.id} file={msg.file} preview={msg.preview} className="media-thumb" />}
            <span className="media-play"><Icon name="play" size={20} /></span>
          </div>
          <div className="bubble-meta">
            {time}
            <span className="media-type">视频 · {extOf(name).toUpperCase()}</span>
            <button className="media-open-btn" onClick={open} title="打开原文件">{fmtBytes(msg.size)}</button>
            {mine && <StatusTag status={msg.status} />}
          </div>
        </div>
      </div>
    );
  }
  // 音频文件（与内置语音消息区分：kind='voice' 才走语音气泡）
  if (isAudioFile(name) && !loading && !failed) {
    return (
      <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
        <div className={`bubble file audio-file${loading ? ' pending' : ''}${failed ? ' failed' : ''}`} onClick={() => onOpenAudio(msg)} title="点击播放音频">
          {!mine && <div className="bubble-name">{msg.name}</div>}
          <div className="file-body">
            <span className="file-icon audio-icon"><Icon name="play" size={16} /></span>
            <span className="file-info">
              <span className="file-name">{name}</span>
              <span className="file-size">{sizeText} · {extOf(name).toUpperCase()}</span>
            </span>
          </div>
          <div className="bubble-meta">
            {time}
            {mine && <StatusTag status={msg.status} />}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
      <div className={`bubble file${loading ? ' pending' : ''}${failed ? ' failed' : ''}`} onDoubleClick={open} title={loading ? '正在接收文件' : failed ? '文件接收失败' : '双击打开文件'}>
        {!mine && <div className="bubble-name">{msg.name}</div>}
        <div className="file-body">
          <span className="file-icon"><Icon name="file" size={18} /></span>
          <span className="file-info">
            <span className="file-name">{name}</span>
            <span className="file-size">{sizeText}</span>
          </span>
        </div>
        <div className="bubble-meta">
          {time}
          {mine && <StatusTag status={msg.status} />}
        </div>
      </div>
    </div>
  );
};

const Bubble: React.FC<{ msg: ChatMessage } & MediaHandlers> = ({ msg, onOpenImage, onOpenVideo, onOpenAudio }) => {
  if (msg.kind === 'voice') return <VoiceBubble msg={msg} />;
  if (msg.kind === 'file') return <FileBubble msg={msg} onOpenImage={onOpenImage} onOpenVideo={onOpenVideo} onOpenAudio={onOpenAudio} />;
  const time = new Date(msg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const mine = msg.dir === 'out';
  return (
    <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
      <div className="bubble">
        {!mine && <div className="bubble-name">{msg.name}</div>}
        <div className="bubble-text"><RichText text={msg.text} /></div>
        <div className="bubble-meta">
          {time}
          {mine && <StatusTag status={msg.status} />}
        </div>
      </div>
    </div>
  );
};

/** 音频文件简易播放框：暂停/快进由原生控件承担，附倍速与上一条/下一条切换（微信同款交互） */
const AudioPlayerModal: React.FC<{ list: ChatMessage[]; curId: string; onPick: (id: string) => void; onClose: () => void }> = ({ list, curId, onPick, onClose }) => {
  const idx = list.findIndex((m) => m.id === curId);
  const m = list[idx];
  const [rate, setRate] = useState(1);
  const [audioErr, setAudioErr] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fallbackRef = useRef('');
  useEffect(() => { setAudioErr(false); }, [curId]);
  useEffect(() => { fallbackRef.current = ''; }, [curId]);
  if (!m || !m.file) return null;
  const openDefault = () => { void (window.api as any).openPath(m.file); };
  const jump = (d: number) => {
    const n = list[idx + d];
    if (n) onPick(n.id);
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-card audio-modal" onClick={(e) => e.stopPropagation()}>
        <div className="audio-modal-head">
          <span className="audio-modal-title">{baseName(m.file)}</span>
          <button className="settings-close glass-btn" onClick={onClose} title="关闭">×</button>
        </div>
        {audioErr ? (
          <div className="audio-modal-fail">
            <div>内置引擎无法解码该音频格式（{extOf(m.file).toUpperCase()}），已尝试用系统默认播放器打开。</div>
            <div className="audio-modal-fail-btns">
              <button className="btn btn-sm glass-btn" onClick={openDefault}>再次用系统播放器打开</button>
            </div>
          </div>
        ) : (
          <audio
            key={m.id}
            ref={(el) => { audioRef.current = el; }}
            className="audio-modal-el"
            src={toFileUrl(m.file)}
            controls
            autoPlay
            onError={() => {
              setAudioErr(true);
              if (fallbackRef.current !== m.id) { fallbackRef.current = m.id; openDefault(); }
            }}
            onLoadedMetadata={() => { if (audioRef.current) audioRef.current.playbackRate = rate; }}
          />
        )}
        <div className="audio-modal-ctrl">
          <button className="btn btn-sm glass-btn" onClick={() => jump(-1)} disabled={idx <= 0}>‹ 上一条</button>
          <div className="audio-rate-row">
            {[0.75, 1, 1.25, 1.5, 2].map((r) => (
              <button
                key={r}
                className={`audio-rate${rate === r ? ' on' : ''}`}
                onClick={() => { setRate(r); if (audioRef.current) audioRef.current.playbackRate = r; }}
              >{r}×</button>
            ))}
          </div>
          <button className="btn btn-sm glass-btn" onClick={() => jump(1)} disabled={idx >= list.length - 1}>下一条 ›</button>
        </div>
      </div>
    </div>
  );
};

const TransferRow: React.FC<{ t: FileProgress }> = ({ t }) => {
  const failed = t.status === 'failed' || t.status === 'rejected';
  const done = t.status === 'done';
  const waiting = t.status === 'waiting';
  return (
    <div className={`transfer-row ${failed ? 'transfer-failed' : ''} ${done ? 'transfer-done' : ''}`}>
      <div className="d-flex justify-content-between align-items-center gap-2">
        <span className="transfer-name">
          <Icon name={t.direction === 'in' ? 'download' : 'upload'} size={15} /> {t.name}
        </span>
        <span className="transfer-pct">
          {done ? '已完成' : failed ? '失败' : `${t.percent}%`}
        </span>
      </div>
      {(t.status === 'transferring') && (
        <div className="progress mt-2"><div className="progress-bar" style={{ width: `${t.percent}%` }} /></div>
      )}
      {(failed || waiting) && (
        <div className={`transfer-msg ${failed ? 'transfer-msg-fail' : ''}`}>
          {failed ? t.error : t.error || '等待接收方确认…'}
        </div>
      )}
    </div>
  );
};

/** 发送失败提示：渲染在聊天消息流内（跟随滚动），定时自动消失，也可手动关闭 */
const InlineFail: React.FC<{ t: FileProgress; onClose: () => void }> = ({ t, onClose }) => (
  <div className="transfer-inline">
    <span className="transfer-inline-icon"><Icon name="upload" size={14} /></span>
    <span className="transfer-inline-body">
      <span className="transfer-inline-name">{t.name}</span>
      <span className="transfer-inline-err">{t.error || '发送失败'}</span>
    </span>
    <button className="transfer-inline-x" onClick={onClose} title="关闭提示">×</button>
  </div>
);

/** 待发条目：文件和语音共用一条有序队列，保持添加/录制顺序 */
interface PendingItem {
  key: string;
  kind: 'file' | 'voice';
  path: string;
  name: string;
  secs?: number;
  saving?: boolean;
}

interface Props {
  contact: Contact;
  /** 全部好友（转发媒体时选择目标） */
  contacts: Contact[];
  messages: ChatMessage[];
  transfers: FileProgress[];
  sendKeyMode: 'enter' | 'shift-enter';
  /** 本机全局加密强度（设置里改；用于与对方强度对比展示） */
  myStrength: EncryptionStrength;
  onBack: () => void;
  onSend: (text: string) => void;
  onFile: (path: string, opts?: { kind?: 'voice'; secs?: number }) => Promise<boolean>;
  onConnect: (peerId: string) => Promise<{ success: boolean; pending?: boolean; error?: string }>;
}

export const ChatView: React.FC<Props> = ({ contact, contacts, messages, transfers, sendKeyMode, myStrength, onBack, onSend, onFile, onConnect }) => {
  const [text, setText] = useState('');
  /** 是否处于输入态：未聚焦为单行条形，聚焦展开到 140px，并显示提示与放大键 */
  const [focused, setFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** 录音三段式：idle 未开始 → ready 已点语音、待确认开始 → recording 录制中 */
  const [recState, setRecState] = useState<'idle' | 'ready' | 'recording'>('idle');
  const recording = recState === 'recording';
  const [micFlash, setMicFlash] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<{ text: string; ok?: boolean } | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => getRecent());
  const [expanded, setExpanded] = useState(false);
  const [cardH, setCardH] = useState(EXPANDED_DETENTS[0]);
  const [resizing, setResizing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [gripLit, setGripLit] = useState(false);
  const [gripGx, setGripGx] = useState('50%');
  const [addrCopied, setAddrCopied] = useState(false);
  /** 待发区：多个文件/语音挂到输入框，共用一条队列按添加/录制顺序逐个真正发出 */
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchRef = useRef(false);
  const pendingSeq = useRef(0);
  const pendingSaving = pending.some((p) => p.saving);
  const [recSecs, setRecSecs] = useState(0);
  const recRef = useRef<WavRecorder | null>(null);
  const recStartRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastExpandedH = useRef(EXPANDED_DETENTS[0]);
  const cardHRef = useRef(EXPANDED_DETENTS[0]);
  const closeTimer = useRef(0);
  const gripRef = useRef<{
    pid: number; startY: number; startH: number; raw: number; active: boolean; timer: number;
    move: (ev: PointerEvent) => void; up: (ev: PointerEvent) => void;
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => { cardHRef.current = cardH; }, [cardH]);
  useEffect(() => () => {
    window.clearTimeout(closeTimer.current);
    const d = gripRef.current;
    if (d) {
      window.clearTimeout(d.timer);
      window.removeEventListener('pointermove', d.move);
      window.removeEventListener('pointerup', d.up);
      window.removeEventListener('pointercancel', d.up);
    }
  }, []);

  const collapseCard = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    if (cardHRef.current !== EXPANDED_DETENTS[0]) {
      setClosing(true);
      setCardH(CARD_COLLAPSED);
      closeTimer.current = window.setTimeout(() => {
        setClosing(false);
        setExpanded(false);
        setCardH(EXPANDED_DETENTS[0]);
      }, 220);
    } else {
      setExpanded(false);
    }
  }, []);

  /** 点击输入框以外区域或切走窗口：退出输入态并自动缩回单行条 */
  useEffect(() => {
    const leave = () => {
      window.clearTimeout(closeTimer.current);
      const d = gripRef.current;
      if (d) {
        window.clearTimeout(d.timer);
        window.removeEventListener('pointermove', d.move);
        window.removeEventListener('pointerup', d.up);
        window.removeEventListener('pointercancel', d.up);
        gripRef.current = null;
      }
      setGripLit(false);
      setResizing(false);
      setClosing(false);
      setFocused(false);
      setExpanded(false);
      setCardH(EXPANDED_DETENTS[0]);
      lastExpandedH.current = EXPANDED_DETENTS[0];
      setPlusOpen(false);
      setEmojiOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (cardRef.current?.contains(e.target as Node)) return;
      leave();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', leave);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('blur', leave);
    };
  }, []);

  useEffect(() => {
    // 切换会话时强制收起并清空输入态，避免残留放大高度
    setFocused(false);
    setExpanded(false);
    setClosing(false);
    setCardH(EXPANDED_DETENTS[0]);
    lastExpandedH.current = EXPANDED_DETENTS[0];
    setGripLit(false);
    setResizing(false);
  }, [contact.id]);

  const toggleExpand = () => {
    if (closing) return;
    if (expanded) {
      lastExpandedH.current = cardHRef.current || EXPANDED_DETENTS[0];
      collapseCard();
    } else {
      setCardH(lastExpandedH.current);
      setExpanded(true);
    }
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  const onGripDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.button !== 0 || closing) return;
    e.preventDefault();
    const bar = e.currentTarget.querySelector('.chat-grip-bar') as HTMLElement | null;
    const rect = (bar || e.currentTarget).getBoundingClientRect();
    setGripGx(`${Math.min(100, Math.max(0, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100))}%`);
    const startH = cardHRef.current;
    const pid = e.pointerId;
    const startY = e.clientY;
    const g = {
      pid, startY, startH, raw: startH, active: false, timer: 0,
      move: (_ev: PointerEvent) => {},
      up: (_ev: PointerEvent) => {},
    };
    const activate = () => {
      if (gripRef.current !== g || g.active) return;
      g.active = true;
      setGripLit(true);
      setResizing(true);
    };
    g.move = (ev: PointerEvent) => {
      const d = gripRef.current;
      if (!d || d.pid !== ev.pointerId) return;
      if (!d.active) {
        if (Math.abs(ev.clientY - d.startY) < 3) return;
        activate();
      }
      ev.preventDefault();
      const raw = Math.min(CARD_MAX, Math.max(EXPANDED_DETENTS[0] - 36, d.startH + (d.startY - ev.clientY)));
      d.raw = raw;
      setCardH(magnetHeight(raw));
    };
    g.up = (ev: PointerEvent) => {
      const d = gripRef.current;
      if (!d || d.pid !== ev.pointerId) return;
      window.clearTimeout(d.timer);
      window.removeEventListener('pointermove', d.move);
      window.removeEventListener('pointerup', d.up);
      window.removeEventListener('pointercancel', d.up);
      gripRef.current = null;
      setGripLit(false);
      setResizing(false);
      if (!d.active) return;
      if (d.raw < EXPANDED_DETENTS[0] - 18) {
        lastExpandedH.current = EXPANDED_DETENTS[0];
        collapseCard();
        return;
      }
      const nearest = EXPANDED_DETENTS.reduce((a, b) => (Math.abs(b - d.raw) < Math.abs(a - d.raw) ? b : a), EXPANDED_DETENTS[0]);
      setCardH(nearest);
      lastExpandedH.current = nearest;
    };
    g.timer = window.setTimeout(activate, GRIP_HOLD_MS);
    gripRef.current = g;
    window.addEventListener('pointermove', g.move, { passive: false });
    window.addEventListener('pointerup', g.up);
    window.addEventListener('pointercancel', g.up);
  };

  const nudgeGrip = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const raw = e.key === 'Home' ? EXPANDED_DETENTS[0]
      : e.key === 'End' ? CARD_MAX
        : cardHRef.current + (e.key === 'ArrowUp' ? 20 : -20);
    const next = magnetHeight(raw);
    setCardH(next);
    lastExpandedH.current = next;
  };
  /** 已手动/自动关闭的失败提示（按传输 id） */
  const [dismissedFails, setDismissedFails] = useState<Record<string, boolean>>({});
  /** 断点续传固定条是否被手动隐藏（新传输出现时自动展开） */
  const [boxHidden, setBoxHidden] = useState(false);
  /** 媒体预览：图片大图 / 视频播放（含解码失败提示）/ 音频播放器 */
  const [lightImg, setLightImg] = useState<ChatMessage | null>(null);
  const [videoMsg, setVideoMsg] = useState<ChatMessage | null>(null);
  const [videoErr, setVideoErr] = useState(false);
  const videoFallbackRef = useRef('');
  useEffect(() => { setVideoErr(false); videoFallbackRef.current = ''; }, [videoMsg?.id]);
  const [audioId, setAudioId] = useState<string | null>(null);
  const audioList = messages.filter((m) => m.kind === 'file' && m.file && isAudioFile(m.file));
  /** 转发弹窗：当前转发的媒体与目标好友 */
  const [forwardMsg, setForwardMsg] = useState<ChatMessage | null>(null);
  const [forwardBusy, setForwardBusy] = useState('');
  const [forwardDone, setForwardDone] = useState('');
  const [forwardErr, setForwardErr] = useState('');
  const [mediaNotice, setMediaNotice] = useState('');
  const noticeTimer = useRef(0);
  const flashNotice = (msg: string) => {
    setMediaNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setMediaNotice(''), 2200);
  };
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const forwardTargets = contacts.filter((c) => c.id !== contact.id && c.friend !== false);

  const downloadMedia = async (m: ChatMessage) => {
    if (!m.file) return;
    const r = await (window.api as any).saveFileAs?.(m.file);
    if (r?.success) flashNotice(`已保存到 ${r.path}`);
    else if (!r?.canceled) alert(r?.error || '保存失败');
  };
  const openForward = (m: ChatMessage) => {
    if (!m.file) return;
    setLightImg(null);
    setVideoMsg(null);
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
  const openInSystemPlayer = (m: ChatMessage) => {
    if (!m.file) return;
    void (window.api as any).openPath(m.file).then((r: any) => {
      if (r && r.success === false) flashNotice(r.error || '无法调用系统默认播放器');
    });
  };
  const handleVideoError = (m: ChatMessage) => {
    setVideoErr(true);
    if (videoFallbackRef.current !== m.id) {
      videoFallbackRef.current = m.id;
      openInSystemPlayer(m);
    }
  };

  const peerTransfers = transfers.filter((t) => t.peerName === contact.name);
  const inlineFails = peerTransfers.filter((t) => t.status === 'failed' || t.status === 'rejected').slice(-6);
  // 只保留真正进行中的传输：done/rejected/failed 完成后立即从折叠提示和传输条中消失
  const pinned = peerTransfers.filter((t) => t.status === 'transferring' || (t.status === 'waiting' && t.percent > 0));

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, inlineFails.length]);

  // 发送失败提示：只停留一小段时间（8 秒），随后自动从消息流中消失
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const t of inlineFails) {
      if (!dismissedFails[t.id]) {
        timers.push(window.setTimeout(() => {
          setDismissedFails((prev) => ({ ...prev, [t.id]: true }));
        }, 8000));
      }
    }
    return () => timers.forEach((x) => window.clearTimeout(x));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inlineFails.map((t) => t.id).join(','), dismissedFails]);

  // 断点续传条：手动隐藏后不自动消失；有新的断点/进行中传输时自动重新展开
  useEffect(() => {
    if (pinned.length > 0) setBoxHidden(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinned.length]);

  // 录音计时：只在输入框工具那一行内显示秒数
  useEffect(() => {
    if (!recording) { setRecSecs(0); return; }
    recStartRef.current = Date.now();
    setRecSecs(0);
    const t = window.setInterval(() => {
      setRecSecs(Math.max(1, Math.round((Date.now() - recStartRef.current) / 1000)));
    }, 500);
    return () => window.clearInterval(t);
  }, [recording]);

  // 连接成功后清掉旧的连接错误提示
  useEffect(() => {
    if (contact.online) setConnectErr(null);
  }, [contact.online]);

  const handleConnect = async () => {
    if (connecting) return;
    setConnecting(true);
    setConnectErr(null);
    try {
      const r = await onConnect(contact.id);
      if (r.pending) setConnectErr({ text: '好友申请已发送，等待对方同意', ok: true });
      else if (!r.success) setConnectErr({ text: r.error || '连接失败，请确认对方已上线' });
    } catch (e: any) {
      setConnectErr({ text: '连接失败：' + (e?.message || '未知错误') });
    } finally {
      setConnecting(false);
    }
  };

  const copyAddr = async () => {
    // 只复制地址本体，不带端口
    const addr = `${contact.host || ''}`;
    if (!contact.host) return;
    try {
      await (window.api as any).copyText(addr);
      setAddrCopied(true);
      window.setTimeout(() => setAddrCopied(false), 1600);
    } catch { /* 忽略 */ }
  };

  const handleSend = async () => {
    if (batchRef.current || pendingSaving) return;
    // 文字先走；待发的文件和语音按添加/录制顺序依次发出
    const t = text.trim();
    if (t) {
      onSend(t);
      setText('');
    }
    const items = pending;
    if (!items.length) return;
    setPending([]);
    batchRef.current = true;
    setBatchBusy(true);
    try {
      for (const it of items) {
        // 语音走文件通道但带语音标记：双方聊天流呈现语音气泡；手动发的音频文件无标记，仍是普通文件
        if (it.kind === 'voice') await onFile(it.path, { kind: 'voice', secs: it.secs });
        else await onFile(it.path);
      }
    } finally {
      batchRef.current = false;
      setBatchBusy(false);
    }
  };

  /** 表情点击：在光标处插入 [表情名]，并关闭面板（与抖音一致，选中即收起） */
  const pickEmoji = (id: string) => {
    const def = EMOJI_LIST.find((e) => e.id === id);
    if (!def) return;
    setRecent(pushRecent(id));
    setEmojiOpen(false);
    const el = inputRef.current;
    if (!el) return;
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    setText(text.slice(0, start) + def.token + text.slice(end));
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + def.token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  /**
   * 回车行为（可在设置中切换）：
   *  · enter（默认）：Enter 发送，Shift+Enter 换行
   *  · shift-enter：Shift+Enter 发送，Enter 换行
   *  · Ctrl/Cmd+Enter 始终发送；中文输入法组词中不触发
   */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    if ((e.nativeEvent as any).isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const wantSend = mod || (sendKeyMode === 'enter' ? !e.shiftKey : e.shiftKey);
    if (wantSend) {
      e.preventDefault();
      handleSend();
    }
  };

  const addFiles = useCallback((list: { path: string; name: string }[]) => {
    if (!list.length) return;
    const items: PendingItem[] = list.map((f) => ({
      key: `f${++pendingSeq.current}`, kind: 'file', path: f.path, name: f.name,
    }));
    setPending((prev) => [...prev, ...items]);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const dropped = Array.from(e.dataTransfer.files || []);
    const next: { path: string; name: string }[] = [];
    for (const f of dropped) {
      // 新版 Electron 无 File.path，走 preload 暴露的 webUtils
      const p = (window as any).api.getPathForFile?.(f) || (f as any).path;
      // 拖入先挂到输入框待发区，按发送键确认才发出；支持多文件同时待发
      if (p) next.push({ path: p, name: f.name || p.split(/[\\/]/).pop() || '文件' });
    }
    addFiles(next);
  }, [addFiles]);

  const browse = useCallback(async () => {
    const files = await (window as any).api.selectFiles();
    addFiles(files.map((f: string) => ({ path: f, name: f.split(/[\\/]/).pop() || '文件' })));
  }, [addFiles]);

  const removePending = (key: string) => {
    setPending((prev) => prev.filter((p) => p.key !== key));
  };

  /** 点「语音」：先进入待确认态，出现「开始录制」按钮，时间起点由用户自己掌握 */
  const openRec = useCallback(() => {
    setMicFlash(true);
    window.setTimeout(() => setMicFlash(false), 450);
    setRecState('ready');
  }, []);

  const cancelRec = useCallback(() => {
    recRef.current?.cancel();
    recRef.current = null;
    setRecState('idle');
  }, []);

  /** 确认开始录制：此时才申请麦克风并开始计时（WAV 无损 PCM） */
  const startRec = useCallback(async () => {
    try {
      const rec = new WavRecorder();
      await rec.start();
      recRef.current = rec;
      setRecState('recording');
    } catch {
      setRecState('idle');
      alert('无法访问麦克风');
    }
  }, []);

  /** 结束录制：编码 WAV 存缓存，挂到输入框待发区，按发送键才发出 */
  const stopRec = useCallback(async () => {
    const rec = recRef.current;
    recRef.current = null;
    if (!rec) { setRecState('idle'); return; }
    const secs = Math.max(1, Math.round((Date.now() - recStartRef.current) / 1000));
    const wav = rec.stop();
    setRecState('idle');
    // 结束录制时立即按录制顺序占位，避免保存耗时长导致语音插到后面
    const key = `v${++pendingSeq.current}`;
    setPending((prev) => [...prev, { key, kind: 'voice', path: '', name: '语音.wav', secs, saving: true }]);
    try {
      const blob = new Blob([wav], { type: 'audio/wav' });
      const b64 = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(blob);
      });
      const r = await (window as any).api.saveVoice(contact.id, b64, '语音.wav');
      if (!r?.success || !r.path) throw new Error(r?.error || '语音保存失败');
      setPending((prev) => prev.map((p) => (
        p.key === key ? { ...p, path: r.path, name: baseName(r.path), saving: false } : p
      )));
    } catch {
      setPending((prev) => prev.filter((p) => p.key !== key));
      alert('语音保存失败');
    }
  }, [contact.id]);

  return (
    <div className="chat-view"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { e.preventDefault(); setDragging(false); }}
      onDrop={handleDrop}>
      <div className="chat-header">
        <button className="btn btn-sm btn-ghost me-2 back-btn" onClick={onBack}>‹ 好友</button>
        <div className="avatar" style={{ background: getAvatarGradient(contact.name) }}>
          {getInitials(contact.name)}
        </div>
        <div className="chat-peer ms-2">
          <div className="chat-title">{contact.name}</div>
          <div className={`chat-status ${contact.online ? 'on' : contact.connecting ? 'connecting' : 'off'}`}>
            <span className="dot" />{contact.online ? '在线' : contact.connecting ? '连接中…' : '离线'}
            {(contact.host) && (
              <span
                className={`chat-addr ${addrCopied ? 'copied' : ''}`}
                title={`连接地址 ${contact.host}（点击复制）`}
                onClick={(e) => { e.stopPropagation(); copyAddr(); }}
              >
                <span className="chat-addr-text">{contact.host}</span>
                <span className="addr-copy">{addrCopied ? '✓' : (
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <rect x="3.6" y="3.6" width="7" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.1" fill="none" />
                    <path d="M1.4 8.4V2.8A1.4 1.4 0 0 1 2.8 1.4h5.6" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round" />
                  </svg>
                )}</span>
              </span>
            )}
          </div>
        </div>
        {!contact.online && (
          <button
            className="btn btn-sm glass-btn connect-btn"
            onClick={handleConnect}
            disabled={connecting || contact.connecting}
            title="连接对方"
          >
            {connecting || contact.connecting ? '连接中…' : '连接'}
          </button>
        )}
        {/* 双方加密强度不同时：在「聊天文件」左侧给出强度选择（从小到大），并备注双方强度 */}
        {(() => {
          const peer = contact.enc ?? myStrength;
          if (peer === myStrength) return null;
          const [lo, hi] = peer < myStrength ? [peer, myStrength] : [myStrength, peer];
          return (
            <div className="enc-select-wrap" title="连接该好友时使用的加密强度（以对方设置为准）">
              <span className="enc-note">对方 {peer} 位 · 我方 {myStrength} 位（{lo}→{hi}）</span>
              <select
                className="enc-select"
                value={peer}
                onChange={(e) => {
                  const s = Number(e.target.value) as EncryptionStrength;
                  (window.api as any).setContactEnc(contact.id, s);
                }}
              >
                {ENCRYPTION_STRENGTHS.map((s) => <option key={s} value={s}>{s} 位</option>)}
              </select>
            </div>
          );
        })()}
        <button className="chat-files-btn glass-btn ms-auto" onClick={() => window.api.openDownloads()} title="打开聊天文件">
          <Icon name="folder" size={15} /><span>聊天文件</span>
        </button>
      </div>

      {!contact.online && (
        <div className={`offline-banner ${contact.connecting ? 'connecting' : ''} ${connectErr?.ok ? 'ok' : ''}`}>
          {connectErr ? connectErr.text : (contact.connecting ? '正在连接对方，请稍候…' : '对方不在线，消息会在对方上线后送达')}
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef}>
        {messages.length === 0 && inlineFails.length === 0 && <div className="chat-empty">发个消息，开始聊天吧</div>}
        {messages.map((m) => (
          <Bubble
            key={m.id}
            msg={m}
            onOpenImage={setLightImg}
            onOpenVideo={(x) => { setVideoErr(false); setVideoMsg(x); }}
            onOpenAudio={(x) => setAudioId(x.id)}
          />
        ))}
        {/* 发送失败提示：像消息一样在聊天流里，跟着内容一起滚动 */}
        {inlineFails.filter((t) => !dismissedFails[t.id]).map((t) => (
          <InlineFail key={t.id} t={t} onClose={() => setDismissedFails((prev) => ({ ...prev, [t.id]: true }))} />
        ))}
      </div>

      {pinned.length > 0 && !boxHidden && (
        <div className="transfer-box">
          <div className="transfer-box-head">
            <span className="transfer-box-title">传输</span>
            <button className="transfer-box-x" onClick={() => setBoxHidden(true)} title="隐藏（传输会继续进行）">×</button>
          </div>
          {pinned.map((t) => <TransferRow key={t.id} t={t} />)}
        </div>
      )}
      {boxHidden && pinned.length > 0 && (
        <button className="transfer-box-collapsed" onClick={() => setBoxHidden(false)} title="显示传输进度">
          <Icon name="transfer" size={13} /> {pinned.length} 个传输进行中
        </button>
      )}

      {dragging && <div className="drop-overlay">松开鼠标，把文件发给对方</div>}

      <div className="input-row">
        <div
          ref={cardRef}
          className={`chat-input-card${focused || expanded ? ' focused' : ' compact'}${expanded && !closing ? ' expanded' : ''}${resizing ? ' resizing' : ''}${gripLit ? ' grip-lit' : ''}${pending.length ? ' has-pending' : ''}`}
          style={expanded && (resizing || cardH !== EXPANDED_DETENTS[0] || closing) ? { height: cardH } : undefined}
          onClick={() => { setFocused(true); inputRef.current?.focus(); }}
        >
          {expanded && (
            <div
              className="chat-grip"
              title="上下拖动调整输入框高度；也可用方向键微调"
              role="slider"
              aria-label="输入框高度"
              aria-valuemin={EXPANDED_DETENTS[0] - 36}
              aria-valuemax={CARD_MAX}
              aria-valuenow={Math.round(cardH)}
              tabIndex={0}
              onPointerDown={onGripDown}
              onKeyDown={nudgeGrip}
            >
              <div
                className={`chat-grip-bar${gripLit ? ' lit' : ''}`}
                style={{ ['--gx' as any]: gripGx }}
              />
            </div>
          )}
          <div className="chat-input-top">
            <div className="chat-tools">
              {plusOpen && <div className="plus-backdrop" onClick={() => setPlusOpen(false)} />}
              {emojiOpen && <div className="plus-backdrop" onClick={() => setEmojiOpen(false)} />}
              <button
                className={`chat-plus ${plusOpen ? 'open' : ''}`}
                onClick={(e) => { e.stopPropagation(); setFocused(true); setPlusOpen((v) => !v); setEmojiOpen(false); }}
                title="发送文件、语音等"
                aria-label="更多功能"
              >＋</button>
              {/* 表情面板：最近使用 + 全部表情（抖音官方顺序），仅从「＋」菜单进入 */}
              {emojiOpen && (
                <div className="emoji-panel" onClick={(e) => e.stopPropagation()}>
                  <div className="emoji-panel-scroll">
                    {recent.length > 0 && (
                      <div className="emoji-sec">
                        <div className="emoji-sec-title">最近使用</div>
                        <div className="emoji-row">
                          {recent.map((id) => {
                            const def = EMOJI_LIST.find((e) => e.id === id);
                            if (!def) return null;
                            return (
                              <button key={id} className="emoji-cell" onClick={() => pickEmoji(id)} title={def.name}>
                                <img src={emojiUrl(id)} alt={def.token} draggable={false} />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="emoji-sec">
                      <div className="emoji-sec-title">全部表情</div>
                      <div className="emoji-grid">
                        {EMOJI_LIST.map((e) => (
                          <button key={e.id} className="emoji-cell" onClick={() => pickEmoji(e.id)} title={e.name}>
                            <img src={emojiUrl(e.id)} alt={e.token} draggable={false} />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {/* 录音状态：待确认态只有紫色开始按钮 + 取消，不再套红色外框；录制态显示红框胶囊 */}
              {recState !== 'idle' && (
                recording ? (
                  <span className={`rec-inline ${micFlash ? 'flash' : ''}`}>
                    <span className="rec-inline-dot" />
                    <span className="rec-inline-text">{recSecs}s</span>
                    <button className="rec-inline-stop" onClick={stopRec} title="结束录音">
                      <Icon name="stop" size={12} /> 结束录音
                    </button>
                  </span>
                ) : (
                  <span className="rec-ready">
                    <button className="rec-inline-start" onClick={startRec} title="开始录音">
                      <Icon name="mic" size={12} /> 开始录音
                    </button>
                    <button className="rec-inline-cancel" onClick={cancelRec} title="取消录音">×</button>
                  </span>
                )
              )}
              {plusOpen && (
                <div className="plus-menu">
                  <button className="plus-item" onClick={(e) => { e.stopPropagation(); setPlusOpen(false); browse(); }}>
                    <span className="plus-icon"><Icon name="paperclip" size={18} /></span><span>文件</span>
                  </button>
                  <button
                    className={`plus-item ${recState !== 'idle' ? 'recording' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPlusOpen(false);
                      if (recording) stopRec();
                      else if (recState === 'ready') cancelRec();
                      else openRec();
                    }}
                  >
                    <span className="plus-icon"><Icon name={recording ? 'stop' : 'mic'} size={18} /></span>
                    <span>{recording ? '结束录音' : recState === 'ready' ? '取消录音' : '语音'}</span>
                  </button>
                  <button className="plus-item" onClick={(e) => { e.stopPropagation(); setPlusOpen(false); setEmojiOpen(true); }}>
                    <span className="plus-icon"><Icon name="emoji" size={18} /></span><span>表情</span>
                  </button>
                </div>
              )}
            </div>
            {focused && (
              <button
                className="chat-expand"
                onClick={(e) => { e.stopPropagation(); toggleExpand(); }}
                title={expanded ? '收起输入框' : '放大输入框'}
                aria-label={expanded ? '收起输入框' : '放大输入框'}
              >
                {/* 两支独立对称箭头：放大时朝外（↗ ↙），放大后朝内（↙ ↗），描边与尺寸完全一致 */}
                <svg className="chat-expand-svg" viewBox="0 0 24 24" aria-hidden="true">
                  {expanded ? (
                    <>
                      <path d="M18.5 5.5 L13.5 10.5 M13.5 6.5 V10.5 H17.5" />
                      <path d="M5.5 18.5 L10.5 13.5 M10.5 17.5 V13.5 H6.5" />
                    </>
                  ) : (
                    <>
                      <path d="M13.5 10.5 L18.5 5.5 M14.5 5.5 H18.5 V9.5" />
                      <path d="M10.5 13.5 L5.5 18.5 M9.5 18.5 H5.5 V14.5" />
                    </>
                  )}
                </svg>
              </button>
            )}
          </div>

          {pending.length > 0 && (
            <div className="pending-strip">
              {pending.map((p) => (
                <div className="pending-chip" key={p.key}>
                  <span className="pending-icon"><Icon name={p.kind === 'voice' ? 'mic' : 'paperclip'} size={18} /></span>
                  <span className="pending-meta">
                    <span className="pending-name">{p.kind === 'voice' ? `语音 ${p.secs || 1}s` : p.name}</span>
                    <span className="pending-path" title={p.path || undefined}>
                      {p.saving ? '正在保存录音…' : p.kind === 'voice' ? '录音已就绪，点发送发出' : p.path}
                    </span>
                  </span>
                  <button className="pending-x" onClick={() => removePending(p.key)} title="取消">×</button>
                </div>
              ))}
            </div>
          )}

          {/* 输入区：textarea 文字透明，下层渲染层按行内图片显示表情（不可拖动、不可选中） */}
          <div className="chat-input-wrap">
            <div className="chat-input-render" aria-hidden="true">
              {text ? <RichText text={text} /> : <span className="chat-input-phantom">发消息…</span>}
            </div>
            <textarea
              ref={inputRef}
              className="chat-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onFocus={() => setFocused(true)}
              onKeyDown={handleKeyDown}
              onScroll={(e) => {
                const el = e.currentTarget;
                const layer = el.previousElementSibling as HTMLElement | null;
                if (layer) { layer.scrollTop = el.scrollTop; layer.scrollLeft = el.scrollLeft; }
              }}
              rows={1}
            />
          </div>

          <div className="chat-input-foot">
            <span className="chat-input-hint">
              {sendKeyMode === 'enter' ? 'Enter 发送 · Shift+Enter 换行' : 'Shift+Enter 发送 · Enter 换行'}
            </span>
            <button
              className={`btn btn-primary send-btn ${micFlash ? 'mic-flash' : ''}`}
              onClick={recording ? stopRec : handleSend}
              disabled={!recording && (batchBusy || pendingSaving || (!text.trim() && pending.length === 0))}
            >{recording ? '结束录音' : '发送'}</button>
          </div>
        </div>
      </div>

      {/* 图片内置大图预览：支持下载与转发 */}
      {lightImg && lightImg.file && (
        <div className="modal-mask media-lightbox" onClick={() => setLightImg(null)}>
          <div className="media-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img className="media-lightbox-img" src={toFileUrl(lightImg.file)} alt={baseName(lightImg.file)} draggable={false} />
            <div className="media-lightbox-bar">
              <span className="media-lightbox-name">{baseName(lightImg.file)}</span>
              <button className="btn btn-sm glass-btn" onClick={() => void downloadMedia(lightImg)}>下载</button>
              <button className="btn btn-sm glass-btn" onClick={() => openForward(lightImg)}>转发</button>
              <button className="btn btn-sm glass-btn" onClick={() => openInSystemPlayer(lightImg)}>打开原文件</button>
              <button className="btn btn-sm glass-btn" onClick={() => setLightImg(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 视频内置播放；内置引擎解码失败时自动调用系统默认播放器 */}
      {videoMsg && videoMsg.file && (
        <div className="modal-mask media-lightbox" onClick={() => setVideoMsg(null)}>
          <div className="media-video-card" onClick={(e) => e.stopPropagation()}>
            {!videoErr ? (
              <video
                className="media-video-el"
                src={toFileUrl(videoMsg.file)}
                controls
                autoPlay
                onError={() => handleVideoError(videoMsg)}
              />
            ) : (
              <div className="media-video-fail">
                <Icon name="file" size={34} />
                <div>内置引擎无法解码该视频格式（{extOf(videoMsg.file).toUpperCase()}），已尝试用系统默认播放器打开；若系统未配置关联程序，会弹出系统提示。</div>
              </div>
            )}
            <div className="media-lightbox-bar">
              <span className="media-lightbox-name">{baseName(videoMsg.file)}</span>
              <button className="btn btn-sm glass-btn" onClick={() => void downloadMedia(videoMsg)}>下载</button>
              <button className="btn btn-sm glass-btn" onClick={() => openForward(videoMsg)}>转发</button>
              <button className="btn btn-sm glass-btn" onClick={() => openInSystemPlayer(videoMsg)}>用系统播放器打开</button>
              <button className="btn btn-sm glass-btn" onClick={() => setVideoMsg(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 转发：选择好友后走现有文件通道发送 */}
      {forwardMsg && forwardMsg.file && (
        <div className="modal-mask media-lightbox" onClick={() => { if (!forwardBusy) setForwardMsg(null); }}>
          <div className="modal-card forward-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">转发给好友</div>
            <div className="forward-file" title={baseName(forwardMsg.file)}>{baseName(forwardMsg.file)}</div>
            {forwardDone ? (
              <div className="forward-ok">已转发给「{forwardDone}」</div>
            ) : (
              <div className="forward-list">
                {forwardTargets.length === 0 && <div className="forward-empty">暂无其他好友可转发</div>}
                {forwardTargets.map((c) => (
                  <button key={c.id} className="forward-item" disabled={!!forwardBusy} onClick={() => void doForward(c)}>
                    <span className="avatar forward-avatar" style={{ background: getAvatarGradient(c.name) }}>{getInitials(c.name)}</span>
                    <span className="forward-name">{c.name}</span>
                    <span className={`forward-state${c.online ? ' on' : ''}`}>
                      {forwardBusy === c.id ? '转发中…' : c.online ? '在线' : '离线'}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {forwardErr && <div className="forward-err">{forwardErr}</div>}
            <div className="modal-actions">
              <button className="btn btn-sm glass-btn" onClick={() => setForwardMsg(null)} disabled={!!forwardBusy}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {audioId && (
        <AudioPlayerModal list={audioList} curId={audioId} onPick={setAudioId} onClose={() => setAudioId(null)} />
      )}
      {mediaNotice && <div className="chat-media-toast">{mediaNotice}</div>}
    </div>
  );
};
