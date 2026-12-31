import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getInitials, getAvatarGradient } from '../services/device';
import { pickAvatarImage } from '../services/avatar';
import { AvatarCropModal } from './AvatarCropModal';
import {
  applyAppearance,
  buildBackgroundCss,
  resolveTheme,
  drawDisplayIcon,
  BACKGROUND_PRESETS,
  ACCENT_PRESETS,
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  type Appearance,
} from '../appearance';
import { sunTimes } from '../../shared/theme-time';
import type { NetworkInfo, SendKeyMode, EncryptionStrength } from '../types';
import { DEFAULT_ENCRYPTION_STRENGTH, ENCRYPTION_STRENGTHS } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { CountdownDialog } from './CountdownDialog';
import { ModeSelect } from './ModeSelect';
import { Icon, type IconName } from './Icons';
import { AiSettingsPanel, PinSeparatorSettings } from './AiAssistant';
import { applyHintLevel, normalizeHintLevel, type HintLevel } from '../hint-level';
import { Hint } from './Hint';
import { LiquidSeg } from './LiquidSeg';
import { GlassSwitch } from './GlassSwitch';

const SIMPLE_MODE_WARN = '注意：确认切换到简易模式时，程序会删除本机缓存的完整界面代码（释放磁盘空间且不可本地恢复）；之后若要切回完整模式，必须重新联网下载完整界面资源包。该操作只清理界面资源文件，不会删除你的好友列表、聊天记录、密钥或接收的文件。';

interface Props {
  self: { id: string; name: string; ips?: string[]; avatar?: string };
  onClose: () => void;
  onProfileSaved: () => void;
  onSendKeyChange: (mode: SendKeyMode) => void;
  /** 手动检查更新（弹窗由外层统一展示） */
  onCheckUpdate?: () => void;
}

type Tab = 'profile' | 'appearance' | 'encryption' | 'runtime' | 'ai' | 'about';

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'profile', label: '个人资料', icon: 'user' },
  { id: 'appearance', label: '外观', icon: 'palette' },
  { id: 'encryption', label: '加密', icon: 'lock' },
  { id: 'runtime', label: '运行偏好', icon: 'gear' },
  { id: 'ai', label: 'AI', icon: 'bot' },
  { id: 'about', label: '关于', icon: 'info' },
];

/** 加密强度说明 */
function strengthDetail(v: EncryptionStrength): string {
  if (v === 64) return '兼容通道：64 位密钥材料扩展为单层 AES-128-GCM（有效熵 64 位）';
  return v <= 256
    ? `单层 AES-${v}-GCM（AES-NI 指令集加速，速度最快）`
    : `${v / 256} 段 256 位密钥级联 AES-256-GCM（总密钥长度 ${v} 位）`;
}

/** 缓存大小格式化 */
function fmtSize(n?: number): string {
  if (n == null) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

type HaomiSpanPreset = 'compact' | 'standard' | 'long';
interface HaomiPrefs { lowWarnCount: number; staleDays: number; spanPreset: HaomiSpanPreset; }

function normalizeHaomiLocal(raw: any): HaomiPrefs {
  const preset = raw?.spanPreset === 'compact' || raw?.spanPreset === 'long' ? raw.spanPreset : 'standard';
  const low = Math.max(0, Math.min(512, Math.round(Number(raw?.lowWarnCount ?? 64) || 0)));
  const days = Math.max(1, Math.min(30, Math.round(Number(raw?.staleDays ?? 7) || 7)));
  return { lowWarnCount: low, staleDays: days, spanPreset: preset };
}

function normChannelLocal(v: unknown): number {
  const n = Number(v);
  const opts = [25, 50, 75, 100];
  if (!Number.isFinite(n)) return 100;
  let best = opts[0];
  for (const o of opts) if (Math.abs(n - o) <= Math.abs(n - best)) best = o;
  return best;
}

/** 外观参数滑杆（可选一行小字说明） */
const GlassSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  hint?: React.ReactNode;
  snaps?: number[];
  marks?: Array<{ value: number; label: string }>;
  recommendAt?: number;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, suffix, hint, snaps, marks, recommendAt, onChange }) => {
  const onInput = (raw: number) => {
    let v = raw;
    if (snaps?.length) {
      const near = snaps.find((s) => Math.abs(s - raw) <= Math.max(3, (max - min) * 0.04));
      if (near != null) v = near;
    }
    onChange(v);
  };
  return (
    <div className="settings-field">
      <label className="settings-label">
        {label}
        <span className="settings-value">{value}{suffix || ''}{recommendAt !== undefined && value === recommendAt ? '（推荐）' : ''}</span>
      </label>
      <input
        className={`glass-range${snaps?.some((s) => s === value) ? ' snapped' : ''}`}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onInput(Number(e.target.value))}
      />
      {snaps && (
        <div className="range-ticks" aria-hidden="true">
          {snaps.map((s) => (
            <i key={s} className={s === value ? 'on' : ''} style={{ left: `${((s - min) / (max - min)) * 100}%` }} />
          ))}
        </div>
      )}
      {marks && marks.length > 0 && (
        <div className="range-marks" aria-hidden="true">
          {marks.map((mk) => {
            const ratio = (mk.value - min) / (max - min);
            return (
              <span key={mk.value} className="range-mark" style={{ left: `calc(8px + (100% - 16px) * ${ratio.toFixed(4)})` }}>
                <i className="range-mark-line" />
                {mk.label}
              </span>
            );
          })}
        </div>
      )}
      {hint && (typeof hint === 'string' ? <div className="settings-hint-inline">{hint}</div> : hint)}
    </div>
  );
};

/** 外观页的实时预览（迷你窗口，跟随当前主题明暗；预览图置顶，说明文字不置顶） */
const AppearancePreview: React.FC<{ ap: Appearance }> = ({ ap }) => {
  const theme = resolveTheme(ap.theme, ap);
  const iconSrc = useMemo(() => drawDisplayIcon(ap.accent, 128), [ap.accent]);
  const pvR = Math.min(18, Math.max(12, ap.radius * 0.72));
  return (
    <>
      <div
        className="settings-preview"
        data-preview-theme={theme}
        data-preview-controls={ap.windowControls}
        style={{
          background: buildBackgroundCss(ap, theme),
          borderRadius: `${Math.min(30, Math.max(18, ap.radius * 0.95))}px`,
          opacity: Math.max(0.2, Math.min(1, ap.opacity)),
          ['--pv-r' as any]: `${pvR}px`,
          ['--pv-blur' as any]: `${Math.min(60, ap.blur * 0.6)}px`,
        }}
      >
        <div className="preview-bar pv-top">
          {ap.windowControls === 'mac' ? (
            <>
              <span className="pv-mac-lights"><span className="preview-light close" /><span className="preview-light min" /><span className="preview-light max" /></span>
              <span className="pv-mac-right"><span className="pv-mini-pill glass-demo" /><span className="pv-mini-pill glass-demo" /></span>
            </>
          ) : (
            <>
              <span className="pv-win-tools">
                <i className="pv-tool"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1" /></svg></i>
                <i className="pv-tool"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M4 9h15l-3-3M20 15H5l3 3" /></svg></i>
                <i className="pv-tool"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M9 4h6l-1 7 3 3H7l3-3zM12 14v7" /></svg></i>
              </span>
              <span className="pv-win-caps" aria-hidden="true">
                <i className="pv-cap"><svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 5h8" stroke="currentColor" strokeWidth="1" /></svg></i>
                <i className="pv-cap"><svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" /></svg></i>
                <i className="pv-cap pv-cap-close"><svg width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1" /></svg></i>
              </span>
            </>
          )}
          <span className="preview-title">安全传输</span>
        </div>
        <div className="preview-body pv-main">
          <div className="pv-side glass-demo">
            <div className="pv-brand">
              <img className="preview-app-icon" src={iconSrc} alt="" draggable={false} />
              <div className="pv-brand-lines">
                <div className="preview-line pv-l" style={{ width: '64%' }} />
                <div className="preview-line pv-l" style={{ width: '42%' }} />
              </div>
            </div>
            <div className="pv-search glass-demo"><span className="pv-s-dot" /><span className="preview-line pv-l" style={{ width: '62%' }} /></div>
            <div className="pv-contact active">
              <span className="pv-avatar" />
              <div className="pv-c-lines"><div className="preview-line pv-l" style={{ width: '78%' }} /><div className="preview-line pv-l" style={{ width: '48%' }} /></div>
            </div>
            <div className="pv-contact">
              <span className="pv-avatar dim" />
              <div className="pv-c-lines"><div className="preview-line pv-l" style={{ width: '64%' }} /><div className="preview-line pv-l" style={{ width: '38%' }} /></div>
            </div>
            <div className="pv-net glass-demo"><span className="preview-line pv-l" style={{ width: '56%' }} /><span className="preview-line pv-l" style={{ width: '32%' }} /></div>
          </div>
          <div className="pv-chat glass-demo">
            <div className="pv-chat-head">
              <span className="preview-line pv-l" style={{ width: '30%' }} />
              <span className="pv-mini-chip glass-demo" />
            </div>
            <div className="pv-msgs">
              <div className="pv-bubble glass-demo"><span className="preview-line pv-l" style={{ width: '78%' }} /><span className="preview-line pv-l" style={{ width: '50%' }} /></div>
              <div className="pv-bubble out"><span className="preview-line pv-l accent-line" style={{ width: '62%' }} /></div>
            </div>
            <div className="preview-pill glass-demo pv-float-pill">悬浮玻璃按钮</div>
            <div className="pv-composer glass-demo">
              <span className="pv-plus">＋</span>
              <span className="preview-line pv-l" style={{ width: '44%' }} />
              <span className="pv-send" />
            </div>
          </div>
        </div>
      </div>
      <Hint
        brief="这里会随你的外观设置实时变化。"
        detailed="预览实时显示背景、透明度、模糊、圆角、高光与投影效果；深色模式背景固定为纯黑。"
        full="预览实时显示背景色与浓度、窗口不透明度、玻璃模糊、圆角、高光与投影的组合效果，供调参时参考；深色模式背景固定为纯黑，因此深色下背景色与背景浓度不影响预览底色。"
      />
    </>
  );
};

