import React, { useState, useRef, useEffect, useCallback } from 'react';
import type { Contact, ChatMessage, FileProgress, EncryptionStrength } from '../types';
import { ENCRYPTION_STRENGTHS } from '../types';
import { getInitials, getAvatarGradient } from '../services/device';
import { isImage, isVideo, isAudioFile, extOf } from '../services/media';
import { VideoThumb } from './VideoThumb';
import { Icon } from './Icons';
import { EMOJI_LIST, emojiUrl, splitRich } from '../emoji';
import { ChatComposer } from './ChatComposer';
import { GlassSelect } from './GlassSelect';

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
  const [dragging, setDragging] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<{ text: string; ok?: boolean } | null>(null);
  const [addrCopied, setAddrCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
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
    const timers: number[] = [];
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

  return (
    <div className="chat-view"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { e.preventDefault(); setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const files: { path: string; name: string }[] = [];
        for (const f of Array.from(e.dataTransfer.files || [])) {
          const p = (window as any).api.getPathForFile?.(f) || (f as any).path;
          if (p) files.push({ path: p, name: f.name || p.split(/[\\/]/).pop() || '文件' });
        }
        window.dispatchEvent(new CustomEvent('st-composer-drop-files', { detail: { sessionKey: contact.id, files } }));
      }}>
      <div className="chat-header">
        <button type="button" className="btn btn-sm btn-ghost me-2 back-btn nav-back-btn" onClick={onBack} title="返回" aria-label="返回"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
        <div
          className={`avatar ${contact.avatar ? 'has-img' : ''}`}
          style={contact.avatar
            ? { backgroundImage: `url("${contact.avatar}"), ${getAvatarGradient(contact.name)}`, backgroundSize: 'cover', backgroundPosition: 'center' }
            : { background: getAvatarGradient(contact.name) }}
        >
          {contact.avatar ? null : getInitials(contact.name)}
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
              <GlassSelect
                className="enc-glass-select"
                ariaLabel="连接加密强度"
                title="连接该好友时使用的加密强度（以对方设置为准）"
                value={peer}
                options={ENCRYPTION_STRENGTHS.map((s) => ({ value: s, label: `${s} 位` }))}
                onChange={(v) => { const s = Number(v) as EncryptionStrength; (window.api as any).setContactEnc(contact.id, s); }}
              />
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

      <ChatComposer
        sessionKey={contact.id}
        sendKeyMode={sendKeyMode}
        onSendText={(t) => { onSend(t); }}
        onSendFile={onFile}
        saveVoiceTargetId={contact.id}
      />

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
                    <span
                      className={`avatar forward-avatar ${c.avatar ? 'has-img' : ''}`}
                      style={c.avatar
                        ? { backgroundImage: `url("${c.avatar}"), ${getAvatarGradient(c.name)}`, backgroundSize: 'cover', backgroundPosition: 'center' }
                        : { background: getAvatarGradient(c.name) }}
                    >{c.avatar ? null : getInitials(c.name)}</span>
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
