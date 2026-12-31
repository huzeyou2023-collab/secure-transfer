import React, { useState, useRef, useEffect, useCallback } from 'react';
import { WavRecorder } from '../services/wav';
import { Icon } from './Icons';
import { EMOJI_LIST, emojiUrl, splitRich, getRecent, pushRecent } from '../emoji';

const CARD_COLLAPSED = 140;
const EXPANDED_DETENTS = [230, 290, 350];
const CARD_MAX = 420;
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

interface PendingItem {
  key: string;
  kind: 'file' | 'voice';
  path: string;
  name: string;
  secs?: number;
  saving?: boolean;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

export interface ChatComposerProps {
  sendKeyMode: 'enter' | 'shift-enter';
  sessionKey?: string;
  value?: string;
  onValueChange?: (v: string) => void;
  placeholder?: string;
  onSendText: (text: string) => void | Promise<boolean | void>;
  onSendFile?: (path: string, opts?: { kind?: 'voice'; secs?: number }) => Promise<boolean>;
  saveVoiceTargetId?: string;
  allowVoice?: boolean;
  /** 在 ＋ 按钮右侧插入自定义工具（如模型选择胶囊按钮） */
  extraTools?: React.ReactNode;
  /** 发送按钮左侧附加按钮（如生成中的停止按钮） */
  footerExtra?: React.ReactNode;
  /** AI 等模式：选文件不放进待发文件队列，而是把路径插入输入框交给工具读取 */
  filesAsText?: boolean;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  sendKeyMode,
  sessionKey = '',
  value,
  onValueChange,
  placeholder = '发消息…',
  onSendText,
  onSendFile,
  saveVoiceTargetId,
  allowVoice = true,
  extraTools,
  footerExtra,
  filesAsText = false,
}) => {
  const [innerText, setInnerText] = useState('');
  const text = value !== undefined ? value : innerText;
  const setText = (next: string) => {
    setInnerText(next);
    onValueChange?.(next);
  };
  const [focused, setFocused] = useState(false);
  const [recState, setRecState] = useState<'idle' | 'ready' | 'recording'>('idle');
  const recording = recState === 'recording';
  const [micFlash, setMicFlash] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => getRecent());
  const [expanded, setExpanded] = useState(false);
  const [cardH, setCardH] = useState(EXPANDED_DETENTS[0]);
  const [resizing, setResizing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [gripLit, setGripLit] = useState(false);
  const [gripGx, setGripGx] = useState('50%');
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchRef = useRef(false);
  const pendingSeq = useRef(0);
  const pendingSaving = pending.some((p) => p.saving);
  const [recSecs, setRecSecs] = useState(0);
  const recRef = useRef<WavRecorder | null>(null);
  const recStartRef = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastExpandedH = useRef(EXPANDED_DETENTS[0]);
  const cardHRef = useRef(EXPANDED_DETENTS[0]);
  const closeTimer = useRef(0);
  const gripRef = useRef<{
    pid: number; startY: number; startH: number; raw: number; moved: boolean;
    move: (ev: PointerEvent) => void; up: (ev: PointerEvent) => void;
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const addFilesRef = useRef<(list: { path: string; name: string }[]) => void>(() => {});

  useEffect(() => { cardHRef.current = cardH; }, [cardH]);
  useEffect(() => {
    const onExt = (ev: Event) => {
      const d = (ev as CustomEvent).detail;
      if (d && (!d.sessionKey || d.sessionKey === sessionKey) && Array.isArray(d.files)) addFilesRef.current(d.files);
    };
    window.addEventListener('st-composer-drop-files', onExt);
    return () => window.removeEventListener('st-composer-drop-files', onExt);
  }, [sessionKey]);
  useEffect(() => () => {
    window.clearTimeout(closeTimer.current);
    const d = gripRef.current;
    if (d) {
      window.removeEventListener('pointermove', d.move, true);
      window.removeEventListener('pointerup', d.up, true);
      window.removeEventListener('pointercancel', d.up, true);
    }
    recRef.current?.cancel();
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

  useEffect(() => {
    const leave = () => {
      window.clearTimeout(closeTimer.current);
      const d = gripRef.current;
      if (d) {
        window.removeEventListener('pointermove', d.move, true);
        window.removeEventListener('pointerup', d.up, true);
        window.removeEventListener('pointercancel', d.up, true);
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
    setFocused(false);
    setExpanded(false);
    setClosing(false);
    setCardH(EXPANDED_DETENTS[0]);
    lastExpandedH.current = EXPANDED_DETENTS[0];
    setGripLit(false);
    setResizing(false);
  }, [sessionKey]);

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
    if (e.button !== 0 || closing || gripRef.current) return;
    e.preventDefault();
    const target = e.currentTarget;
    const bar = target.querySelector('.chat-grip-bar') as HTMLElement | null;
    const rect = (bar || target).getBoundingClientRect();
    setGripGx(`${Math.min(100, Math.max(0, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100))}%`);
    const startH = cardHRef.current;
    const pid = e.pointerId;
    const startY = e.clientY;
    try { target.setPointerCapture(pid); } catch { /* 忽略 */ }
    const g = { pid, startY, startH, raw: startH, moved: false, move: (_ev: PointerEvent) => {}, up: (_ev: PointerEvent) => {} };
    setGripLit(true);
    setResizing(true);
    g.move = (ev: PointerEvent) => {
      const d = gripRef.current;
      if (!d || d.pid !== ev.pointerId) return;
      const dy = d.startY - ev.clientY;
      if (!d.moved && Math.abs(dy) < 2) return;
      d.moved = true;
      ev.preventDefault();
      const raw = Math.min(CARD_MAX, Math.max(EXPANDED_DETENTS[0] - 36, d.startH + dy));
      d.raw = raw;
      setCardH(raw);
    };
    g.up = (ev: PointerEvent) => {
      const d = gripRef.current;
      if (!d || d.pid !== ev.pointerId) return;
      window.removeEventListener('pointermove', d.move, true);
      window.removeEventListener('pointerup', d.up, true);
      window.removeEventListener('pointercancel', d.up, true);
      try { target.releasePointerCapture(pid); } catch { /* 忽略 */ }
      gripRef.current = null;
      setGripLit(false);
      setResizing(false);
      if (!d.moved) return;
      if (d.raw < EXPANDED_DETENTS[0] - 18) {
        lastExpandedH.current = EXPANDED_DETENTS[0];
        collapseCard();
        return;
      }
      const nearest = EXPANDED_DETENTS.reduce((a, b) => (Math.abs(b - d.raw) < Math.abs(a - d.raw) ? b : a), EXPANDED_DETENTS[0]);
      setCardH(Math.min(CARD_MAX, Math.max(EXPANDED_DETENTS[0], nearest)));
      lastExpandedH.current = nearest;
    };
    gripRef.current = g;
    window.addEventListener('pointermove', g.move, { passive: false, capture: true });
    window.addEventListener('pointerup', g.up, true);
    window.addEventListener('pointercancel', g.up, true);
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

  useEffect(() => {
    if (!recording) { setRecSecs(0); return; }
    recStartRef.current = Date.now();
    setRecSecs(0);
    const t = window.setInterval(() => {
      setRecSecs(Math.max(1, Math.round((Date.now() - recStartRef.current) / 1000)));
    }, 500);
    return () => window.clearInterval(t);
  }, [recording]);

  const insertPathsAsText = (paths: string[]) => {
    if (!paths.length) return;
    const addition = paths.map((p) => `文件路径：${p}`).join('\n');
    const next = text.trim() ? `${text.replace(/\s+$/, '')}\n${addition}` : addition;
    setText(next);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleSend = async () => {
    if (batchRef.current || pendingSaving) return;
    const t = text.trim();
    if (t) {
      const r = await onSendText(t);
      if (r !== false) setText('');
    }
    if (!pending.length || !onSendFile) return;
    const items = pending;
    setPending([]);
    batchRef.current = true;
    setBatchBusy(true);
    try {
      for (const it of items) {
        if (it.kind === 'voice') await onSendFile(it.path, { kind: 'voice', secs: it.secs });
        else await onSendFile(it.path);
      }
    } finally {
      batchRef.current = false;
      setBatchBusy(false);
    }
  };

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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    if ((e.nativeEvent as any).isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const wantSend = mod || (sendKeyMode === 'enter' ? !e.shiftKey : e.shiftKey);
    if (wantSend) {
      e.preventDefault();
      void handleSend();
    }
  };

  const addFiles = useCallback((list: { path: string; name: string }[]) => {
    if (!list.length) return;
    if (filesAsText || !onSendFile) {
      insertPathsAsText(list.map((f) => f.path));
      return;
    }
    const items: PendingItem[] = list.map((f) => ({
      key: `f${++pendingSeq.current}`, kind: 'file', path: f.path, name: f.name,
    }));
    setPending((prev) => [...prev, ...items]);
  }, [filesAsText, onSendFile, text]);

  useEffect(() => { addFilesRef.current = addFiles; }, [addFiles]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const dropped = Array.from(e.dataTransfer.files || []);
    const next: { path: string; name: string }[] = [];
    for (const f of dropped) {
      const p = (window as any).api.getPathForFile?.(f) || (f as any).path;
      if (p) next.push({ path: p, name: f.name || baseName(p) });
    }
    addFiles(next);
  }, [addFiles]);

  const browse = useCallback(async () => {
    const files = await (window as any).api.selectFiles();
    addFiles((files || []).map((f: string) => ({ path: f, name: baseName(f) })));
  }, [addFiles]);

  const removePending = (key: string) => setPending((prev) => prev.filter((p) => p.key !== key));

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

  const stopRec = useCallback(async () => {
    const rec = recRef.current;
    recRef.current = null;
    if (!rec) { setRecState('idle'); return; }
    const secs = Math.max(1, Math.round((Date.now() - recStartRef.current) / 1000));
    const wav = rec.stop();
    setRecState('idle');
    const key = `v${++pendingSeq.current}`;
    setPending((prev) => [...prev, { key, kind: 'voice', path: '', name: '语音.wav', secs, saving: true }]);
    try {
      const blob = new Blob([wav], { type: 'audio/wav' });
      const b64 = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(blob);
      });
      const r = await (window as any).api.saveVoice(saveVoiceTargetId || 'me', b64, '语音.wav');
      if (!r?.success || !r.path) throw new Error(r?.error || '语音保存失败');
      setPending((prev) => prev.map((p) => (
        p.key === key ? { ...p, path: r.path, name: baseName(r.path), saving: false } : p
      )));
    } catch {
      setPending((prev) => prev.filter((p) => p.key !== key));
      alert('语音保存失败');
    }
  }, [saveVoiceTargetId]);

  return (
    <div className="input-row" onDragOver={(e) => e.preventDefault()} onDrop={handleDrop}>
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
            <div className={`chat-grip-bar${gripLit ? ' lit' : ''}`} style={{ ['--gx' as any]: gripGx }} />
          </div>
        )}
        <div className="chat-input-top">
          <div className="chat-tools">
            {plusOpen && <div className="plus-backdrop" onClick={() => setPlusOpen(false)} />}
            {emojiOpen && <div className="plus-backdrop" onClick={() => setEmojiOpen(false)} />}
            <button
              type="button"
              className={`chat-plus ${plusOpen ? 'open' : ''}`}
              onClick={(e) => { e.stopPropagation(); setFocused(true); setPlusOpen((v) => !v); setEmojiOpen(false); }}
              title="发送文件、语音等"
              aria-label="更多功能"
            >＋</button>
            {extraTools}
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
                            <button type="button" key={id} className="emoji-cell" onClick={() => pickEmoji(id)} title={def.name}>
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
                        <button type="button" key={e.id} className="emoji-cell" onClick={() => pickEmoji(e.id)} title={e.name}>
                          <img src={emojiUrl(e.id)} alt={e.token} draggable={false} />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
            {allowVoice && recState !== 'idle' && (
              recording ? (
                <span className={`rec-inline ${micFlash ? 'flash' : ''}`}>
                  <span className="rec-inline-dot" />
                  <span className="rec-inline-text">{recSecs}s</span>
                  <button type="button" className="rec-inline-stop" onClick={stopRec} title="结束录音">
                    <Icon name="stop" size={12} /> 结束录音
                  </button>
                </span>
              ) : (
                <span className="rec-ready">
                  <button type="button" className="rec-inline-start" onClick={startRec} title="开始录音">
                    <Icon name="mic" size={12} /> 开始录音
                  </button>
                  <button type="button" className="rec-inline-cancel" onClick={cancelRec} title="取消录音">×</button>
                </span>
              )
            )}
            {plusOpen && (
              <div className="plus-menu" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="plus-item" onClick={(e) => { e.stopPropagation(); setPlusOpen(false); void browse(); }}>
                  <span className="plus-icon"><Icon name="paperclip" size={18} /></span><span>文件</span>
                </button>
                {allowVoice && (
                  <button
                    type="button"
                    className={`plus-item ${recState !== 'idle' ? 'recording' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPlusOpen(false);
                      if (recording) void stopRec();
                      else if (recState === 'ready') cancelRec();
                      else openRec();
                    }}
                  >
                    <span className="plus-icon"><Icon name={recording ? 'stop' : 'mic'} size={18} /></span>
                    <span>{recording ? '结束录音' : recState === 'ready' ? '取消录音' : '语音'}</span>
                  </button>
                )}
                <button type="button" className="plus-item" onClick={(e) => { e.stopPropagation(); setPlusOpen(false); setEmojiOpen(true); }}>
                  <span className="plus-icon"><Icon name="emoji" size={18} /></span><span>表情</span>
                </button>
              </div>
            )}
          </div>
          {(focused || expanded) && <button
              type="button"
              className="chat-expand"
              onClick={(e) => { e.stopPropagation(); toggleExpand(); }}
              title={expanded ? '收起输入框' : '放大输入框'}
              aria-label={expanded ? '收起输入框' : '放大输入框'}
            >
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
            </button>}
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
                <button type="button" className="pending-x" onClick={() => removePending(p.key)} title="取消">×</button>
              </div>
            ))}
          </div>
        )}

        <div className="chat-input-wrap">
          <div className="chat-input-render" aria-hidden="true">
            {text ? <RichText text={text} /> : <span className="chat-input-phantom">{placeholder}</span>}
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
          {footerExtra}
          <button
            type="button"
            className={`btn btn-primary send-btn ${micFlash ? 'mic-flash' : ''}`}
            onClick={recording ? stopRec : () => void handleSend()}
            disabled={!recording && (batchBusy || pendingSaving || (!text.trim() && pending.length === 0))}
          >{recording ? '结束录音' : '发送'}</button>
        </div>
      </div>
    </div>
  );
};