export const SettingsView: React.FC<Props> = ({ self, onClose, onProfileSaved, onSendKeyChange, onCheckUpdate }) => {
  const [tab, setTab] = useState<Tab>('profile');
  const [nick, setNick] = useState(self.name);
  const [avatar, setAvatar] = useState(self.avatar || '');
  const [runtime, setRuntime] = useState<any>({ version: '', isPortable: false });
  const [autoStart, setAutoStart] = useState(false);
  const [minToTray, setMinToTray] = useState(false);
  const [sendKey, setSendKey] = useState<SendKeyMode>('enter');
  const [resetConfirm, setResetConfirm] = useState(false);
  const [appearanceConfirm, setAppearanceConfirm] = useState(false);
  const [encStrength, setEncStrength] = useState<EncryptionStrength>(DEFAULT_ENCRYPTION_STRENGTH);
  const [textChannel, setTextChannel] = useState(100);
  const [haomi, setHaomi] = useState<HaomiPrefs>({ lowWarnCount: 64, staleDays: 7, spanPreset: 'standard' });
  const [haomiInfo, setHaomiInfo] = useState<any>(null);
  const [haomiRotateOpen, setHaomiRotateOpen] = useState(false);
  const [haomiErr, setHaomiErr] = useState('');
  const [encConfirm, setEncConfirm] = useState<null | { kind: 'strength'; strength: EncryptionStrength }>(null);
  const [encErr, setEncErr] = useState('');
  const [encBusy, setEncBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nickSaved, setNickSaved] = useState(false);
  const [ap, setAp] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [hintLevel, setHintLevel] = useState<HintLevel>('detailed');
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [cacheInfo, setCacheInfo] = useState<{ path: string; size: number } | null>(null);
  const [cacheConfirm, setCacheConfirm] = useState(false);
  const [cacheBusy, setCacheBusy] = useState(false);
  /** 整体主题切换确认（切换会重建窗口） */
  const [controlsConfirm, setControlsConfirm] = useState(false);
  const [themeTarget, setThemeTarget] = useState<'windows' | 'macos'>('windows');
  /** 深色模式纯黑提示：不再提示标记 / 弹窗开关 / 弹窗内勾选态 */
  const [darkNoticeOff, setDarkNoticeOff] = useState(false);
  const [darkNoticeOpen, setDarkNoticeOpen] = useState(false);
  const [darkNoticeNoMore, setDarkNoticeNoMore] = useState(false);
  const [geoBusy, setGeoBusy] = useState(false);
  /** 界面模式：简易（默认）/ 完整（需联网下载资源包） */
  const [simple, setSimple] = useState(true);
  const [fullReady, setFullReady] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [modePct, setModePct] = useState<number | null>(null);
  const [modeErr, setModeErr] = useState('');
  const [modeAsk, setModeAsk] = useState<null | 'simple' | 'full'>(null);
  const [updateChannel, setUpdateChannel] = useState<'dev' | 'stable'>('stable');
  /** 头像大图预览 */
  const [avatarZoom, setAvatarZoom] = useState(false);
  /** 选图后的裁剪原图 */
  const [cropSrc, setCropSrc] = useState('');
  /** 检查并修复程序：重新下载同版本安装包覆盖安装（保留用户数据） */
  const [repairOpen, setRepairOpen] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [repairPct, setRepairPct] = useState<number | null>(null);
  const [repairErr, setRepairErr] = useState('');
  const apRef = useRef<Appearance>(DEFAULT_APPEARANCE);
  const isMacHost = (window as any).api?.platform === 'darwin';
  const brandIcon = useMemo(() => drawDisplayIcon(ap.accent, 256), [ap.accent]);
  const saveTimer = useRef<number | undefined>(undefined);
  const nickTimer = useRef<number | undefined>(undefined);

  // 头像跟随本机资料刷新（保存后 self 更新）
  useEffect(() => { setAvatar(self.avatar || ''); }, [self.avatar]);

  // 打开设置或切到「运行」页时刷新缓存占用
  useEffect(() => {
    if (tab !== 'runtime' && tab !== 'about') return;
    (window as any).api.getCacheInfo?.().then((c: any) => setCacheInfo(c)).catch(() => {});
  }, [tab]);

  const clearCache = async () => {
    if (cacheBusy) return;
    setCacheBusy(true);
    try {
      const r = await (window as any).api.clearCache();
      if (r?.success) setCacheInfo({ path: r.path, size: r.size ?? 0 });
      setCacheConfirm(false);
    } catch { /* 忽略 */ }
    setCacheBusy(false);
  };

  useEffect(() => {
    (window as any).api.getRuntimeInfo().then((r: any) => {
      setRuntime(r);
      setAutoStart(!!r.settings?.autoStart);
      setMinToTray(!!r.settings?.minimizeToTray);
      setUpdateChannel(r.settings?.updateChannel === 'dev' ? 'dev' : 'stable');
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
      setEncStrength(r.settings?.encStrength || DEFAULT_ENCRYPTION_STRENGTH);
      setTextChannel(normChannelLocal(r.settings?.textChannel ?? 100));
      setHaomi(normalizeHaomiLocal(r.settings?.haomi));
      const appearance = normalizeAppearance(r.settings?.appearance);
      apRef.current = appearance;
      setAp(appearance);
      applyAppearance(appearance);
      const hl = normalizeHintLevel(r.settings?.hintLevel);
      setHintLevel(hl);
      applyHintLevel(hl);
      setDarkNoticeOff(!!r.settings?.darkNoticeOff);
      if (!r.isPortable) {
        (window as any).api.getLoginItem().then((v: boolean) => setAutoStart(v));
      }
    });
    (window as any).api.getNetworkInfo().then((n: NetworkInfo) => setNet(n)).catch(() => { /* 忽略 */ });
    return () => {
      window.clearTimeout(saveTimer.current);
      window.clearTimeout(nickTimer.current);
    };
  }, []);

  // 界面模式：读取当前模式与完整界面资源是否就绪；下载进度由主进程推送
  useEffect(() => {
    const api = window.api as any;
    api.getModeInfo?.().then((m: any) => {
      if (!m) return;
      setSimple(m.simpleMode !== false);
      setFullReady(!!m.fullUiReady);
    }).catch(() => { /* 忽略 */ });
    api.onModeProgress?.((p: any) => setModePct(p.percent));
  }, []);

  /** 切换界面模式：成功后主进程重启应用（下载完整界面资源包时先等待下载完成） */
  const applyMode = async () => {
    const toSimple = modeAsk === 'simple';
    setModeAsk(null);
    setModeBusy(true);
    setModePct(0);
    setModeErr('');
    const r = await (window.api as any).setMode(toSimple);
    if (!r?.success) {
      setModeBusy(false);
      setModePct(null);
      setModeErr(r?.error || '切换失败');
    }
  };

  const cancelModeDownload = async () => {
    await (window.api as any).cancelModeDownload?.();
    setModeBusy(false);
    setModePct(null);
    setModeErr('已取消下载，临时文件已清理。');
  };

  const persistProfile = async (nextNick: string, nextAvatar: string) => {
    setSaving(true);
    try {
      await (window as any).api.setSelfProfile(nextNick.trim() || self.name, nextAvatar);
      onProfileSaved();
    } finally {
      setSaving(false);
    }
  };

  const nickDirty = nick.trim() !== self.name;
  const saveNick = async () => {
    if (saving || nickSaved || !nickDirty || !nick.trim()) return;
    await persistProfile(nick, avatar);
    setNickSaved(true);
    window.clearTimeout(nickTimer.current);
    nickTimer.current = window.setTimeout(() => setNickSaved(false), 1400);
  };

  const changeAvatar = async () => {
    const raw = await pickAvatarImage();
    if (!raw) return;
    setCropSrc(raw);
  };

  const confirmCrop = async (av: string) => {
    setCropSrc('');
    setSaving(true);
    setAvatar(av);
    try {
      await persistProfile(nick, av);
    } finally {
      setSaving(false);
    }
  };

  /** 检查并修复程序：重下同版本安装包覆盖安装，保留用户数据 */
  const repairApp = async () => {
    if (repairBusy) return;
    setRepairBusy(true);
    setRepairPct(0);
    setRepairErr('');
    (window as any).api.onRepairProgress?.((p: any) => setRepairPct(p?.percent ?? 0));
    const r = await (window as any).api.repairApp();
    if (r?.canceled) {
      setRepairBusy(false);
      setRepairPct(null);
      return;
    }
    if (!r?.success) {
      setRepairBusy(false);
      setRepairErr(r?.error || '修复失败');
    }
  };

  const cancelRepair = async () => {
    await (window as any).api.cancelDownload?.();
    setRepairBusy(false);
    setRepairPct(null);
  };

  const toggle = (key: 'autoStart' | 'minimizeToTray', val: boolean) => {
    const next = key === 'autoStart' ? { autoStart: val, minimizeToTray: minToTray } : { autoStart, minimizeToTray: val };
    setAutoStart(next.autoStart);
    setMinToTray(next.minimizeToTray);
    (window as any).api.setSettings(next);
  };

  useEffect(() => {
    if (tab !== 'encryption') return;
    const api = (window as any).api;
    api.getHaomiInfo?.().then((info: any) => {
      if (!info) return;
      setHaomiInfo(info);
      if (info.prefs) setHaomi(normalizeHaomiLocal(info.prefs));
      if (typeof info.textChannel === 'number') setTextChannel(normChannelLocal(info.textChannel));
    }).catch(() => {});
  }, [tab]);

  const applyTextChannel = async (v: number) => {
    const next = normChannelLocal(v);
    setTextChannel(next);
    await (window as any).api.setSettings({ textChannel: next });
  };

  const saveHaomiPrefs = async (patch: Partial<HaomiPrefs>) => {
    setHaomi((h) => normalizeHaomiLocal({ ...h, ...patch }));
    setHaomiErr('');
    try {
      const api = (window as any).api;
      if (!api.setHaomiPrefs) return;
      const r = await api.setHaomiPrefs(patch);
      if (r?.info) {
        setHaomiInfo(r.info);
        if (r.info.prefs) setHaomi(normalizeHaomiLocal(r.info.prefs));
      }
    } catch (e: any) {
      setHaomiErr(e?.message || '保存豪密参数失败');
    }
  };

  /** 回车键行为：立即持久化，并同步给聊天输入框 */  const changeSendKey = (mode: SendKeyMode) => {
    setSendKey(mode);
    (window as any).api.setSettings({ sendKey: mode });
    onSendKeyChange(mode);
  };

  /** 提交外观（立即应用 + 250ms 防抖持久化；用 ref 避免连续操作时的旧状态覆盖） */
  const commitAppearance = (next: Appearance) => {
    apRef.current = next;
    setAp(next);
    applyAppearance(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      (window as any).api.setSettings({ appearance: next });
    }, 250);
  };

  const updateAppearance = (patch: Partial<Appearance>) => {
    commitAppearance(normalizeAppearance({ ...apRef.current, ...patch }));
  };

  /** 主题模式切换：每次手动切到深色都弹「背景锁纯黑」提示（勾选不再提示后停弹） */
  const pickTheme = (t: Appearance['theme']) => {
    updateAppearance({ theme: t });
    if (t === 'dark' && !darkNoticeOff) {
      setDarkNoticeNoMore(false);
      setDarkNoticeOpen(true);
    }
  };

  const locateSun = async () => {
    setGeoBusy(true);
    try {
      const r = await (window as any).api.locateGeo(false);
      if (!r?.success) {
        if (apRef.current.lat == null || apRef.current.lon == null) updateAppearance({ useSunTimes: false });
        alert(r?.error || '无法获取日出日落信息，请检查网络后重试');
        return;
      }
      updateAppearance(r.schedule || {
        lat: r.geo.lat,
        lon: r.geo.lon,
        geoLabel: r.geo.label,
        useSunTimes: true,
      });
    } finally {
      setGeoBusy(false);
    }
  };

  const closeDarkNotice = () => {
    setDarkNoticeOpen(false);
    if (darkNoticeNoMore && !darkNoticeOff) {
      setDarkNoticeOff(true);
      (window as any).api.setSettings({ darkNoticeOff: true });
    }
  };

  const resetAppearance = () => {
    commitAppearance(normalizeAppearance(DEFAULT_APPEARANCE));
  };

  /** 恢复默认设置（只重置设置项，不删除昵称、好友和聊天记录） */
  const resetAllSettings = async () => {
    const defaults = {
      autoStart: false,
      minimizeToTray: false,
      sendKey: 'enter' as SendKeyMode,
      simpleTheme: 'light',
      simpleSchedule: { dayStart: '07:00', nightStart: '19:00', useSunTimes: false, lat: null, lon: null, geoLabel: '' },
      appearance: normalizeAppearance(DEFAULT_APPEARANCE),
    };
    await (window as any).api.setSettings(defaults);
    setAutoStart(false);
    setMinToTray(false);
    setSendKey('enter');
    onSendKeyChange('enter');
    commitAppearance(defaults.appearance);
    setResetConfirm(false);
  };

  /** 应用加密强度（连接密钥在添加好友时按好友关系设置） */
  const applyEncryption = async (strength: EncryptionStrength) => {
    setEncBusy(true);
    setEncErr('');
    try {
      const r = await (window as any).api.setEncryption(strength, null);
      if (!r?.success) {
        setEncErr(r?.error || '保存失败');
        return;
      }
      setEncStrength(r.settings?.encStrength || strength);
    } finally {
      setEncBusy(false);
      setEncConfirm(null);
    }
  };

  const requestStrength = (v: EncryptionStrength) => {
    if (v === encStrength) return;
    setEncErr('');
    setEncConfirm({ kind: 'strength', strength: v });
  };

  const title = TABS.find((t) => t.id === tab)?.label || '设置';
  const todaySun = ap.lat != null && ap.lon != null ? sunTimes(new Date(), ap.lat, ap.lon) : null;

  return (
    <div className="settings-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="settings-panel" onClick={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <div className="settings-nav-title">设置</div>
          <div className="settings-nav-list">
            {TABS.map((t) => (
              <button
                key={t.id}
                className={`settings-nav-item ${tab === t.id ? 'active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                <span className="nav-icon"><Icon name={t.icon} size={17} /></span>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
          <div className="settings-nav-foot">
            <span className="ver-tag">{runtime.version || 'v7.1.0.11'}</span>
            <span className={`mode-tag ${runtime.isPortable ? 'portable' : ''}`}>
              {runtime.isPortable ? '便携版' : '安装版'}
            </span>
          </div>
        </nav>

        <section className="settings-content">
          <header className="settings-header">
            <span className="settings-title">{title}</span>
            <button className="settings-close glass-btn" onClick={onClose} title="关闭">×</button>
          </header>

          <div className="settings-scroll">
            {tab === 'profile' && (
              <>
                <div className="settings-profile">
                  <button
                    type="button"
                    className={`avatar self-avatar-lg profile-avatar-btn${avatar ? ' has-img' : ' is-empty'}`}
                    style={avatar ? { backgroundImage: `url(${avatar})`, backgroundSize: 'cover' } : { background: getAvatarGradient(nick || self.name) }}
                    title={avatar ? '点击查看完整头像' : '点击设置头像'}
                    onClick={() => { if (avatar) setAvatarZoom(true); else void changeAvatar(); }}
                  >
                    {!avatar && <><span>{getInitials(nick || self.name)}</span><i className="avatar-plus">+</i></>}
                  </button>
                  <div className="settings-profile-fields">
                    <label className="settings-label">显示名称</label>
                    <div className="nick-input-wrap">
                      <input
                        className="form-control form-control-sm"
                        value={nick}
                        onChange={(e) => { setNick(e.target.value); setNickSaved(false); window.clearTimeout(nickTimer.current); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveNick(); } }}
                        placeholder="我的显示名称"
                      />
                      <button
                        className={`nick-save-btn glass-btn${nickDirty ? ' is-dirty' : ''}${nickSaved ? ' is-saved' : ''}`}
                        onClick={() => void saveNick()}
                        disabled={saving || nickSaved || !nickDirty}
                        title="保存昵称"
                      >
                        {nickSaved ? (
                          <svg className="nick-check" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.2 4.2L19 7" /></svg>
                        ) : saving ? '保存中' : '保存昵称'}
                      </button>
                    </div>
                    {!avatar && <Hint brief="点上方头像即可更换头像。" detailed="点击上方头像区域可上传图片并裁剪为个人头像。" full="点击上方头像区域可上传本地图片，在裁剪弹窗中框选正方形区域后保存为个人头像；头像会同步展示给好友。" />}
                  </div>
                </div>
                <div className="settings-section-title">本机身份</div>
                <div className="settings-id">我的 ID：{self.id}</div>
                <div className="settings-id">固定 IPv6：{net?.fixedIpv6 || '检测中…'}</div>
                <div className="settings-id">公网 IPv4：{net?.publicIpv4 || '未获取（可能无外网）'}</div>
                <div className="settings-id">本机 IPv4：{(net?.localIpv4 || []).join(' · ') || '检测中…'}</div>
              </>
            )}

            {tab === 'appearance' && (
              <>
                <AppearancePreview ap={ap} />

                <div className="settings-section-title">主题模式</div>
                <LiquidSeg
                  className="theme-mode-seg"
                  ariaLabel="主题模式"
                  value={ap.theme}
                  options={[
                    { value: 'light', label: '浅色' },
                    { value: 'dark', label: '深色' },
                    { value: 'system', label: '跟随系统' },
                    { value: 'time', label: '跟随时间' },
                  ]}
                  onChange={(v) => pickTheme(v as Appearance['theme'])}
                />
                <Hint
                  brief="切换浅色、深色，或按系统/时间自动换肤。"
                  detailed="浅色为亮色玻璃界面；深色背景固定纯黑，气泡与强调控件仍跟随主题色；跟随系统读取 Windows 明暗设置；跟随时间按设定的昼夜时段切换。"
                  full="浅色使用亮色玻璃背景与深色文字；深色背景固定纯黑、不随背景色变化，气泡与强调控件仍跟随主题色。跟随系统随 Windows 主题联动；跟随时间可指定昼夜时间或按当地日出日落切换。任务栏与托盘图标底色跟随主题色，纸飞机图案保持白色。"
                />
                {ap.theme === 'time' && (
                  <div className="time-schedule-box">
                    <div className="switch-row">
                      <span>跟随当地日出日落</span>
                      <GlassSwitch
                        ariaLabel="跟随当地日出日落"
                        checked={!!ap.useSunTimes}
                        onChange={(v) => {
                          if (v) void locateSun();
                          else updateAppearance({ useSunTimes: false });
                        }}
                      />
                    </div>
                    {ap.useSunTimes ? (
                      <div className="schedule-geo">
                        <div>{ap.geoLabel || '正在获取当前网络位置…'}</div>
                        <Hint
                          brief={todaySun ? `今日 ${todaySun.sunrise} 日出，${todaySun.sunset} 日落。` : '暂时没拿到日出日落时间。'}
                          detailed={todaySun ? `今日日出 ${todaySun.sunrise}，日落 ${todaySun.sunset}；日落至次日日出使用深色，其余时段浅色。` : '无法获取当地日出日落时间，请联网后点击「重新定位」，或关闭开关改用固定时间。'}
                          full={todaySun ? `今日当地日出 ${todaySun.sunrise}，日落 ${todaySun.sunset}。切换为跟随日出日落后，太阳落下至次日日出自动切深色，日出后至日落自动切浅色，按网络定位的经纬度估算。` : '当前未能通过网络位置计算当地日出日落时间。请检查联网状态后点击「重新定位」，也可关闭「跟随当地日出日落」改用下方固定的白天/夜晚时间。'}
                        />
                        <button className="settings-mini-btn" disabled={geoBusy} onClick={() => void locateSun()}>
                          {geoBusy ? '定位中…' : '重新定位'}
                        </button>
                      </div>
                    ) : (
                      <div className="schedule-times">
                        <label>白天开始<input type="time" value={ap.dayStart} onChange={(e) => updateAppearance({ dayStart: e.target.value })} /></label>
                        <label>夜晚开始<input type="time" value={ap.nightStart} onChange={(e) => updateAppearance({ nightStart: e.target.value })} /></label>
                      </div>
                    )}
                  </div>
                )}

                <div className="settings-section-title">整体主题</div>
                <LiquidSeg
                  className="controls-mode-seg"
                  ariaLabel="整体主题"
                  value={ap.themeStyle}
                  options={[
                    { value: 'windows', label: 'Windows' },
                    { value: 'macos', label: 'macOS' },
                  ]}
                  onChange={(v) => { const ts = v as 'windows' | 'macos'; if (ap.themeStyle !== ts) { setThemeTarget(ts); setControlsConfirm(true); } }}
                />
                <Hint
                  brief={isMacHost ? "两种皮肤都用系统原生红绿灯、原生拖动与缩放，只换玻璃配色。" : "Windows 用原生右上角三键与系统吸附；macOS 用自绘红绿灯与超椭圆玻璃外框。"}
                  detailed={isMacHost ? "macOS 与 Windows 皮肤均调用系统原生红绿灯与窗口边框；主题切换只改变液态玻璃配色与视觉风格，确认重启后生效。" : "Windows 皮肤使用系统原生最小化/最大化/关闭按钮与顶栏原生拖动吸附、Snap Layouts 和边缘缩放；macOS 皮肤绘制 macOS 红绿灯与超椭圆外轮廓，顶栏拖动同样可调起系统原生分屏与最大化。点击切换确认后重启应用生效。"}
                  full={isMacHost ? "两种整体主题在 macOS 上都使用系统原生窗口（左上角原生红绿灯、系统顶栏拖动、原生缩放与分屏），整体主题切换液态玻璃材质与配色表现。点击切换会确认后重启应用，已打开的独立 AI 窗口同步跟随，好友与聊天记录不受影响。" : "Windows 整体主题嵌入系统原生窗口按钮（右上角最小化/最大化/关闭）和系统原生顶栏拖动（左右半屏、顶缘最大化、双击还原、系统预设分屏面板），普通悬浮窗口圆角随滑块变化，三键随圆角与明暗设置联动。macOS 整体主题恢复 macOS 自绘红绿灯与超椭圆玻璃外框（红绿灯位于左侧，悬停显示叉/横线/双三角），支持边缘缩放，顶栏拖动仍可触发系统原生吸附与最大化；最大化时隐藏任务栏开关仅作用于 macOS 皮肤的绿色键。点击切换确认后重启应用生效，独立 AI 窗口同步跟随。"}
                />

                {ap.themeStyle === 'macos' && (
                  <>
                    <div className="settings-section-title">全屏行为</div>
                    <div className="switch-row">
                      <div>
                        <div className="switch-label">最大化时隐藏任务栏</div>
                        <Hint as="span" className="settings-hint-inline" brief="最大化时连任务栏一起覆盖。" detailed="开启后点击 macOS 绿色键会铺满整个屏幕（覆盖任务栏），再点绿色键恢复普通窗口。" full="仅作用于 macOS 风格窗口的自绘绿色最大化键：开启后点击绿色键铺满整个屏幕并覆盖任务栏，再点一次绿色键恢复原来的窗口大小与位置；关闭时按普通最大化处理。" />
                      </div>
                      <GlassSwitch
                        ariaLabel="最大化时隐藏任务栏"
                        checked={!!ap.hideTaskbarOnMax}
                        onChange={(v) => updateAppearance({ hideTaskbarOnMax: v })}
                      />
                    </div>
                  </>
                )}

                <div className="settings-section-title">背景颜色 · 马卡龙预设</div>
                <div className="bg-grid">
                  {BACKGROUND_PRESETS.map((b) => (
                    <button
                      key={b.id}
                      className={`bg-chip ${ap.background.toLowerCase() === b.hex.toLowerCase() ? 'active' : ''}`}
                      style={{ background: b.hex }}
                      title={`${b.name} ${b.hex.toUpperCase()}`}
                      onClick={() => updateAppearance({ background: b.hex })}
                    >
                      <span className="bg-chip-name">{b.name}</span>
                    </button>
                  ))}
                </div>

                <div className="settings-field color-field">
                  <label className="settings-label">自定义背景色<span className="settings-value">{ap.background.toUpperCase()}</span></label>
                  <div className="color-picker-row">
                    <input
                      type="color"
                      className="color-input"
                      value={ap.background}
                      onChange={(e) => updateAppearance({ background: e.target.value })}
                    />
                    <Hint as="span" className="settings-hint-inline" brief="点色块可自选任意颜色。" detailed="点击色块打开取色器，选择自己喜欢的任意背景颜色。" full="点击色块会弹出系统取色器，可精确选择任意 RGB/HEX 颜色作为界面背景色；也可以直接点击上方预设色块快速切换。" />
                  </div>
                </div>

                <GlassSlider label="背景浓度" value={Math.round(ap.intensity)} min={0} max={100} suffix="%" hint={<Hint className="settings-hint-inline" brief="调背景色的浓淡。" detailed="数值越高背景色越明显，越低越接近白底；深色模式背景固定纯黑，此项不生效。" full="控制背景颜色与白的混合比例：数值越高主题色越鲜明、玻璃面板透出的色彩感越强，数值越低越接近纯白底。深色模式背景锁定纯黑，因此深色下拖动此项不会改变底色。" />}  onChange={(v) => updateAppearance({ intensity: v })} />

                <div className="settings-section-title accent-title">主题色</div>
                <div className="accent-grid">
                  {ACCENT_PRESETS.map((c) => (
                    <button
                      key={c.id}
                      className={`accent-chip ${ap.accent.toLowerCase() === c.hex.toLowerCase() ? 'active' : ''}`}
                      style={{ background: c.hex }}
                      title={`${c.name} ${c.hex.toUpperCase()}`}
                      onClick={() => updateAppearance({ accent: c.hex })}
                    />
                  ))}
                </div>

                <div className="settings-field color-field">
                  <label className="settings-label">自定义主题色<span className="settings-value">{ap.accent.toUpperCase()}</span></label>
                  <div className="color-picker-row">
                    <input
                      type="color"
                      className="color-input"
                      value={ap.accent}
                      onChange={(e) => updateAppearance({ accent: e.target.value })}
                    />
                  </div>
                </div>

                <div className="settings-section-title">Liquid Glass 与圆角</div>
                <GlassSlider label="窗口圆角" value={Math.round(ap.radius)} min={8} max={48} suffix="px" marks={[{ value: 20, label: '20PX（推荐）' }]} hint={<Hint className="settings-hint-inline" brief="20px 刻度处标有推荐标记，圆角随时跟随。" detailed="20px 位置只作推荐标记不强制吸附，可停在 19 或 21 等任意值；圆角越大内容越向内收。" full="圆角单位采用 CSS px，由系统按屏幕像素密度自动换算，高分屏与低分屏比例一致。20px 刻度处标有「20PX（推荐）」作参数参考，不设置吸附，微调 19px、21px 均可精确停留。窗口圆角严格等于滑块数值，圆角调大时内部面板与顶栏随之内缩避让、不被圆角裁切；最大化时恢复直角铺满。" />} onChange={(v) => updateAppearance({ radius: v })} />
                <GlassSlider label="Liquid Glass 强度" value={Math.round(ap.blur)} min={0} max={60} suffix="px" hint={<Hint className="settings-hint-inline" brief="调玻璃背后的模糊程度。" detailed="数值越大，玻璃面板与按键背后的背景越模糊，玻璃质感越强。" full="控制玻璃面板、按键和弹层背景模糊半径（backdrop blur）：数值越大背后景物越柔化、越像磨砂玻璃；设为 0 则为无模糊的半透着色。数值过高在低端核显上可能略增合成开销。" />}  onChange={(v) => updateAppearance({ blur: v })} />
                <GlassSlider label="窗口不透明度" value={Math.round(ap.opacity * 100)} min={20} max={100} suffix="%" hint={<Hint className="settings-hint-inline" brief="调整个窗口的透明程度。" detailed="控制整个窗口的不透明度，调低能隐约看到桌面；恢复到 100% 即完全不透明。" full="作用于整个 Electron 窗口的合成不透明度：低于 100% 时后方桌面或其它软件窗口会整体透出（最低 20%）；此设置不同于背景浓度，调高背景浓度不会让窗口整体变透明。恢复 100% 即可回到完全不透明状态。" />}  onChange={(v) => updateAppearance({ opacity: v / 100 })} />
                <GlassSlider label="玻璃高光" value={Math.round(ap.specular)} min={0} max={100} suffix="%" hint={<Hint className="settings-hint-inline" brief="调玻璃表面反光的强弱。" detailed="控制玻璃面板与按键顶部的镜面高光和边缘反光，数值越高越像真实玻璃。" full="调整玻璃面板、按键内边缘 1px 高光与表面渐变反光强度：数值越高边缘越晶莹、立体高光越明显；数值为 0 时去除镜面高光，只保留半透着色与模糊。" />}  onChange={(v) => updateAppearance({ specular: v })} />
                <GlassSlider label="悬浮投影" value={Math.round(ap.shadow)} min={0} max={100} suffix="%" hint={<Hint className="settings-hint-inline" brief="调面板与弹层阴影的深浅。" detailed="数值越高，卡片、面板和弹窗外的阴影越明显，悬浮层次感越强。" full="控制设置卡片、侧栏面板与下拉弹层外阴影的不透明度：数值越高阴影越浓、层次更立体；设为 0 时几乎去除外阴影，界面更扁平干净，不影响玻璃模糊本身。" />}  onChange={(v) => updateAppearance({ shadow: v })} />

                <div className="settings-section-title">界面功能提示详细程度</div>
                <LiquidSeg
                  className="hint-level-seg"
                  ariaLabel="界面功能提示详细程度"
                  value={hintLevel}
                  options={[
                    { value: 'off', label: '关闭' },
                    { value: 'brief', label: '精简' },
                    { value: 'detailed', label: '详细' },
                    { value: 'full', label: '完整' },
                  ]}
                  onChange={(v) => {
                    const lv = v as HintLevel;
                    setHintLevel(lv);
                    applyHintLevel(lv);
                    void (window as any).api.setSettings({ hintLevel: lv });
                  }}
                />
<Hint
                  brief="四档调整说明长短；关闭后不显示功能说明。"
                  detailed="精简是一句话速览，详细讲清每项功能怎么用；所有档位文字都完整显示，不做单行截断。"
                  full="精简用一句日常话快速说清功能；详细完整说明每个选项的作用与操作方式；完整在详细之外补充实现原理、边界条件与注意事项。四档的文案本身各不相同，全部自动换行完整可读，不会折叠成一行或用省略号截断。关闭档位不显示功能说明，只保留控件名称与数值。"
                />

                <div className="settings-section-title">好友列表置顶分隔</div>
                <PinSeparatorSettings variant="full" />

                <div className="settings-appearance-footer">
                  <button className="btn btn-sm glass-btn" onClick={() => setAppearanceConfirm(true)}>恢复默认外观</button>
                </div>
              </>
            )}

            {tab === 'encryption' && (
              <>
                <div className="settings-section-title">加密强度</div>
                <LiquidSeg
                  className="strength-seg"
                  ariaLabel="加密强度"
                  value={encStrength}
                  options={ENCRYPTION_STRENGTHS.map((v) => ({ value: v, label: `${v} 位${v === DEFAULT_ENCRYPTION_STRENGTH ? ' · 推荐' : ''}` }))}
                  onChange={(v) => requestStrength(v as EncryptionStrength)}
                />
                <Hint
                  brief={<>当前 {encStrength} 位。连接时以被连接方配置为准。</>}
                  detailed={<>当前：{strengthDetail(encStrength)}。连接时以被连接方配置为准，强度不一致会自动协商，修改在下次重连时生效。</>}
                  full={<>当前：{strengthDetail(encStrength)}。128 / 192 / 256 位走 CPU AES-NI 硬件指令加速，速度最快；64 位为兼容旧设备通道；512 / 1024 位拆成 2 / 4 段 256 位密钥级联加密，密钥空间更大、计算开销略增。建立连接时<b>以被连接方的加密强度配置为准</b>，两端强度不一致会自动协商；修改强度不影响已建立的连接，下次重连时生效。</>}
                />

                <div className="settings-section-title">豪密</div>
                <Hint
                  className="settings-hint"
                  brief="独立密钥材料占比档位，点选立即生效。"
                  detailed="25% / 50% / 75% / 100% 四档对应文字加密中独立密钥材料与文件主通道共享材料的混合比例，100% 为全独立密钥材料。点选后对新发出的文字立即生效，两端选不同档位也能正常互解。"
                  full="豪密文字通道的独立程度改为四个固定档位，避免连续百分比带来的意外配置。25% 表示派生密钥中四分之一字节取自独立材料、其余取自共享材料；50%、75% 依此类推；100% 表示文字完全使用独立派生的密钥材料，与文件通道互不共用。所选比例随密文帧头发给对端，对端按帧头还原同一比例，因此两端档位不同也能互相解密。点选后立即对新消息生效，历史消息密钥不变。"
                />
                <LiquidSeg
                  ariaLabel="豪密档位"
                  value={textChannel}
                  options={[
                    { value: 25, label: '25%' },
                    { value: 50, label: '50%' },
                    { value: 75, label: '75%' },
                    { value: 100, label: '100%' },
                  ]}
                  onChange={(v) => void applyTextChannel(Number(v))}
                />

                <div className="settings-section-title">豪密册参数与提醒</div>
                <div className="settings-label"><span>新册册长档位</span><span className="settings-value">{haomi.spanPreset === 'compact' ? '紧凑（每方向 64–128 张）' : haomi.spanPreset === 'long' ? '长册（每方向 256–512 张）' : '标准（每方向 128–256 张）'}</span></div>
                <LiquidSeg
                  ariaLabel="豪密册长档位"
                  value={haomi.spanPreset}
                  options={[
                    { value: 'compact', label: '紧凑' },
                    { value: 'standard', label: '标准' },
                    { value: 'long', label: '长册' },
                  ]}
                  onChange={(v) => void saveHaomiPrefs({ spanPreset: v as HaomiSpanPreset })}
                />
                <Hint
                  className="settings-hint"
                  brief="每发一条豪密文字消耗一张表，册长只影响之后新建的册。"
                  detailed="紧凑：整册 128–256 张（每个方向 64–128 张）；标准（默认）：整册 256–512 张（每个方向 128–256 张）；长册：整册 512–1024 张（每个方向 256–512 张）。修改后对新创建的册生效，不影响正在使用的册。"
                  full="一册随机底本由随机种子派生一叠置换表，收发双方各占半册以避免同一方向重复使用同一张表。紧凑档总册长随机取 128–256 张，每方向 64–128 张，适合极轻量、频繁换册场景；标准档总册长随机取 256–512 张，每方向 128–256 张，与历史版本默认完全一致；长册档总册长随机取 512–1024 张，每方向 256–512 张，适合长时间离线、发送文字频繁的场景。册长属于本地建册参数，通过握手协商同步给对端，不影响密文格式与互解兼容性。"
                />
                <div className="haomi-num-row">
                  <div className="haomi-num-card">
                    <label>
                      <span>低余量提醒阈值（张，0 表示关闭）</span>
                      <input
                        id="haomi-low-input"
                        type="number"
                        min={0}
                        max={512}
                        step={1}
                        value={haomi.lowWarnCount}
                        onChange={(e) => setHaomi((h) => ({ ...h, lowWarnCount: Math.max(0, Math.min(512, Math.round(Number(e.target.value) || 0))) }))}
                        onBlur={() => void saveHaomiPrefs({ lowWarnCount: haomi.lowWarnCount })}
                        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      />
                    </label>
                  </div>
                  <div className="haomi-num-card">
                    <label>
                      <span>离线提醒天数（1–30 天）</span>
                      <input
                        id="haomi-days-input"
                        type="number"
                        min={1}
                        max={30}
                        step={1}
                        value={haomi.staleDays}
                        onChange={(e) => setHaomi((h) => ({ ...h, staleDays: Math.max(1, Math.min(30, Math.round(Number(e.target.value) || 1))) }))}
                        onBlur={() => void saveHaomiPrefs({ staleDays: haomi.staleDays })}
                        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      />
                    </label>
                  </div>
                </div>
                <Hint
                  className="settings-hint"
                  brief="同时满足「剩余表不足阈值」和「离线超过天数」才提醒，每天最多一次。"
                  detailed="剩余可用表数降到低余量阈值及以下，且距离最近一次用表已超过设定天数时弹窗提醒；阈值设为 0 时不弹低量提醒。状态面板中的「离线陈旧」也按该天数判定。"
                  full="豪密乱码表一表一用、不可重复使用。当剩余表数不多且长时间未与对端交换新册时，继续离线发文字可能把本方向剩余表用完。提醒阈值默认 64 张（可调 0–512 张，设为 0 表示不再弹窗）；离线天数默认 7 天（可调 1–30 天）。提醒每天最多弹一次，连上对端换册后余量会恢复。"
                />
                <div className="haomi-actions">
                  <span className="settings-hint-inline">手动换册后，新建立的连接使用新册；已连接会话在重连前继续沿用已协商的册。</span>
                  <button type="button" className="btn glass-btn haomi-rotate-btn" onClick={() => setHaomiRotateOpen(true)}>生成新豪密册</button>
                </div>
                {haomiErr && <div className="add-err">{haomiErr}</div>}

                <div className="haomi-info-box">
                  <div className="haomi-sub-title">当前豪密册实时参数</div>
                  <div className="about-rows">
                    <div className="about-row"><span>当前册号</span><span className="mono">{haomiInfo?.bookId || '首次发消息时生成'}</span></div>
                    <div className="about-row"><span>当前代 / 下一张表号</span><span className="mono">{haomiInfo && haomiInfo.bookId ? `第 ${haomiInfo.g} 代 · 第 ${haomiInfo.i} 张` : '—'}</span></div>
                    <div className="about-row"><span>本方向剩余表数</span><span className="mono">{haomiInfo ? `${haomiInfo.remaining} / ${haomiInfo.halfSpan} 张` : '—'}</span></div>
                    <div className="about-row"><span>已记录对端册数</span><span className="mono">{haomiInfo ? `${haomiInfo.seenBooks} 册` : '—'}</span></div>
                    <div className="about-row"><span>最近用表时间</span><span>{haomiInfo?.last ? new Date(haomiInfo.last).toLocaleString() : '—'}</span></div>
                    <div className="about-row"><span>离线陈旧判定</span><span>{haomiInfo ? (haomiInfo.stale ? `超过 ${haomi.staleDays} 天未换表` : `正常（${haomi.staleDays} 天内）`) : '—'}</span></div>
                  </div>
                  <div className="haomi-sub-title" style={{ marginTop: 8 }}>固定协议规格（为保证两端互解不可修改）</div>
                  <div className="settings-hint-inline">单表 128 个 Base32 符号（约 80 字节 UTF-8 明文），超长文字自动转 H2P. 标记走文件通道；密文格式 H2.册号.代.表号.填充.正文；向下兼容旧版 v1 密文。</div>
                </div>
                <ConfirmDialog
                  open={haomiRotateOpen}
                  title="生成新豪密册"
                  description="确认立即生成一册新的豪密随机表？新建立的连接与换册同步将使用新册；当前已建立连接沿用已协商的册直到重连，历史密文与聊天记录仍可正常解密。当前所选新册长档位会一并应用。"
                  confirmText="确认生成新册"
                  onCancel={() => setHaomiRotateOpen(false)}
                  onConfirm={() => {
                    setHaomiRotateOpen(false);
                    void (async () => {
                      const api = (window as any).api;
                      if (!api.rotateHaomiBook) return;
                      const r = await api.rotateHaomiBook();
                      if (r?.info) {
                        setHaomiInfo(r.info);
                        if (r.info.prefs) setHaomi(normalizeHaomiLocal(r.info.prefs));
                      }
                    })();
                  }}
                />

                <div className="settings-section-title">连接密钥</div>
                <Hint className="settings-hint" brief="连接时双方需输入相同的密钥才能连接，不输入则用默认密钥加密。" detailed="在连接时双方需输入相同的密钥才能连接，若不输入则用默认密钥加密，否则无法正常使用。" full="在连接时双方需输入相同的密钥才能连接，若不输入则用默认密钥加密，否则无法正常使用。" />
                {encErr && <div className="add-err">{encErr}</div>}

                <ConfirmDialog
                  open={!!encConfirm}
                  title="修改加密强度？"
                  description={encConfirm
                    ? `将把加密强度改为 ${encConfirm.strength} 位。已连接的会话在下次重连时生效，双方强度不同时会自动协商。`
                    : ''}
                  confirmText="确定"
                  onCancel={() => setEncConfirm(null)}
                  onConfirm={() => {
                    if (encConfirm) void applyEncryption(encConfirm.strength);
                  }}
                />
              </>
            )}

            {tab === 'runtime' && (
              <>
                <div className="settings-section-title">发送与换行</div>
                <LiquidSeg
                  ariaLabel="回车键行为"
                  value={sendKey}
                  options={[
                    { value: 'enter', label: 'Enter 发送' },
                    { value: 'shift-enter', label: 'Shift+Enter 发送' },
                  ]}
                  onChange={(v) => changeSendKey(v as typeof sendKey)}
                />
                <Hint className="settings-hint" brief={<>当前{sendKey === 'enter' ? 'Enter 发送，Shift+Enter 换行' : 'Shift+Enter 发送，Enter 换行'}；Ctrl+Enter 始终发送。</>} detailed="选 Enter 发送时回车直接发出、Shift+Enter 换行；选 Shift+Enter 发送则相反。Ctrl+Enter 始终发送，中文输入法组词按回车只上屏不误发。" full={<>决定聊天输入框的发送快捷键：当前为「{sendKey === 'enter' ? 'Enter 发送，Shift+Enter 换行' : 'Shift+Enter 发送，Enter 换行'}」。无论选哪种，Ctrl+Enter 都可随时直接发送；中文输入法处于候选词组词状态时按 Enter 只会确认选词上屏，不会误把半句话发出去。</>} />

                <div className="settings-section-title">启动与驻留</div>
                {runtime.isPortable ? (
                  <Hint className="settings-note" brief="便携版不写注册表、关闭即退出，删掉文件夹就等于卸载。" detailed="便携版无托盘与后台驻留，关闭窗口即退出，不写注册表、不开机自启；数据只保存在所在目录的 Data 与「下载」文件夹，删除文件夹即完成卸载。" full="当前运行的是便携版：没有系统托盘图标与后台驻留进程，关闭主窗口后完全退出；不会写入 Windows 注册表、不添加开机自启动项。聊天记录、设置与密钥数据保存在便携版同级 Data 目录，接收文件保存在同级「下载」目录，整个文件夹可拷贝到 U 盘或其它电脑直接使用，删除所在文件夹即等于卸载。" />
                ) : (
                  <>
                    <div className="switch-row">
                      <div>
                        <div className="switch-label">开机自启动</div>
                        <Hint as="span" className="settings-hint-inline" brief="登录系统后自动启动安全传输。" detailed="开启后随 Windows 登录自动启动；便携版不提供此开关。" />
                      </div>
                      <GlassSwitch
                        ariaLabel="开机自启动"
                        checked={!!autoStart}
                        onChange={(v) => toggle('autoStart', v)}
                      />
                    </div>
                    <div className="switch-row">
                      <div>
                        <div className="switch-label">关闭窗口时最小化到托盘（关闭则直接退出）</div>
                        <Hint as="span" className="settings-hint-inline" brief="点关闭键后驻留托盘继续收消息，不开则直接退出。" detailed="开启后点关闭只隐藏主窗口到系统托盘，传输与收消息不中断；关闭该开关点关闭即退出程序。" />
                      </div>
                      <GlassSwitch
                        ariaLabel="关闭窗口时最小化到托盘"
                        checked={!!minToTray}
                        onChange={(v) => toggle('minimizeToTray', v)}
                      />
                    </div>
                    <Hint brief="安装版数据保存在 %APPDATA%\安全传输。" detailed="安装版用户数据保存在 %APPDATA%\安全传输，重装或覆盖安装默认保留。" full="安装版用户数据保存在 %APPDATA%\安全传输（好友密钥、聊天记录、外观与 AI 配置）。覆盖安装默认保留；如需彻底清空本机数据，请先导出备份再手动删除该目录。" />
                  </>
                )}

                <div className="settings-section-title">界面模式</div>
                <ModeSelect
                  simple={simple}
                  fullReady={fullReady}
                  busy={modeBusy}
                  progress={modePct}
                  onPick={(s) => { setModeErr(''); setModeAsk(s ? 'simple' : 'full'); }}
                  onCancel={() => void cancelModeDownload()}
                />
                {modeErr && <div className="settings-err-note" style={{ color: '#d92d20', fontSize: 12, marginTop: 6 }}>{modeErr}</div>}

                <div className="settings-section-title">程序更新</div>
                <div className="settings-reset-row update-channel-row">
                  <span className="update-channel-label">更新渠道</span>
                  <LiquidSeg
                    ariaLabel="更新渠道"
                    className="update-channel-seg"
                    value={updateChannel}
                    options={[{ value: 'dev', label: '开发版' }, { value: 'stable', label: '正式版' }]}
                    onChange={(v) => {
                      const ch = v === 'stable' ? 'stable' : 'dev';
                      setUpdateChannel(ch);
                      void (window as any).api.setSettings({ updateChannel: ch });
                    }}
                  />
                </div>
                <Hint
                  brief="开发版跟随第 4 位构建号更新；正式版只在前三位版本号升级时推送。"
                  detailed={`当前为${updateChannel === 'stable' ? '正式版' : '开发版'}渠道。开发版每次第 4 位构建号更新都会推送；正式版只在 Major.Minor.Build 前三位升级时推送。`}
                  full={`当前更新渠道：${updateChannel === 'stable' ? '正式版' : '开发版'}。开发版接收第 4 位构建号（Revision）更新；正式版只接收 Major.Minor.Build 前三位版本号升级（默认渠道），不接收仅第 4 位变化的测试构建推送。`}
                />
                <div className="settings-reset-row">
                  <button className="btn glass-btn" onClick={() => onCheckUpdate?.()} disabled={modeBusy}>检查更新</button>
                  <Hint className="settings-hint-inline" brief={`当前 ${runtime.version || 'v7.1.0.11'}，点此按当前渠道检查更新。`} detailed={`当前版本 ${runtime.version || 'v7.1.0.11'}（${updateChannel === 'stable' ? '正式版渠道' : '开发版渠道'}）。点击按所选渠道检查 GitHub 发布，发现可更新版本时弹窗提示下载安装。`} full={`当前版本号 ${runtime.version || 'v7.1.0.11'}，更新渠道为${updateChannel === 'stable' ? '正式版（只在前三位版本号升级时推送）' : '开发版（跟随第 4 位构建号推送）'}。检测到可更新版本时弹出更新确认框，点「立即更新」自动下载安装包并覆盖安装（保留聊天记录与设置）。`} />
                </div>

                <div className="settings-section-title">缓存</div>
                <div className="settings-reset-row">
                  {!cacheConfirm ? (
                    <button className="btn glass-btn" onClick={() => setCacheConfirm(true)}>清理缓存</button>
                  ) : (
                    <div className="settings-reset-confirm">
                      <span>确定清理全部缓存吗？未送达消息和未完成的传输会一并清除。</span>
                      <button className="btn btn-sm btn-danger" onClick={clearCache} disabled={cacheBusy}>清理</button>
                      <button className="btn btn-sm glass-btn" onClick={() => setCacheConfirm(false)}>取消</button>
                    </div>
                  )}
                  <Hint className="settings-hint-inline" brief={<>缓存占用 {fmtSize(cacheInfo?.size)}，清理不影响聊天记录。</>} detailed={<>缓存位于 <span className="mono">{cacheInfo?.path || '检测中…'}</span>（{fmtSize(cacheInfo?.size)}），存放临时分片与日志，清理不会删聊天和已接收文件。</>} full={<>缓存目录为 <span className="mono">{cacheInfo?.path || '检测中…'}</span>，当前占用 {fmtSize(cacheInfo?.size)}，包含断点续传临时分片、语音录制临时文件、未送达消息队列、传输记录与运行日志。清理后正在传输但未完成的任务需重新发起，已完成接收的文件与历史聊天记录不受影响。</>} />
                </div>

                <div className="settings-section-title">程序维护</div>
                {!repairOpen ? (
                  <div className="settings-reset-row">
                    <button className="btn glass-btn" onClick={() => setRepairOpen(true)}>检查并修复程序</button>
                    <Hint as="span" className="settings-hint-inline" brief="重新下载当前版本覆盖安装，用来修复文件损坏。" detailed="当软件出现异常时，重新下载相同版本安装包并覆盖安装，聊天记录与设置会保留。" full="用于修复程序文件损坏或被误删的情况：从发布渠道下载与当前完全相同的版本号安装包并覆盖安装，安装过程中保留用户数据目录中的聊天记录、好友列表、密钥和外观设置。若下载损坏或网络中断可点取消。" />
                  </div>
                ) : (
                  <div className="settings-reset-row">
                    <div className="settings-reset-confirm">
                      <span>
                        {repairBusy
                          ? (repairPct ?? 0) >= 100
                            ? '下载完成，正在启动安装程序…'
                            : `正在下载安装包… ${repairPct ?? 0}%`
                          : repairErr
                            ? `修复失败：${repairErr}`
                            : '将重新下载同版本安装包并覆盖安装，保留聊天记录与全部设置。'}
                      </span>
                      {repairBusy ? (
                        <button className="btn btn-sm glass-btn" disabled={(repairPct ?? 0) >= 100} onClick={() => void cancelRepair()}>
                          {(repairPct ?? 0) >= 100 ? '安装已启动' : '取消下载'}
                        </button>
                      ) : (
                        <>
                          <button className="btn btn-sm btn-primary" onClick={() => void repairApp()}>{repairErr ? '重试' : '开始修复'}</button>
                          <button className="btn btn-sm glass-btn" onClick={() => { setRepairErr(''); setRepairOpen(false); }}>取消</button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                <div className="settings-section-title">其他</div>
                <div className="settings-reset-row">
                  {!resetConfirm ? (
                    <button className="btn glass-btn" onClick={() => setResetConfirm(true)}>恢复默认设置</button>
                  ) : (
                    <div className="settings-reset-confirm">
                      <span>确定恢复所有设置为默认状态吗？主题、外观、时间调度和简易模式设置也会一并还原。</span>
                      <button className="btn btn-sm btn-danger" onClick={resetAllSettings}>恢复</button>
                      <button className="btn btn-sm glass-btn" onClick={() => setResetConfirm(false)}>取消</button>
                    </div>
                  )}
                  <Hint as="span" className="settings-hint-inline" brief="还原主题、外观与简易模式设置，不删好友聊天。" detailed="把主题、外观参数和简易模式相关设置恢复出厂默认；好友、聊天记录与加密强度不会被重置。" full="将界面主题、背景色、圆角、玻璃参数、昼夜调度及简易模式外观选项恢复为默认值（含默认 20px 圆角）。不会删除好友列表、聊天记录、连接密钥或已接收文件；加密强度属于安全设置，需在「加密」页单独修改，不随此项重置。" />
                </div>
              </>
            )}

            {tab === 'ai' && (
              <AiSettingsPanel variant="full" />
            )}

            {tab === 'about' && (
              <>
                <div className="about-hero">
                  <img className="about-logo" src={brandIcon} alt="" draggable={false} />
                  <div>
                    <div className="about-name">安全传输</div>
                    <div className="about-desc">局域网 / 公网点对点加密通信与文件传输</div>
                  </div>
                </div>
                <div className="about-rows">
                  <div className="about-row"><span>版本</span><span className="mono">{runtime.version || 'v7.1.0.11'}</span></div>
                  <div className="about-row"><span>运行模式</span><span>{runtime.isPortable ? '便携版（免安装，零残留）' : '安装版（可开机自启 / 托盘驻留）'}</span></div>
                  <div className="about-row"><span>加密</span><span>X25519 握手 · 豪密 · {encStrength} 位 / {strengthDetail(encStrength)}</span></div>
                  <div className="about-row"><span>界面</span><span>Liquid Glass · 白底马卡龙 · 圆弧窗口</span></div>
                </div>
                <button
                  className="net-row about-github"
                  onClick={() => void (window.api as any).openExternal('https://github.com/huzeyou2023-collab/secure-transfer')}
                  title="打开 GitHub 仓库"
                >
                  <span className="net-label">GitHub</span>
                  <span className="net-value mono">github.com/huzeyou2023-collab/secure-transfer</span>
                  <span className="net-action">打开</span>
                </button>
                <button
                  className="net-row about-github"
                  onClick={() => void (window.api as any).openExternal('https://gh-proxy.com/https://github.com/huzeyou2023-collab/secure-transfer')}
                  title="GitHub 镜像仓库（第三方加速镜像，备注：非独立托管仓库）"
                >
                  <span className="net-label">GitHub 镜像</span>
                  <span className="net-value mono">gh-proxy.com/…/secure-transfer</span>
                  <span className="net-action">打开</span>
                </button>
                <button
                  className="net-row about-github"
                  onClick={() => void (window.api as any).openExternal('https://gh-proxy.com/https://github.com/huzeyou2023-collab/secure-transfer/releases')}
                  title="GitHub Releases 下载加速镜像（备注：与 GitHub 原版安装包同源）"
                >
                  <span className="net-label">下载镜像</span>
                  <span className="net-value mono">gh-proxy.com/…/releases</span>
                  <span className="net-action">打开</span>
                </button>
                <Hint className="settings-hint" style={{ marginTop: 6, fontSize: 12 }} brief="镜像链接在 GitHub 打不开时使用，文件与官方一致。" detailed="上方「GitHub 镜像」和「下载镜像」是 GitHub 的第三方加速入口，指向同一仓库与原版安装包，方便直连缓慢时访问。" full="「GitHub 镜像」与「下载镜像」均通过 gh-proxy 加速代理指向本项目的 GitHub 官方仓库与 Releases 原版安装包，并非另外的独立代码仓库。国内直连 GitHub 较慢时可改用镜像打开或下载；软件目前仅在 GitHub 同步托管与发布。" />
              </>
            )}
          </div>
        </section>
      </div>
      {avatarZoom && avatar && (
        <div className="modal-mask media-lightbox" role="dialog" aria-modal="true" aria-label="完整头像" onClick={(e) => { e.stopPropagation(); setAvatarZoom(false); }}>
          <div className="media-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img className="media-lightbox-img avatar-full" src={avatar} alt="完整头像" draggable={false} />
            <div className="media-lightbox-bar avatar-zoom-bar">
              <span className="media-lightbox-name">完整头像</span>
              <button className="btn btn-sm glass-btn avatar-change-btn" onClick={() => { setAvatarZoom(false); void changeAvatar(); }} disabled={saving}>更换头像</button>
            </div>
          </div>
        </div>
      )}
      {cropSrc && <AvatarCropModal src={cropSrc} onCancel={() => setCropSrc('')} onConfirm={(png) => void confirmCrop(png)} />}
      <ConfirmDialog
        open={appearanceConfirm}
        title="恢复默认外观？"
        description="主题色、背景、透明度、圆角、玻璃效果和时间调度将恢复默认值。"
        confirmText="恢复"
        cancelText="取消"
        onCancel={() => setAppearanceConfirm(false)}
        onConfirm={() => { resetAppearance(); setAppearanceConfirm(false); }}
      />
      <ConfirmDialog
        open={controlsConfirm}
        title={themeTarget === 'windows' ? '切换为 Windows 原生主题？' : (isMacHost ? '切换为 macOS 玻璃主题？' : '切换为 macOS 模拟主题？')}
        description={
          themeTarget === 'windows'
            ? '将启用系统原生窗口三键、原生顶栏拖动吸附与圆角缩放行为。需要重启应用生效，重启后窗口位置与数据保持不变。'
            : (isMacHost
              ? '将切换为 macOS 风格液态玻璃配色，保留系统原生红绿灯与窗口能力。需要重启应用生效，重启后窗口位置与数据保持不变。'
              : '将使用应用绘制的红绿灯与超椭圆玻璃外框（顶栏拖动仍可触发系统原生吸附与最大化）。需要重启应用生效，重启后窗口位置与数据保持不变。')
        }
        confirmText="立即重启"
        cancelText="稍后重启"
        onCancel={() => setControlsConfirm(false)}
        onConfirm={async () => {
          const merged = normalizeAppearance({ ...apRef.current, themeStyle: themeTarget });
          apRef.current = merged;
          setAp(merged);
          applyAppearance(merged);
          setControlsConfirm(false);
          window.clearTimeout(saveTimer.current);
          // 先落盘再重启，防止重启后设置丢失
          await (window as any).api.setSettings({ appearance: merged });
          (window as any).api.restartApp();
        }}
      />
      {darkNoticeOpen && (
        <div className="modal-mask" role="dialog" aria-modal="true" onClick={closeDarkNotice}>
          <div className="modal-card confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">深色模式背景为纯黑</div>
            <div className="modal-desc">
              深色模式下，背景颜色锁定为纯黑，不随背景色和主题色变化（OLED 屏幕更省电）；气泡、按钮等仍跟随你的主题色。
            </div>
            <label className="dark-notice-check">
              <input
                type="checkbox"
                checked={darkNoticeNoMore}
                onChange={(e) => setDarkNoticeNoMore(e.target.checked)}
              />
              不再提示
            </label>
            <div className="modal-actions">
              <button className="btn btn-primary" onClick={closeDarkNotice} autoFocus>知道了</button>
            </div>
          </div>
        </div>
      )}
      {/* 切换到简易模式：必须等满 5 秒才能确认（会删除完整界面代码，不可恢复） */}
      <CountdownDialog
        open={modeAsk === 'simple'}
        seconds={5}
        danger
        title="切换到简易模式？"
        description={SIMPLE_MODE_WARN}
        confirmText="删除并切换"
        onCancel={() => setModeAsk(null)}
        onConfirm={() => void applyMode()}
      />
      {/* 切换到完整模式：联网下载资源包后自动重启 */}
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
    </div>
  );
};
