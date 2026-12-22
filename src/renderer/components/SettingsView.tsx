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

interface Props {
  self: { id: string; name: string; ips?: string[]; avatar?: string };
  onClose: () => void;
  onProfileSaved: () => void;
  onSendKeyChange: (mode: SendKeyMode) => void;
  /** 手动检查更新（弹窗由外层统一展示） */
  onCheckUpdate?: () => void;
}

type Tab = 'profile' | 'appearance' | 'encryption' | 'runtime' | 'about';

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'profile', label: '个人资料', icon: 'user' },
  { id: 'appearance', label: '外观', icon: 'palette' },
  { id: 'encryption', label: '加密', icon: 'lock' },
  { id: 'runtime', label: '运行偏好', icon: 'gear' },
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

/** 外观参数滑杆（可选一行小字说明） */
const GlassSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  hint?: string;
  snaps?: number[];
  onChange: (v: number) => void;
}> = ({ label, value, min, max, suffix, hint, snaps, onChange }) => {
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
        <span className="settings-value">{value}{suffix || ''}</span>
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
      {hint && <div className="settings-hint-inline">{hint}</div>}
    </div>
  );
};

/** 外观页的实时预览（迷你窗口，跟随当前主题明暗；预览图置顶，说明文字不置顶） */
const AppearancePreview: React.FC<{ ap: Appearance }> = ({ ap }) => {
  const theme = resolveTheme(ap.theme, ap);
  return (
    <>
      <div className="settings-preview" data-preview-theme={theme} style={{ background: buildBackgroundCss(ap, theme), opacity: ap.opacity }}>
        <div className="preview-bar">
          {ap.windowControls === 'mac' ? (
            <>
              <span className="preview-light close" />
              <span className="preview-light min" />
              <span className="preview-light max" />
            </>
          ) : (
            <span className="preview-win-keys"><i className="pwkey">—</i><i className="pwkey">□</i><i className="pwkey">×</i></span>
          )}
          <span className="preview-title">安全传输</span>
        </div>
        <div className="preview-body">
          <div className="preview-card glass-demo">
            <div className="preview-chip" />
            <div className="preview-line" style={{ width: '72%' }} />
            <div className="preview-line" style={{ width: '46%' }} />
          </div>
          <div className="preview-side glass-demo">
            <div className="preview-line" style={{ width: '78%' }} />
            <div className="preview-line" style={{ width: '58%' }} />
            <div className="preview-line" style={{ width: '66%' }} />
          </div>
        </div>
        <div className="preview-pill glass-demo">悬浮玻璃按钮</div>
      </div>
      <div className="settings-hint">
        预览实时反映背景、透明度、模糊、圆角、高光与投影；深色模式背景锁定纯黑。
      </div>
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
  const [tcCountdown, setTcCountdown] = useState(0);
  const [hasEncSecret, setHasEncSecret] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyVisible, setKeyVisible] = useState(false);
  const [oldKeyInput, setOldKeyInput] = useState('');
  const [oldKeyVisible, setOldKeyVisible] = useState(false);
  const [encConfirm, setEncConfirm] = useState<null | { kind: 'strength'; strength: EncryptionStrength } | { kind: 'key' } | { kind: 'clear' }>(null);
  const [encErr, setEncErr] = useState('');
  const [encBusy, setEncBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nickSaved, setNickSaved] = useState(false);
  const [ap, setAp] = useState<Appearance>(DEFAULT_APPEARANCE);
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
  const brandIcon = useMemo(() => drawDisplayIcon(ap.accent, 256), [ap.accent]);
  const tcSaved = useRef(100);
  const tcDeadline = useRef(0);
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
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
      setEncStrength(r.settings?.encStrength || DEFAULT_ENCRYPTION_STRENGTH);
      const channel = typeof r.settings?.textChannel === 'number' ? r.settings.textChannel : 100;
      tcSaved.current = channel;
      setTextChannel(channel);
      setHasEncSecret(!!r.settings?.hasEncSecret);
      const appearance = normalizeAppearance(r.settings?.appearance);
      apRef.current = appearance;
      setAp(appearance);
      applyAppearance(appearance);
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

  const tcTimer = useRef<number | undefined>(undefined);
  const clearTcTimer = () => {
    window.clearInterval(tcTimer.current);
    tcTimer.current = undefined;
  };
  const commitTextChannel = async (v: number) => {
    clearTcTimer();
    setTcCountdown(0);
    tcSaved.current = v;
    await (window as any).api.setSettings({ textChannel: v });
  };
  const changeTextChannel = (v: number) => {
    setTextChannel(v);
    clearTcTimer();
    if (v === tcSaved.current) {
      setTcCountdown(0);
      return;
    }
    tcDeadline.current = Date.now() + 3000;
    setTcCountdown(3);
    tcTimer.current = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((tcDeadline.current - Date.now()) / 1000));
      setTcCountdown(left);
      if (left <= 0) void commitTextChannel(v);
    }, 120);
  };
  const undoTextChannel = () => {
    clearTcTimer();
    setTcCountdown(0);
    setTextChannel(tcSaved.current);
  };
  useEffect(() => clearTcTimer, []);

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

  /** 应用加密设置（强度 / 密钥）：修改或清除密钥必须验证旧密钥 */
  const applyEncryption = async (strength: EncryptionStrength, password: string | null, oldPassword?: string) => {
    setEncBusy(true);
    setEncErr('');
    try {
      const r = await (window as any).api.setEncryption(strength, password, oldPassword);
      if (!r?.success) {
        setEncErr(r?.error || '保存失败');
        return;
      }
      setEncStrength(r.settings?.encStrength || strength);
      setHasEncSecret(!!r.settings?.hasEncSecret);
      if (password !== null) setKeyInput('');
      setOldKeyInput('');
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

  const requestSaveKey = () => {
    if (!keyInput.trim()) {
      setEncErr('请先输入新密钥');
      return;
    }
    if (hasEncSecret && !oldKeyInput.trim()) {
      setEncErr('修改密钥必须先输入旧密钥');
      return;
    }
    setEncErr('');
    setEncConfirm({ kind: 'key' });
  };

  const requestClearKey = () => {
    if (hasEncSecret && !oldKeyInput.trim()) {
      setEncErr('清除密钥必须先输入旧密钥');
      return;
    }
    setEncErr('');
    setEncConfirm({ kind: 'clear' });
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
            <span className="ver-tag">{runtime.version || 'v7.0.0.0'}</span>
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
                    {!avatar && <div className="settings-hint">点击头像上的 + 可设置头像。</div>}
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
                <div className="segmented theme-mode-seg" role="group" aria-label="主题模式">
                  <button className={`seg-item ${ap.theme === 'light' ? 'active' : ''}`} onClick={() => pickTheme('light')}>
                    浅色
                  </button>
                  <button className={`seg-item ${ap.theme === 'dark' ? 'active' : ''}`} onClick={() => pickTheme('dark')}>
                    深色
                  </button>
                  <button className={`seg-item ${ap.theme === 'system' ? 'active' : ''}`} onClick={() => pickTheme('system')}>
                    跟随系统
                  </button>
                  <button className={`seg-item ${ap.theme === 'time' ? 'active' : ''}`} onClick={() => pickTheme('time')}>
                    跟随时间
                  </button>
                </div>
                <div className="settings-hint">
                  深色模式背景锁定纯黑，不随背景色和主题色变化；气泡与强调控件仍跟随主题色。任务栏图标底色跟随主题色，纸飞机图案保持白色。
                </div>
                {ap.theme === 'time' && (
                  <div className="time-schedule-box">
                    <label className="switch-row">
                      <span>跟随当地日出日落</span>
                      <input
                        type="checkbox"
                        checked={ap.useSunTimes}
                        onChange={(e) => {
                          const v = e.target.checked;
                          if (v) void locateSun();
                          else updateAppearance({ useSunTimes: false });
                        }}
                      />
                    </label>
                    {ap.useSunTimes ? (
                      <div className="schedule-geo">
                        <div>{ap.geoLabel || '正在获取当前网络位置…'}</div>
                        <div className="settings-hint">
                          {todaySun ? `今日日出 ${todaySun.sunrise}，日落 ${todaySun.sunset}；日落至日出前使用深色。` : '无法计算当地日出日落，请检查网络后重新定位。'}
                        </div>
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
                <div className="segmented controls-mode-seg" role="group" aria-label="整体主题">
                  <button className={`seg-item ${ap.themeStyle === 'windows' ? 'active' : ''}`} onClick={() => { if (ap.themeStyle !== 'windows') { setThemeTarget('windows'); setControlsConfirm(true); } }}>
                    Windows
                  </button>
                  <button className={`seg-item ${ap.themeStyle === 'macos' ? 'active' : ''}`} onClick={() => { if (ap.themeStyle !== 'macos') { setThemeTarget('macos'); setControlsConfirm(true); } }}>
                    macOS
                  </button>
                </div>
                <div className="settings-hint">
                  Windows 主题调用系统 Mica 材质、原生圆角、缩放与窗口控制按钮，外观和系统保持一致；macOS 主题由应用代码模拟红绿灯、超椭圆和玻璃效果。切换会重建窗口。
                </div>

                {ap.themeStyle === 'macos' && (
                  <>
                    <div className="settings-section-title">全屏行为</div>
                    <div className="switch-row">
                      <div>
                        <div className="switch-label">最大化时隐藏任务栏</div>
                        <div className="settings-hint-inline">开启后点最大化会铺满整个屏幕（任务栏一并覆盖），点还原恢复正常。</div>
                      </div>
                      <button
                        className={`switch ${ap.hideTaskbarOnMax ? 'on' : ''}`}
                        role="switch"
                        aria-checked={ap.hideTaskbarOnMax}
                        onClick={() => updateAppearance({ hideTaskbarOnMax: !ap.hideTaskbarOnMax })}
                      >
                        <span className="switch-knob" />
                      </button>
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
                    <span className="settings-hint-inline">点击色块用取色器选择任意颜色</span>
                  </div>
                </div>

                <GlassSlider label="背景浓度" value={Math.round(ap.intensity)} min={0} max={100} suffix="%" hint="背景色的浓淡：数值越高背景色越鲜明，越低越接近白底（深色模式下背景锁定纯黑，此项不生效）。" onChange={(v) => updateAppearance({ intensity: v })} />
                <GlassSlider label="窗口不透明度" value={Math.round(ap.opacity * 100)} min={5} max={100} suffix="%" hint="控制整个窗口的不透明度：调低后桌面会透出；恢复 100% 可回到完全不透明。" onChange={(v) => updateAppearance({ opacity: v / 100 })} />
                <GlassSlider label="Liquid Glass 强度" value={Math.round(ap.blur)} min={0} max={60} suffix="px" hint="数值越大，面板背后的内容越模糊、玻璃质感越强。" onChange={(v) => updateAppearance({ blur: v })} />
                <GlassSlider label="窗口圆角" value={Math.round(ap.radius)} min={8} max={48} suffix="px" hint="四角超椭圆弧度：顶栏红绿灯 / 三键与右侧按钮会随圆角同步内移，保证留白。最大化时临时直角贴边。" onChange={(v) => updateAppearance({ radius: v })} />
                <GlassSlider label="玻璃高光" value={Math.round(ap.specular)} min={0} max={100} suffix="%" hint="玻璃面板的镜面高光与边缘反光：数值越高越透亮、越有玻璃质感。" onChange={(v) => updateAppearance({ specular: v })} />
                <GlassSlider label="悬浮投影" value={Math.round(ap.shadow)} min={0} max={100} suffix="%" hint="面板与窗口悬浮投影的深浅：数值越高阴影越明显、悬浮感越强，0 为几乎无投影。" onChange={(v) => updateAppearance({ shadow: v })} />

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
                    <button className="btn btn-sm glass-btn" onClick={() => setAppearanceConfirm(true)}>恢复默认外观</button>
                  </div>
                </div>
              </>
            )}

            {tab === 'encryption' && (
              <>
                <div className="settings-section-title">加密强度</div>
                <div className="segmented strength-seg" role="group" aria-label="加密强度">
                  {ENCRYPTION_STRENGTHS.map((v) => (
                    <button
                      key={v}
                      className={`seg-item ${encStrength === v ? 'active' : ''}`}
                      onClick={() => requestStrength(v)}
                    >
                      {v} 位{v === DEFAULT_ENCRYPTION_STRENGTH ? ' · 推荐' : ''}
                    </button>
                  ))}
                </div>
                <div className="settings-hint">
                  当前：{strengthDetail(encStrength)}。128 / 192 / 256 位走 AES-NI 指令集，速度最快；64 位为兼容通道；512 / 1024 位拆成 2 / 4 段 256 位密钥级联，强度更高、稍有开销。
                  连接时<b>以被连接方配置为准</b>，强度不一致会自动协商；修改后已建立的连接不受影响，下次重连时生效。
                </div>

                <div className="settings-section-title">文字消息通道</div>
                <GlassSlider
                  label="独立程度"
                  value={textChannel}
                  min={0}
                  max={100}
                  suffix="%"
                  hint="左端与文件共用同一条密钥通道；右端改用单独派生的密钥通道，与文件互不共用。中间为按比例混合的独立材料。两端需同为本次更新后的版本；修改后新发出的消息即时生效。"
                  snaps={[25, 50, 75, 100]}
                  onChange={changeTextChannel}
                />
                {tcCountdown > 0 && (
                  <div className="tc-countdown-bar">
                    <span>{textChannel}% 将在 {tcCountdown} 秒后应用；可继续拖动修改。</span>
                    <span className="tc-countdown-actions">
                      <button className="btn btn-sm btn-primary" onClick={() => void commitTextChannel(textChannel)}>立即应用</button>
                      <button className="btn btn-sm glass-btn" onClick={undoTextChannel}>撤销</button>
                    </span>
                  </div>
                )}

                <div className="settings-section-title">加密密钥（可选）</div>
                <div className="settings-field">
                  <label className="settings-label">
                    自定义密钥
                    <span className="settings-value">{hasEncSecret ? '已启用' : '未设置（默认密钥）'}</span>
                  </label>
                  {hasEncSecret && (
                    <div className="key-input-row" style={{ marginBottom: 8 }}>
                      <input
                        className="form-control"
                        type={oldKeyVisible ? 'text' : 'password'}
                        value={oldKeyInput}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="修改或清除密钥前：输入当前旧密钥"
                        onChange={(e) => setOldKeyInput(e.target.value)}
                      />
                      <button className="btn btn-sm glass-btn" onClick={() => setOldKeyVisible((v) => !v)}>
                        {oldKeyVisible ? '隐藏' : '显示'}
                      </button>
                    </div>
                  )}
                  <div className="key-input-row">
                    <input
                      className="form-control"
                      type={keyVisible ? 'text' : 'password'}
                      value={keyInput}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={hasEncSecret ? '已设置；输入新密钥可替换' : '未填写则使用默认密钥（ECDH 自动协商）'}
                      onChange={(e) => setKeyInput(e.target.value)}
                    />
                    <button className="btn btn-sm glass-btn" onClick={() => setKeyVisible((v) => !v)}>
                      {keyVisible ? '隐藏' : '显示'}
                    </button>
                  </div>
                  <div className="settings-btn-row">
                    <button className="btn btn-sm btn-primary" onClick={requestSaveKey} disabled={encBusy || !keyInput.trim()}>
                      保存密钥
                    </button>
                    {hasEncSecret && (
                      <button className="btn btn-sm glass-btn" onClick={requestClearKey} disabled={encBusy}>
                        清除密钥
                      </button>
                    )}
                  </div>
                </div>
                <div className="settings-hint">
                  密钥按当前加密强度经 PBKDF2-SHA512（21 万轮）派生，本机只保存哈希、不保存明文；这是本机的连接密钥，别人连接你时需要填写它。
                  修改或清除已设置的密钥，必须先输入旧密钥验证。
                  连接时以<b>被连接方</b>配置为准：连接设置了密钥的好友时，在「添加好友」中填写对方的密钥并选对方的强度。
                </div>
                {encErr && <div className="add-err">{encErr}</div>}

                <ConfirmDialog
                  open={!!encConfirm}
                  title={encConfirm?.kind === 'clear' ? '清除自定义密钥？' : encConfirm?.kind === 'key' ? '设置自定义密钥？' : '修改加密强度？'}
                  description={encConfirm?.kind === 'strength'
                    ? `将把加密强度改为 ${encConfirm.strength} 位。以被连接方配置为准：连接时按对方强度自动协商；已连接的会话在下次重连时生效。`
                    : encConfirm?.kind === 'clear'
                      ? '清除后将回到默认密钥（ECDH 自动协商）。别人连接你时不再需要填写你的密钥；你仍可用已保存的好友密钥连接设置了密钥的好友。'
                      : `将使用你输入的密钥，按当前 ${encStrength} 位强度派生本机连接密钥。别人连接你时必须填写这个密钥，否则无法连接。`}
                  confirmText={encConfirm?.kind === 'clear' ? '清除' : '确定'}
                  danger={encConfirm?.kind === 'clear'}
                  onCancel={() => setEncConfirm(null)}
                  onConfirm={() => {
                    if (!encConfirm) return;
                    if (encConfirm.kind === 'strength') void applyEncryption(encConfirm.strength, null);
                    else if (encConfirm.kind === 'key') void applyEncryption(encStrength, keyInput, oldKeyInput);
                    else void applyEncryption(encStrength, '', oldKeyInput);
                  }}
                />
              </>
            )}

            {tab === 'runtime' && (
              <>
                <div className="settings-section-title">发送与换行</div>
                <div className="segmented" role="group" aria-label="回车键行为">
                  <button
                    className={`seg-item ${sendKey === 'enter' ? 'active' : ''}`}
                    onClick={() => changeSendKey('enter')}
                  >
                    Enter 发送
                  </button>
                  <button
                    className={`seg-item ${sendKey === 'shift-enter' ? 'active' : ''}`}
                    onClick={() => changeSendKey('shift-enter')}
                  >
                    Shift+Enter 发送
                  </button>
                </div>
                <div className="settings-hint">
                  当前使用 {sendKey === 'enter' ? 'Enter 发送，Shift+Enter 换行' : 'Shift+Enter 发送，Enter 换行'}；
                  Ctrl+Enter 始终发送。中文输入法组词时按回车只上屏，不会误发送。
                </div>

                <div className="settings-section-title">启动与驻留</div>
                {runtime.isPortable ? (
                  <div className="settings-note">
                    当前为便携版：无托盘、无后台驻留、关闭窗口即退出，不写注册表、不开机自启；
                    数据仅保存在便携版所在目录（Data\、下载\）。删除所在文件夹即等于卸载。
                  </div>
                ) : (
                  <>
                    <label className="settings-row">
                      <span>开机自启动</span>
                      <input type="checkbox" checked={autoStart} onChange={(e) => toggle('autoStart', e.target.checked)} />
                    </label>
                    <label className="settings-row">
                      <span>关闭窗口时最小化到托盘（关闭则直接退出）</span>
                      <input type="checkbox" checked={minToTray} onChange={(e) => toggle('minimizeToTray', e.target.checked)} />
                    </label>
                    <div className="settings-hint">
                      安装版数据保存在 <span className="mono">%APPDATA%\安全传输</span>，卸载时随程序一并清除。
                    </div>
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
                {modeErr && <div className="settings-hint">{modeErr}</div>}

                <div className="settings-section-title">程序更新</div>
                <div className="settings-reset-row">
                  <button className="btn glass-btn" onClick={() => onCheckUpdate?.()} disabled={modeBusy}>检查更新</button>
                  <div className="settings-hint-inline">
                    当前 {runtime.version || 'v7.0.0.0'} · 发现新版本自动弹窗，点「立即更新」直接下载并安装。
                  </div>
                </div>

                <div className="settings-section-title">缓存</div>
                <div className="settings-reset-row">
                  {!cacheConfirm ? (
                    <button className="btn glass-btn" onClick={() => setCacheConfirm(true)}>清理缓存</button>
                  ) : (
                    <div className="settings-reset-confirm">
                      <span>确定清理全部缓存吗？未送达消息和未完成的传输会一并清除。</span>
                      <button className="btn btn-sm btn-primary" onClick={clearCache} disabled={cacheBusy}>清理</button>
                      <button className="btn btn-sm glass-btn" onClick={() => setCacheConfirm(false)}>取消</button>
                    </div>
                  )}
                  <div className="settings-hint-inline">
                    缓存目录 <span className="mono">{cacheInfo?.path || '检测中…'}</span>，当前占用 {fmtSize(cacheInfo?.size)}。
                    包含断点续传分片、语音临时文件、未送达消息、传输记录与运行日志。
                  </div>
                </div>

                <div className="settings-section-title">程序维护</div>
                {!repairOpen ? (
                  <div className="settings-reset-row">
                    <button className="btn glass-btn" onClick={() => setRepairOpen(true)}>检查并修复程序</button>
                    <div className="settings-hint-inline">重新下载同版本安装包并覆盖安装，保留聊天记录与全部设置。</div>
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
                      <button className="btn btn-sm btn-primary" onClick={resetAllSettings}>恢复</button>
                      <button className="btn btn-sm glass-btn" onClick={() => setResetConfirm(false)}>取消</button>
                    </div>
                  )}
                  <div className="settings-hint-inline">包含「恢复默认外观」及简易模式主题设置；不会删除好友和聊天记录。加密强度与自定义密钥不会被重置（需在「加密」页单独修改）。</div>
                </div>
              </>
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
                  <div className="about-row"><span>版本</span><span className="mono">{runtime.version || 'v7.0.0.0'}</span></div>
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
        title={themeTarget === 'windows' ? '切换为 Windows 原生主题？' : '切换为 macOS 模拟主题？'}
        description={
          themeTarget === 'windows'
            ? '将启用系统 Mica 材质、原生窗口按钮、圆角和缩放行为。需要重启应用生效，重启后窗口位置与数据保持不变。'
            : '将使用应用代码模拟的红绿灯、超椭圆和玻璃效果。需要重启应用生效，重启后窗口位置与数据保持不变。'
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
        description="完整界面的全部代码将被删除，且不可恢复；之后若要恢复，只能重新联网下载。确认前请确认已不需要完整界面。"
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
