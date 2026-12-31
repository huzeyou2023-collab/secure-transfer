import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { initHintLevel } from './hint-level';
import { useContacts, useChat, useTransfers, useFriendRequests } from './hooks';
import { ChatView } from './components/ChatView';
import { SettingsView } from './components/SettingsView';
import { AvatarCropModal } from './components/AvatarCropModal';
import { pickAvatarImage } from './services/avatar';
import { AddFriendModal } from './components/AddFriendModal';
import { FriendRequestModal } from './components/FriendRequestModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CountdownDialog } from './components/CountdownDialog';
import { UpdateDialog, type UpdateInfoLike } from './components/UpdateDialog';
import { IntroOverlay } from './components/IntroOverlay';
import { AiChatPane, PinSeparator, ContactActionPopover, PinSeparatorSettings } from './components/AiAssistant';
import { AI_FRIEND_ID, DEFAULT_META, buildListSections, aiConfigured, type ContactMetaState, type ContactMetaItem } from './contact-list-utils';
import { applyAppearance, drawDisplayIcon, normalizeAppearance } from './appearance';
import { setAmbientInfo } from './shadowfx';
import { installRipple } from './ripple';
import { getInitials, getAvatarGradient } from './services/device';
import { Icon } from './components/Icons';
import type { Contact, NetworkInfo, SendKeyMode, EncryptionStrength, FileProgress } from './types';
import { DEFAULT_ENCRYPTION_STRENGTH } from './types';

const ContactRow: React.FC<{
  c: Contact;
  active: boolean;
  onSelect: () => void;
  onRemove?: () => void;
  pinned?: boolean;
  remark?: string;
  isAi?: boolean;
  aiReady?: boolean;
  onOpenMenu?: (e: React.MouseEvent) => void;
  menuOpen?: boolean;
}> = ({ c, active, onSelect, onRemove, pinned, remark, isAi, aiReady, onOpenMenu, menuOpen = false }) => {
  const moreRef = useRef<HTMLButtonElement>(null);
  const [keepNear, setKeepNear] = useState(false);
  const ptrRef = useRef({ x: -999, y: -999 });
  const prevOpenRef = useRef(menuOpen);
  const nearBtn = (margin = 12) => {
    const r = moreRef.current?.getBoundingClientRect();
    if (!r) return false;
    const { x, y } = ptrRef.current;
    return x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin;
  };
  useEffect(() => {
    const track = (e: PointerEvent) => { ptrRef.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('pointermove', track, true);
    return () => window.removeEventListener('pointermove', track, true);
  }, []);
  useEffect(() => {
    if (menuOpen) { setKeepNear(true); prevOpenRef.current = true; return; }
    if (prevOpenRef.current) { setKeepNear(nearBtn(14)); prevOpenRef.current = false; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen]);
  useEffect(() => {
    if (!keepNear || menuOpen) return;
    const onMove = (e: PointerEvent) => {
      ptrRef.current = { x: e.clientX, y: e.clientY };
      if (!nearBtn(10)) setKeepNear(false);
    };
    window.addEventListener('pointermove', onMove, true);
    return () => window.removeEventListener('pointermove', onMove, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepNear, menuOpen]);
  const canManage = !!onOpenMenu && c.friend !== false;
  const lan = c.lan && !isAi;
  const stateText = isAi ? (aiReady ? '在线' : '未接入 API') : (c.online ? '在线' : c.connecting ? '连接中…' : '离线');
  const stateCls = isAi ? (aiReady ? 'on' : 'off') : (c.online ? 'on' : c.connecting ? 'connecting' : 'off');
  return (
    <div
      className={`contact-row ${active ? 'active' : ''}`}
      onClick={onSelect}
      onContextMenu={(e) => { if (canManage && onOpenMenu) { e.preventDefault(); onOpenMenu(e); } }}
    >
      <div
        className={`avatar ${isAi ? 'ai-row-avatar' : ''} ${!isAi && c.avatar ? 'has-img' : ''}`}
        style={!isAi && c.avatar
          ? { backgroundImage: `url("${c.avatar}"), ${getAvatarGradient(c.name)}`, backgroundSize: 'cover', backgroundPosition: 'center' }
          : { background: isAi ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : getAvatarGradient(c.name), color: isAi ? 'var(--accent)' : undefined }}
      >
        {isAi ? <Icon name="bot" size={20} /> : (c.avatar ? null : getInitials(c.name))}
      </div>
      <div className="contact-info">
        <div className="contact-name">
          {pinned && <span className="pin-mini" title="已置顶"><Icon name="pushpin" size={11} /></span>}
          {remark || c.name}
          {isAi && <span className="lan-tag ai-tag">AI</span>}
          {lan && <span className="lan-tag">局域网</span>}
          {remark && <span className="remark-origin">({c.name})</span>}
        </div>
        <div className={`contact-state ${stateCls}`}>
          <span className="dot" />{stateText}
        </div>
      </div>
      {canManage && onOpenMenu && (
        <button
          ref={moreRef}
          className={`contact-more-btn${menuOpen || keepNear ? ' menu-open' : ''}`}
          title="置顶 / 隐藏 / 备注"
          onClick={(e) => { e.stopPropagation(); onOpenMenu(e); }}
        >
          <Icon name="more" size={14} />
        </button>
      )}
      {onRemove && (
        <button
          className="btn btn-sm btn-ghost contact-del"
          title={isAi ? '删除 AI（清除本地 API 配置）' : '删除好友'}
          onClick={(e) => { e.stopPropagation(); onRemove?.(); }}
        >×</button>
      )}
    </div>
  );
};

/** 苹果式双实心黑三角（最大化 / 还原）：主对角线排列（左上↖ + 右下↘），黑色不随主题变化 */
const MaxGlyph: React.FC<{ restored?: boolean; size?: number; className?: string }> = ({ restored, size = 9, className }) => (
  <svg className={className} width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
    {restored ? (
      <>
        <path d="M5.4 5.4 1.2 5.4 5.4 1.2Z" fill="#1b1b1b" stroke="none" />
        <path d="M6.6 6.6 10.8 6.6 6.6 10.8Z" fill="#1b1b1b" stroke="none" />
      </>
    ) : (
      <>
        <path d="M1.2 5.4 1.2 1.2 5.4 1.2Z" transform="translate(0.4 0.6)" fill="#1b1b1b" stroke="none" />
        <path d="M6.6 10.8 10.8 10.8 10.8 6.6Z" transform="translate(-0.4 -0.6)" fill="#1b1b1b" stroke="none" />
      </>
    )}
  </svg>
);

/** macOS 红绿灯悬停符号（叉 / 横线 / 双三角） */
const LightGlyph: React.FC<{ kind: 'close' | 'min' | 'max'; restored?: boolean }> = ({ kind, restored }) => {
  if (kind === 'close') {
    return (
      <svg className="light-glyph" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M3.3 3.3l5.4 5.4M8.7 3.3L3.3 8.7" stroke="#1b1b1b" strokeWidth="1.35" strokeLinecap="round" fill="none" />
      </svg>
    );
  }
  if (kind === 'min') {
    return (
      <svg className="light-glyph" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2.7 6h6.6" stroke="#1b1b1b" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      </svg>
    );
  }
  return <MaxGlyph restored={restored} className="light-glyph" />;
};

const IS_AI_STANDALONE = typeof window !== 'undefined' && window.location.hash.replace(/^#/, '') === 'ai';

export default function App() {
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
  const sepPopRef = useRef<HTMLDivElement>(null);
  const sepMoreBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!sepPopOpen) return;
    const onDown = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t || typeof t.closest !== 'function') return;
      if (sepPopRef.current?.contains(t) || sepMoreBtnRef.current?.contains(t)) return;
      if (t.closest('.glass-select-menu')) return;
      setSepPopOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSepPopOpen(false); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [sepPopOpen]);
  const [aiDelOpen, setAiDelOpen] = useState(false);
  const { transfers } = useTransfers();
  const { requests, respond: respondRequest } = useFriendRequests();
  const [showSettings, setShowSettings] = useState(false);
  const [avatarZoom, setAvatarZoom] = useState(false);
  const [avatarCrop, setAvatarCrop] = useState('');
  const [showAddFriend, setShowAddFriend] = useState(false);
  const [showRequests, setShowRequests] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<Contact | null>(null);
  const isNativeMac = (window as any).api?.platform === 'darwin';
  useEffect(() => { void initHintLevel(); }, []);
  /** 选中尚未通过好友申请的局域网设备：弹「发送好友申请」提示，不进入聊天界面 */
  const [reqTarget, setReqTarget] = useState<Contact | null>(null);
  const [reqSent, setReqSent] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [runtime, setRuntime] = useState<{ version: string; isPortable: boolean }>({ version: '', isPortable: false });
  const [accent, setAccent] = useState('#007aff');
  const brandIcon = useMemo(() => drawDisplayIcon(accent, 256), [accent]);
  const [sendKey, setSendKey] = useState<SendKeyMode>('enter');
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [copied, setCopied] = useState('');
  const [hasNet, setHasNet] = useState(typeof navigator !== 'undefined' ? navigator.onLine !== false : true);
  /** 本机全局加密强度（聊天页与对方强度对比） */
  const [myStrength, setMyStrength] = useState<EncryptionStrength>(DEFAULT_ENCRYPTION_STRENGTH);
  /** 窗口控制键模式：mac 红绿灯 / win 系统三键 */
  const [winControls, setWinControls] = useState<'mac' | 'win'>('mac');
  /** 传输中心（断点续传与进行中传输）面板开关 */
  const [transferCenterOpen, setTransferCenterOpen] = useState(false);
  /** 界面模式切换后的一次性提示 / 更新弹窗 */
  const [notice, setNotice] = useState('');
  const [upd, setUpd] = useState<UpdateInfoLike | null>(null);
  const [updOpen, setUpdOpen] = useState(false);
  const [updBusy, setUpdBusy] = useState(false);
  const [updPct, setUpdPct] = useState<number | null>(null);
  const [updErr, setUpdErr] = useState('');

  const activeTransfers = transfers.filter((t) => t.status === 'transferring' || (t.status === 'waiting' && t.percent > 0));
  const finishedTransfers = transfers.filter((t) => t.status === 'done' || t.status === 'failed' || t.status === 'rejected').slice(-5);

  const tcStatusText = (t: FileProgress): string => {
    if (t.status === 'transferring') return `${t.percent}%`;
    if (t.status === 'done') return '已完成';
    if (t.status === 'waiting') return t.error || '等待续传';
    return t.error || '失败';
  };

  useEffect(() => {
    (window.api as any).getCryptoInfo?.().then((c: any) => {
      if (c && c.strength) setMyStrength(c.strength);
    }).catch(() => { /* 忽略 */ });
  }, []);

  useEffect(() => {
    const on = () => setHasNet(true);
    const off = () => setHasNet(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    const doc = document.documentElement;
    if ((window as any).api?.platform === 'win32' && winControls === 'win') doc.dataset.nativeOverlay = '1';
    else delete doc.dataset.nativeOverlay;
  }, [winControls]);

  useEffect(() => {
    const doc = document.documentElement;
    window.api.setTitlebarTheme?.((doc.dataset.theme as 'light' | 'dark') || 'light');
    window.api.onWindowState?.(setMaximized);
    (window.api as any).onWindowTop?.(setAlwaysOnTop);
    const syncState = () => {
      (window.api as any).getWindowState?.().then((st: any) => {
        if (st && typeof st.maximized === 'boolean') setMaximized(st.maximized);
        if (st && typeof st.alwaysOnTop === 'boolean') setAlwaysOnTop(st.alwaysOnTop);
      }).catch(() => {});
    };
    syncState();
    const endResizeGlobal = () => { (window.api as any).windowResizeEnd?.(); };
    window.addEventListener('focus', syncState);
    window.addEventListener('blur', endResizeGlobal);
    window.addEventListener('mouseup', endResizeGlobal);
    return () => {
      window.api.removeAllListeners('window:state');
      window.api.removeAllListeners('window:top');
      window.removeEventListener('focus', syncState);
      window.removeEventListener('blur', endResizeGlobal);
      window.removeEventListener('mouseup', endResizeGlobal);
    };
  }, []);

  // 苹果式点击水波（委托到所有悬浮玻璃交互元素）
  useEffect(() => installRipple(), []);

  // 主题色变化时同步所有运行时品牌图
  useEffect(() => {
    const on = (e: Event) => setAccent((e as CustomEvent<string>).detail || '#007aff');
    window.addEventListener('st-app-icon', on);
    return () => window.removeEventListener('st-app-icon', on);
  }, []);

  const toggleAlwaysOnTop = async () => {
    try {
      const r = await (window.api as any).windowAction('toggle-always-on-top');
      if (r && typeof r.alwaysOnTop === 'boolean') setAlwaysOnTop(r.alwaysOnTop);
    } catch { /* 忽略 */ }
  };

  useEffect(() => {
    const api = window.api as any;
    api.getRuntimeInfo().then((r: any) => {
      const appearance = normalizeAppearance(r.settings?.appearance);
      applyAppearance(appearance);
      setAccent(appearance.accent);
      setWinControls(appearance.windowControls);
      setRuntime({ version: r.version || '', isPortable: !!r.isPortable });
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
      setShowIntro(!IS_AI_STANDALONE && !r.settings?.onboardingDone);
    }).finally(() => { document.documentElement.dataset.boot = '1'; });
    const offSet = api.onSettingsChanged?.((s: any) => {
      if (!s || !s.appearance) return;
      const appearance = normalizeAppearance(s.appearance);
      applyAppearance(appearance);
      setAccent(appearance.accent);
      setWinControls(appearance.windowControls);
      setSendKey(s.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
    });
    const loadNet = () => {
      api.getNetworkInfo().then((n: NetworkInfo) => setNet(n)).catch(() => { /* 忽略 */ });
    };
    loadNet();
    const timer = setInterval(loadNet, 60_000);
    return () => { clearInterval(timer); offSet && offSet(); };
  }, []);

  // 环境光采样（桌面背景色 / 亮度 / 光照传感器）→ 物理光影
  useEffect(() => {
    const api = window.api as any;
    let alive = true;
    const load = () => {
      api.getAmbientInfo?.().then((a: any) => { if (alive && a) setAmbientInfo(a); }).catch(() => { /* 忽略 */ });
    };
    load();
    const timer = setInterval(load, 9000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  // 界面模式提示（切换后一次性）+ 更新检测结果（启动检测与定时检测由主进程推送）
  useEffect(() => {
    if (IS_AI_STANDALONE) return;
    const api = window.api as any;
    api.getModeInfo?.().then((m: any) => {
      if (!m) return;
      if (m.notice === 'simple') setNotice('已切换到简易模式。完整界面代码已删除，如需恢复请在「设置 → 运行偏好」中重新联网下载。');
      else if (m.notice === 'full') setNotice('已切换到完整模式，界面已重新加载。');
      if (m.update?.hasUpdate) { setUpd(m.update); setUpdOpen(true); }
    }).catch(() => { /* 忽略 */ });
    api.onUpdate?.((info: any) => { setUpd(info); setUpdErr(''); setUpdOpen(true); });
    api.onUpdateProgress?.((p: any) => setUpdPct(p.percent));
  }, []);

  const checkUpdate = async () => {
    setUpdErr('');
    setUpdBusy(false);
    setUpdPct(null);
    const info = await (window.api as any).checkUpdate();
    setUpd(info);
    setUpdOpen(true);
  };

  const startUpdate = async () => {
    setUpdBusy(true);
    setUpdPct(0);
    setUpdErr('');
    const r = await (window.api as any).downloadUpdate();
    if (r?.canceled) {
      setUpdBusy(false);
      setUpdPct(null);
      return;
    }
    if (r?.ok) {
      setUpdBusy(false);
      setUpdPct(null);
      setUpdOpen(false);
    } else {
      setUpdBusy(false);
      setUpdErr(r?.error || '下载失败');
    }
  };

  const cancelUpdate = async () => {
    await (window.api as any).cancelDownload?.();
    setUpdBusy(false);
    setUpdPct(null);
  };

  const copy = async (label: string, value: string) => {
    if (!value) return;
    try {
      await (window.api as any).copyText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1600);
    } catch {
      /* 忽略 */
    }
  };

  const selected = contacts.find((c) => c.id === selectedId) || null;

  useEffect(() => {
    const api = (window as any).api;
    api.contactMeta?.get?.().then((m: any) => { if (m) setContactMeta(m); }).catch(() => {});
    api.ai?.getConfig?.().then((c: any) => setAiCfg(c)).catch(() => {});
    const off1 = api.contactMeta?.onChanged?.((m: any) => { if (m) setContactMeta(m); });
    const off2 = api.ai?.onConfigChanged?.((c: any) => setAiCfg(c));
    return () => { off1 && off1(); off2 && off2(); };
  }, []);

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

  // 顶层状态：本机网络是否可用（没有网络时显示离线）
  const networkOnline = hasNet && (!net || net.localIpv4.length > 0 || net.ipv6.length > 0);

  const friends = useMemo(() => contacts.filter((c) => !c.lan), [contacts]);
  const lan = useMemo(() => contacts.filter((c) => c.lan), [contacts]);

  /** 选中联系人：未通过好友申请的局域网设备不进聊天界面，先弹「发送好友申请」提示 */
  const pickContact = (c: Contact) => {
    if (c.id !== AI_FRIEND_ID && c.friend === false) {
      setReqSent(false);
      setReqTarget(c);
      return;
    }
    if (chatOpen && selectedId === c.id) { setChatOpen(false); return; }
    if (!chatOpen && selectedId === c.id) { setChatOpen(true); return; }
    setSelectedId(c.id);
    setChatOpen(false);
  };

  const sendFile = async (filePath: string, opts?: { kind?: 'voice'; secs?: number }): Promise<boolean> => {
    if (!selectedId) return false;
    const r = await window.api.sendFile(selectedId, filePath, opts);
    return !!r?.success;
  };

  const onToggleMaximize = async () => {
    try {
      const r: any = await window.api.windowAction('maximize');
      if (r && typeof r.maximized === 'boolean') setMaximized(r.maximized);
    } catch { /* 忽略 */ }
  };

  const rzActiveRef = useRef(false);
  const rzRafRef = useRef<number | null>(null);
  const rzPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const scheduleRzMove = (x: number, y: number) => {
    rzPosRef.current = { x, y };
    if (rzRafRef.current != null) return;
    rzRafRef.current = window.requestAnimationFrame(() => {
      rzRafRef.current = null;
      if (rzActiveRef.current) Promise.resolve((window.api as any).windowResizeMove?.(rzPosRef.current)).catch(() => {});
    });
  };
  const endRz = useCallback(() => {
    if (!rzActiveRef.current) return;
    rzActiveRef.current = false;
    if (rzRafRef.current != null) { window.cancelAnimationFrame(rzRafRef.current); rzRafRef.current = null; }
    Promise.resolve((window.api as any).windowResizeEnd?.()).catch(() => {});
  }, []);
  useEffect(() => { if (maximized) endRz(); }, [maximized, endRz]);
  useEffect(() => {
    const end = () => endRz();
    window.addEventListener('blur', end);
    return () => window.removeEventListener('blur', end);
  }, [endRz]);

  const trafficLights = winControls === 'mac' && !isNativeMac ? (
    <div className="traffic">
      <button className="light close" title="关闭" aria-label="关闭" onClick={() => window.api.windowAction('close')}>
        <LightGlyph kind="close" />
      </button>
      <button className="light min" title="最小化" aria-label="最小化" onClick={() => window.api.windowAction('minimize')}>
        <LightGlyph kind="min" />
      </button>
      <button className="light max" title={maximized ? '还原' : '最大化'} aria-label={maximized ? '还原' : '最大化'} onClick={() => { void onToggleMaximize(); }}>
        <LightGlyph kind="max" restored={maximized} />
      </button>
    </div>
  ) : null;

  const resizeZones = winControls === 'mac' && !isNativeMac && !maximized ? (
    <>
      {(['nw', 'n', 'ne', 'e', 's', 'se', 'sw', 'w'] as const).map((edge) => (
        <div
          key={edge}
          className={`resize-zone ${edge}`}
          onPointerDown={(e) => {
            if (e.button !== 0 || maximized) return;
            e.preventDefault();
            const el = e.currentTarget;
            try { el.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
            rzActiveRef.current = true;
            Promise.resolve((window.api as any).windowResizeStart?.({ edge, x: e.screenX, y: e.screenY })).then((r: any) => {
              if (r && r.success === false) endRz();
            }).catch(() => {});
          }}
          onPointerMove={(e) => { if (rzActiveRef.current) scheduleRzMove(e.screenX, e.screenY); }}
          onPointerUp={endRz}
          onPointerCancel={endRz}
          onLostPointerCapture={endRz}
        />
      ))}
    </>
  ) : null;

  if (IS_AI_STANDALONE) {
    return (
      <div className={`app-root ai-standalone-shell ${maximized ? 'maximized' : ''}`}>
        {resizeZones}
        <div className={`window-bar ai-standalone-bar ${winControls === 'win' ? 'win-controls' : ''} ${isNativeMac ? 'mac-native' : ''}`}>
          {trafficLights}
          {winControls === 'win' && (
            <div className="win-tools ai-standalone-tools">
              <div className={`window-status ${networkOnline ? 'online' : ''}`} title={networkOnline ? '网络已连接' : '网络未连接'}>
                <span className="dot" />{networkOnline ? '在线' : '离线'}
              </div>
              <button className={`pin-btn glass-btn ${alwaysOnTop ? 'active' : ''}`} onClick={toggleAlwaysOnTop} title={alwaysOnTop ? '取消置顶' : '窗口置顶'} aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}><Icon name="pushpin" size={16} /></button>
            </div>
          )}
          <div className="window-title">AI 助手</div>
          {winControls === 'mac' && (
            <button className={`pin-btn glass-btn ${alwaysOnTop ? 'active' : ''}`} onClick={toggleAlwaysOnTop} title={alwaysOnTop ? '取消置顶' : '窗口置顶'} aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}><Icon name="pushpin" size={16} /></button>
          )}
        </div>
        <div className="ai-standalone-body">
          <AiChatPane variant="full" standalone onDeleteDone={() => { try { window.close(); } catch { /* 忽略 */ } }} />
        </div>
      </div>
    );
  }

  return (
    <div className={`app-root ${maximized ? 'maximized' : ''} ${showIntro ? 'intro-open' : ''}`}>
      {resizeZones}
      <div className={`window-bar ${winControls === 'win' ? 'win-controls' : ''} ${isNativeMac ? 'mac-native' : ''}`}>
        {winControls === 'mac' && !isNativeMac && trafficLights}
        {winControls === 'win' && (
          <div className="win-tools">
            <button className="settings-btn glass-btn" onClick={() => setShowSettings(true)} title="设置"><span className="settings-gear"><Icon name="gear" size={17} /></span></button>
            <button
              className={`transfer-btn glass-btn ${transferCenterOpen ? 'active' : ''}`}
              onClick={() => setTransferCenterOpen((v) => !v)}
              title="传输中心（断点续传与进行中的传输）"
              aria-label="传输中心"
            >
              <Icon name="resume" size={18} />
              {activeTransfers.length > 0 && <span className="transfer-badge">{activeTransfers.length}</span>}
            </button>
            <button
              className={`pin-btn glass-btn ${alwaysOnTop ? 'active' : ''}`}
              onClick={toggleAlwaysOnTop}
              title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
            ><Icon name="pushpin" size={16} /></button>
          </div>
        )}
        <div className="window-title">安全传输</div>
        {winControls === 'mac' && (
          <>
            <button
              className={`pin-btn glass-btn ${alwaysOnTop ? 'active' : ''}`}
              onClick={toggleAlwaysOnTop}
              title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
            ><Icon name="pushpin" size={16} /></button>
            <button
              className={`transfer-btn glass-btn ${transferCenterOpen ? 'active' : ''}`}
              onClick={() => setTransferCenterOpen((v) => !v)}
              title="传输中心（断点续传与进行中的传输）"
              aria-label="传输中心"
            >
              <Icon name="resume" size={18} />
              {activeTransfers.length > 0 && <span className="transfer-badge">{activeTransfers.length}</span>}
            </button>
            <button className="settings-btn glass-btn" onClick={() => setShowSettings(true)} title="设置"><span className="settings-gear"><Icon name="gear" size={17} /></span></button>
          </>
        )}
      </div>
      {transferCenterOpen && (
        <>
          <div className="transfer-center-backdrop" onClick={() => setTransferCenterOpen(false)} />
          <div className="transfer-center glass-panel">
            <div className="transfer-center-head">
              <span className="transfer-center-title"><Icon name="transfer" size={14} /> 传输中心</span>
              <button className="transfer-center-x" onClick={() => setTransferCenterOpen(false)} title="关闭">×</button>
            </div>
            <div className="transfer-center-list">
              {activeTransfers.length === 0 && finishedTransfers.length === 0 && (
                <div className="tc-empty">暂无传输</div>
              )}
              {activeTransfers.length > 0 && <div className="tc-section">进行中 / 断点续传</div>}
              {activeTransfers.map((t) => (
                <div className={`tc-item ${t.status}`} key={t.id}>
                  <span className="tc-icon"><Icon name={t.direction === 'in' ? 'download' : 'upload'} size={14} /></span>
                  <span className="tc-body">
                    <span className="tc-name">{t.name}</span>
                    <span className="tc-meta">{t.peerName || ''} · {tcStatusText(t)}</span>
                    {t.status === 'transferring' && (
                      <span className="tc-progress"><span className="tc-progress-bar" style={{ width: `${t.percent}%` }} /></span>
                    )}
                  </span>
                </div>
              ))}
              {finishedTransfers.length > 0 && <div className="tc-section">最近完成 / 失败</div>}
              {finishedTransfers.map((t) => (
                <div className={`tc-item ${t.status}`} key={t.id}>
                  <span className="tc-icon"><Icon name={t.direction === 'in' ? 'download' : 'upload'} size={14} /></span>
                  <span className="tc-body">
                    <span className="tc-name">{t.name}</span>
                    <span className="tc-meta">{t.peerName || ''} · {tcStatusText(t)}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      <div className="app-body">
        <div className="sidebar glass-panel">
          <div className="brand">
            <div
              className="avatar self-avatar"
              style={self.avatar ? { backgroundImage: `url(${self.avatar})`, backgroundSize: 'cover' } : { background: getAvatarGradient(self.name) }}
              title={self.avatar ? '点击查看完整头像' : '点击设置头像'}
              onClick={() => { if (self.avatar) setAvatarZoom(true); else setShowSettings(true); }}
            >{!self.avatar && getInitials(self.name)}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="brand-name-row">
                <div className="brand-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{self.name}</div>
                <div className={`window-status brand-status ${networkOnline ? 'online' : ''}`} title={networkOnline ? '网络已连接' : '网络未连接'}>
                  <span className="dot" />{networkOnline ? '在线' : '离线'}
                </div>
              </div>
              {/* 左上角固定 IPv6：整行点击复制 */}
              {(() => {
                const ips = self.ips || [];
                const fixedV6 = ips.find((ip) => ip.includes(':') && !ip.toLowerCase().startsWith('fe80')) || ips.find((ip) => ip.includes(':')) || '';
                return fixedV6 ? (
                  <div
                    className="brand-sub ips"
                    title={`固定 IPv6 地址 ${fixedV6}（点击复制）`}
                    role="button"
                    tabIndex={0}
                    onClick={() => copy('ipv6', fixedV6)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copy('ipv6', fixedV6); } }}
                  >
                    <span className="ips-text">{fixedV6}</span>
                    <span className={`chat-addr ips-copy-hit ${copied === 'ipv6' ? 'copied' : ''}`}>
                      <span className="addr-copy">{copied === 'ipv6' ? '✓' : (
                        <svg viewBox="0 0 12 12" aria-hidden="true">
                          <rect x="3.6" y="3.6" width="7" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.1" fill="none" />
                          <path d="M1.4 8.4V2.8A1.4 1.4 0 0 1 2.8 1.4h5.6" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round" />
                        </svg>
                      )}</span>
                    </span>
                  </div>
                ) : (
                  <div className="brand-sub ips muted">未获取到固定 IPv6 地址</div>
                );
              })()}
            </div>
          </div>
          {/* 通用好友搜索：放在添加好友上方，覆盖普通好友、局域网设备、隐藏项与 AI，无条数上限 */}
          <div className="side-search-wrap">
            <div className="side-search-row">
              <div className="side-search-box">
                <Icon name="search" size={14} />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索好友、IP 或备注（含隐藏）"
                />
                {search && <button className="search-clear" onClick={() => setSearch('')} title="清空">×</button>}
              </div>
              <button
                ref={sepMoreBtnRef}
                className={`side-pin-btn side-more-btn glass-btn ${sepPopOpen ? 'on' : ''}`}
                onClick={() => setSepPopOpen((v) => !v)}
                title="置顶分隔样式设置"
                aria-label="置顶分隔样式设置"
              >
                <Icon name="more" size={17} />
              </button>
            </div>
            {sepPopOpen && (
              <div ref={sepPopRef} className="sep-quick-pop glass-pop-menu">
                <div className="sep-quick-title">置顶分隔样式（对全部好友生效）</div>
                <PinSeparatorSettings variant="full" />
              </div>
            )}
          </div>
          <div className="add-row">
            <button className="btn glass-btn btn-add" onClick={() => setShowAddFriend(true)}>＋ 添加好友</button>
            <button
              className={`btn glass-btn btn-requests ${requests.length ? 'has-req' : ''}`}
              onClick={() => setShowRequests(true)}
              title="好友申请列表"
            >
              申请列表
              {requests.length > 0 && <span className="req-badge">{requests.length}</span>}
            </button>
          </div>
          <div className="contact-list">
            {listSections.searching && (listSections.pinned.length > 0 || listSections.unpinned.length > 0) && (
              <div className="search-result-hint">搜索结果（含隐藏项）</div>
            )}
            {listSections.pinned.map((c) => (
              <ContactRow
                key={c.id}
                c={c}
                active={selectedId === c.id}
                isAi={c.id === AI_FRIEND_ID}
                aiReady={aiConfigured(aiCfg)}
                pinned={!listSections.searching && !!contactMeta.items[c.id]?.pinned}
                remark={contactMeta.items[c.id]?.remark}
                onSelect={() => pickContact(c)}
                onOpenMenu={(e) => setMenuState({ x: e.clientX, y: e.clientY, id: c.id, name: c.name })}
                menuOpen={menuState?.id === c.id}
              />
            ))}
            {listSections.pinned.length > 0 && listSections.unpinned.length > 0 && (
              <PinSeparator prefs={contactMeta.prefs} variant="full" />
            )}
            {listSections.unpinned.map((c) => (
              <ContactRow
                key={c.id}
                c={c}
                active={selectedId === c.id}
                isAi={c.id === AI_FRIEND_ID}
                aiReady={aiConfigured(aiCfg)}
                remark={contactMeta.items[c.id]?.remark}
                onSelect={() => pickContact(c)}
                onOpenMenu={(e) => setMenuState({ x: e.clientX, y: e.clientY, id: c.id, name: c.name })}
                menuOpen={menuState?.id === c.id}
              />
            ))}
            {listSections.pinned.length === 0 && listSections.unpinned.length === 0 && (
              <div className="no-devices">
                {listSections.searching
                  ? <>未找到匹配的好友或设备。<br />隐藏的好友也能被搜索到，可检查名称或备注。</>
                  : hiddenCount > 0
                    ? <>部分条目已被隐藏。<br />可在上方搜索名称找回，或右键取消隐藏。</>
                    : <>同一网络下的设备会自动出现在这里；<br />也可以输入对方的 IP 直接添加。</>}
              </div>
            )}
          </div>

          {/* 本机网络地址（点击整行复制） */}
          <div className="sidebar-net">
            <button
              className={`net-row ${copied === 'ipv6' ? 'copied' : ''}`}
              onClick={() => copy('ipv6', net?.fixedIpv6 || '')}
              title={net?.fixedIpv6 ? `固定 IPv6：${net.fixedIpv6}（点击复制）` : '正在检测本机固定 IPv6…'}
            >
              <span className="net-label">固定 IPv6</span>
              <span className="net-value mono">{net?.fixedIpv6 || '检测中…'}</span>
              <span className="net-action net-copy-icon">{copied === 'ipv6' ? '✓' : (<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><rect x="3.6" y="3.6" width="7" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.1" fill="none" /><path d="M1.4 8.4V2.8A1.4 1.4 0 0 1 2.8 1.4h5.6" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round" /></svg>)}</span>
            </button>
            <button
              className={`net-row ${copied === 'pub' ? 'copied' : ''}`}
              onClick={() => copy('pub', net?.publicIpv4 || '')}
              title={net?.publicIpv4 ? `公网 IPv4：${net.publicIpv4}（点击复制）` : '无法获取公网 IPv4（可能无外网）'}
            >
              <span className="net-label">公网 IPv4</span>
              <span className="net-value mono">{net?.publicIpv4 || (net ? '未获取' : '检测中…')}</span>
              <span className="net-action net-copy-icon">{copied === 'pub' ? '✓' : (<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><rect x="3.6" y="3.6" width="7" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.1" fill="none" /><path d="M1.4 8.4V2.8A1.4 1.4 0 0 1 2.8 1.4h5.6" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round" /></svg>)}</span>
            </button>
            <button
              className={`net-row ${copied === 'lan' ? 'copied' : ''}`}
              onClick={() => copy('lan', (net?.localIpv4 || []).join(', '))}
              title={(net?.localIpv4 || []).join(' · ') || '未检测到局域网 IPv4'}
            >
              <span className="net-label">本机 IPv4</span>
              <span className="net-value mono">{net?.localIpv4?.slice(0, 2).join(' · ') || '检测中…'}</span>
              <span className="net-action net-copy-icon">{copied === 'lan' ? '✓' : (<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><rect x="3.6" y="3.6" width="7" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.1" fill="none" /><path d="M1.4 8.4V2.8A1.4 1.4 0 0 1 2.8 1.4h5.6" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round" /></svg>)}</span>
            </button>
          </div>

          <div className="sidebar-footer">
            <span className="ver-tag">{runtime.version || 'v7.1.0.11'}</span>
            <span className={`mode-tag ${runtime.isPortable ? 'portable' : ''}`}>
              {runtime.isPortable ? '便携版' : '安装版'}
            </span>
          </div>
        </div>

        <div className="main-pane glass-panel">
          {chatOpen && isAiSelected ? (
            <AiChatPane variant="full" onBackHome={() => setChatOpen(false)} onDeleteDone={() => { setSelectedId(null); setChatOpen(false); }} />
          ) : chatOpen && selected ? (
            <ChatView
              key={selected.id}
              contact={selected}
              contacts={friends}
              messages={messages}
              transfers={transfers}
              sendKeyMode={sendKey}
              myStrength={myStrength}
              onBack={() => setChatOpen(false)}
              onSend={(t) => sendText(selected.id, t)}
              onFile={sendFile}
              onConnect={(id) => (window.api as any).connectPeer(id)}
            />
          ) : selected ? (
            <div className="contact-home-view" data-home-for={selected.id}>
              <div className="contact-home-card">
                <div
                  className={`avatar ch-home-avatar ${isAiSelected ? 'ai-row-avatar' : ''}`}
                  style={!isAiSelected && selected.avatar
                    ? { backgroundImage: `url("${selected.avatar}"), ${getAvatarGradient(selected.name)}`, backgroundSize: 'cover', backgroundPosition: 'center' }
                    : { background: isAiSelected ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : getAvatarGradient(selected.name), color: isAiSelected ? 'var(--accent)' : '#fff' }}
                >
                  {isAiSelected ? <Icon name="bot" size={30} /> : (selected.avatar ? null : getInitials(selected.name))}
                </div>
                <div className="ch-home-name">{contactMeta.items[selected.id]?.remark || selected.name}</div>
                <div className="ch-home-sub">{isAiSelected ? 'AI 助手' : (selected.online ? '在线' : '离线')}{selected.host ? ` · ${selected.host}` : ''}</div>
                <div className="ch-home-actions">
                  <button type="button" className="btn btn-primary ch-home-enter" onClick={() => setChatOpen(true)}>进入聊天</button>
                  {isAiSelected && <button type="button" className="btn glass-btn ch-home-open-ai" onClick={() => { void (window.api as any).ai?.openWindow?.(); }}>独立窗口打开</button>}
                </div>
                <div className="ch-home-tip">再点击一次左侧该好友即可进入聊天</div>
              </div>
            </div>
          ) : (
            <div className="empty-pane">
              <img className="empty-brand" src={brandIcon} alt="" draggable={false} />
              <div className="empty-title">选择一个好友开始聊天</div>
            </div>
          )}
        </div>
      </div>
      <AddFriendModal
        open={showAddFriend}
        onClose={() => setShowAddFriend(false)}
        onAdded={() => {}}
      />
      <FriendRequestModal
        open={showRequests}
        requests={requests}
        onRespond={respondRequest}
        onClose={() => setShowRequests(false)}
      />
      <ConfirmDialog
        open={!!reqTarget}
        title={`「${reqTarget?.name || ''}」还不是你的好友`}
        description={reqSent
          ? '好友申请已发送，对方同意后才能进入聊天。'
          : '好友申请通过前不能进入聊天界面。需要先发送好友申请，等对方同意。'}
        confirmText={reqSent ? '知道了' : '发送好友申请'}
        cancelText={reqSent ? '关闭' : '取消'}
        onCancel={() => { setReqTarget(null); setReqSent(false); }}
        onConfirm={async () => {
          if (!reqTarget) return;
          if (reqSent) { setReqTarget(null); setReqSent(false); return; }
          const r = await (window.api as any).connectPeer(reqTarget.id).catch(() => null);
          if (r?.success) {
            if (r.pending) {
              setReqSent(true);
            } else {
              setReqTarget(null);
              setSelectedId(reqTarget.id);
              setChatOpen(true);
            }
          } else {
            alert(r?.error || '连接失败，对方可能不在线');
          }
        }}
      />
      <ContactActionPopover
        open={!!menuState && contacts.find((x: any) => x.id === menuState!.id)?.friend !== false}
        x={menuState?.x || 0}
        y={menuState?.y || 0}
        name={menuState?.name || ''}
        meta={menuState ? contactMeta.items[menuState.id] : undefined}
        variant="full"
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
        description={<>删除 AI 助手将<strong>同时删除保存在本地的 API Key 与接口配置</strong>，AI 会从好友列表移除（聊天历史仍保留）。此操作不可撤销。普通好友与软件其他功能不受影响。</>}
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
      <ConfirmDialog
        open={!!removeTarget}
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
      {showSettings && (
        <SettingsView
          self={self}
          onClose={() => {
            setShowSettings(false);
            // 设置里可能改了加密强度，关设置后同步到聊天页对比展示
            (window.api as any).getCryptoInfo?.().then((c: any) => {
              if (c && c.strength) setMyStrength(c.strength);
            }).catch(() => { /* 忽略 */ });
          }}
          onProfileSaved={refreshSelf}
          onSendKeyChange={(mode) => setSendKey(mode)}
          onCheckUpdate={() => void checkUpdate()}
        />
      )}
      {showIntro && (
        <IntroOverlay
          onDone={() => {
            setShowIntro(false);
            window.api.setSettings({ onboardingDone: true });
          }}
        />
      )}
      {/* 界面模式切换后的一次性提示：只剩「关闭」 */}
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
        onCancel={() => void cancelUpdate()}
        onClose={() => setUpdOpen(false)}
      />
      {avatarZoom && self.avatar && (
        <div className="modal-mask media-lightbox" role="dialog" aria-modal="true" aria-label="完整头像" onClick={(e) => { e.stopPropagation(); setAvatarZoom(false); }}>
          <div className="media-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img className="media-lightbox-img avatar-full" src={self.avatar} alt="完整头像" draggable={false} />
            <div className="media-lightbox-bar avatar-zoom-bar">
              <span className="media-lightbox-name">完整头像</span>
              <button
                className="btn btn-sm glass-btn avatar-change-btn"
                onClick={async () => {
                  const raw = await pickAvatarImage();
                  if (raw) setAvatarCrop(raw);
                }}
              >更换头像</button>
            </div>
          </div>
        </div>
      )}
      {avatarCrop && (
        <AvatarCropModal
          src={avatarCrop}
          onCancel={() => setAvatarCrop('')}
          onConfirm={async (av) => {
            setAvatarCrop('');
            setAvatarZoom(false);
            await (window.api as any).setSelfProfile(self.name, av);
            refreshSelf();
          }}
        />
      )}
    </div>
  );
}
