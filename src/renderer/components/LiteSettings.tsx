import React, { useEffect, useState } from 'react';
import { ModeSelect } from './ModeSelect';
import { pickAvatarImage } from '../services/avatar';
import { AvatarCropModal } from './AvatarCropModal';
import { applyLiteTheme } from '../lite-theme';
import { applyHintLevel, normalizeHintLevel, type HintLevel } from '../hint-level';
import { resolveTheme, type ThemeMode } from '../appearance';
import { sunTimes, type DaySchedule } from '../../shared/theme-time';
import { getInitials, getAvatarGradient } from '../services/device';
import type { EncryptionStrength, SendKeyMode } from '../types';
import { ENCRYPTION_STRENGTHS, DEFAULT_ENCRYPTION_STRENGTH } from '../types';
import { AiSettingsPanel } from './AiAssistant';
import { Hint } from './Hint';
import { CountdownDialog } from './CountdownDialog';

interface Props {
  self: { id: string; name: string; avatar?: string };
  version: string;
  isPortable: boolean;
  simple: boolean;
  fullReady: boolean;
  modeBusy: boolean;
  modePct: number | null;
  modeErr: string;
  onPickMode: (simple: boolean) => void;
  onCancelMode: () => void;
  onCheckUpdate: () => void;
  onClose: () => void;
  onProfileSaved: () => void;
  onSendKeyChange: (m: SendKeyMode) => void;
  onStrengthChange: (s: EncryptionStrength) => void;
  onThemeChange?: (mode: 'light' | 'dark' | 'system' | 'time', schedule: any) => void;
}

function fmtSize(n?: number): string {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

/** 简易模式设置页：原生控件，功能与完整模式设置一致 */
export const LiteSettings: React.FC<Props> = ({
  self, version, isPortable, simple, fullReady, modeBusy, modePct, modeErr,
  onPickMode, onCancelMode, onCheckUpdate, onClose, onProfileSaved, onSendKeyChange, onStrengthChange, onThemeChange,
}) => {
  const [nick, setNick] = useState(self.name);
  const [avatar, setAvatar] = useState(self.avatar || '');
  const [strength, setStrength] = useState<EncryptionStrength>(DEFAULT_ENCRYPTION_STRENGTH);
  const [encErr, setEncErr] = useState('');
  const [sendKey, setSendKey] = useState<SendKeyMode>('enter');
  const [liteTheme, setLiteTheme] = useState<ThemeMode>('light');
  const [hintLevel, setHintLevel] = useState<HintLevel>(normalizeHintLevel(document.documentElement.dataset.hintLevel));
  const [schedule, setSchedule] = useState<DaySchedule & { geoLabel?: string }>({ dayStart: '07:00', nightStart: '19:00', useSunTimes: false });
  const [geoBusy, setGeoBusy] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [minToTray, setMinToTray] = useState(false);
  const [cache, setCache] = useState<{ path: string; size: number } | null>(null);
  const [cleanAsk, setCleanAsk] = useState(false);
  const [resetAsk, setResetAsk] = useState(false);
  const [cleanTip, setCleanTip] = useState('');
  const [cropSrc, setCropSrc] = useState('');
  /** 检查并修复程序代码 */
  const [repairOpen, setRepairOpen] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [repairPct, setRepairPct] = useState<number | null>(null);
  const [repairErr, setRepairErr] = useState('');
  const [updateChannel, setUpdateChannel] = useState<'dev' | 'stable'>('stable');

  useEffect(() => {
    const api = window.api as any;
    api.getRuntimeInfo().then((r: any) => {
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
      setLiteTheme(['dark', 'system', 'time'].includes(r.settings?.simpleTheme) ? r.settings.simpleTheme : 'light');
      setSchedule({ dayStart: '07:00', nightStart: '19:00', useSunTimes: false, ...(r.settings?.simpleSchedule || {}) });
      setAutoStart(!!r.settings?.autoStart);
      setMinToTray(!!r.settings?.minimizeToTray);
      setUpdateChannel(r.settings?.updateChannel === 'dev' ? 'dev' : 'stable');
      setStrength(r.settings?.encStrength || DEFAULT_ENCRYPTION_STRENGTH);
    });
    api.getCacheInfo().then((c: any) => setCache(c)).catch(() => { /* 忽略 */ });
    if (!isPortable) api.getLoginItem().then((v: boolean) => setAutoStart(v)).catch(() => { /* 忽略 */ });
  }, [isPortable]);

  const saveProfile = async (n: string, a: string) => {
    await window.api.setSelfProfile(n.trim() || self.name, a);
    onProfileSaved();
  };
  const changeAvatar = async () => {
    const raw = await pickAvatarImage();
    if (!raw) return;
    setCropSrc(raw);
  };
  const confirmCrop = async (a: string) => {
    setCropSrc('');
    if (!a) return;
    setAvatar(a);
    await saveProfile(nick, a);
  };
  const applyEnc = async (s: EncryptionStrength) => {
    setEncErr('');
    const r = await window.api.setEncryption(s, null);
    if (!r?.success) { setEncErr(r?.error || '保存失败'); return; }
    setStrength(s);
    onStrengthChange(s);
  };
  const changeSendKey = (m: SendKeyMode) => {
    setSendKey(m);
    window.api.setSettings({ sendKey: m });
    onSendKeyChange(m);
  };
  const commitTheme = (mode: ThemeMode, next: DaySchedule = schedule) => {
    setLiteTheme(mode);
    setSchedule(next);
    applyLiteTheme(resolveTheme(mode, next));
    onThemeChange?.(mode, next);
    window.api.setSettings({ simpleTheme: mode, simpleSchedule: next });
  };
  const changeSchedule = (patch: Partial<DaySchedule>) => commitTheme(liteTheme, { ...schedule, ...patch });
  const locateSun = async () => {
    setGeoBusy(true);
    try {
      const r = await window.api.locateGeo(true);
      if (!r?.success) {
        if (schedule.lat == null || schedule.lon == null) changeSchedule({ useSunTimes: false });
        alert(r?.error || '无法获取日出日落信息，请检查网络后重试');
        return;
      }
      commitTheme(liteTheme, r.schedule || { ...schedule, useSunTimes: true });
    } finally {
      setGeoBusy(false);
    }
  };
  const toggle = (k: 'autoStart' | 'minimizeToTray', v: boolean) => {
    const next = k === 'autoStart' ? { autoStart: v, minimizeToTray: minToTray } : { autoStart, minimizeToTray: v };
    setAutoStart(next.autoStart);
    setMinToTray(next.minimizeToTray);
    window.api.setSettings(next);
  };
  const clearCache = async () => {
    setCleanAsk(false);
    const r = await window.api.clearCache();
    await (window.api as any).clearFullUiCache?.().catch(() => null);
    const info = await window.api.getCacheInfo().catch(() => null);
    if (info) setCache(info);
    else if (r?.success) setCache({ path: r.path || '', size: r.size ?? 0 });
    setCleanTip('缓存与完整界面资源已清理');
  };
  const resetAll = async () => {
    setResetAsk(false);
    const nextSchedule = { dayStart: '07:00', nightStart: '19:00', useSunTimes: false, lat: null, lon: null, geoLabel: '' };
    await window.api.setSettings({ autoStart: false, minimizeToTray: false, sendKey: 'enter', simpleTheme: 'light', simpleSchedule: nextSchedule });
    setAutoStart(false);
    setMinToTray(false);
    setSendKey('enter');
    setLiteTheme('light');
    setSchedule(nextSchedule);
    applyLiteTheme('light');
    onThemeChange?.('light', nextSchedule);
    onSendKeyChange('enter');
  };
  const repairApp = async () => {
    if (repairBusy) return;
    setRepairBusy(true);
    setRepairPct(0);
    setRepairErr('');
    (window.api as any).onRepairProgress?.((p: any) => setRepairPct(p?.percent ?? 0));
    const r = await (window.api as any).repairApp();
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
    await (window.api as any).cancelDownload?.();
    setRepairBusy(false);
    setRepairPct(null);
  };

  const todaySun = schedule.lat != null && schedule.lon != null ? sunTimes(new Date(), schedule.lat, schedule.lon) : null;

  return (
    <>
      <div className="lite-set-head">
        <button type="button" className="lite-btn lite-back-icon" onClick={onClose} title="返回" aria-label="返回"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
        <b>设置</b>
      </div>
      <div className="lite-set">
        <div className="lite-h">个人资料</div>
        <div className="lite-row lite-profile-row">
          {avatar ? (
            <img className="lite-avatar lite-avatar-pick" src={avatar} alt="头像" title="点击更换头像" onClick={() => void changeAvatar()} />
          ) : (
            <span className="lite-avatar lite-avatar-ph lite-avatar-pick" style={{ background: getAvatarGradient(nick || self.name) }} title="点击更换头像" onClick={() => void changeAvatar()}>{getInitials(nick || self.name)}</span>
          )}
          <label>昵称</label>
          <input className="lite-input flex1" value={nick} onChange={(e) => setNick(e.target.value)} maxLength={24} />
          <button className="lite-btn primary" onClick={() => void saveProfile(nick, avatar)} disabled={!nick.trim()}>保存</button>
        </div>
        <div className="lite-note">点击左侧头像即可更换</div>

        <div className="lite-h">加密</div>
        <div className="lite-row">
          <label>加密强度</label>
          <select value={strength} onChange={(e) => void applyEnc(Number(e.target.value) as EncryptionStrength)}>
            {ENCRYPTION_STRENGTHS.map((s) => <option key={s} value={s}>{s} 位</option>)}
          </select>
        </div>
        {encErr && <div className="err">{encErr}</div>}
        <Hint className="lite-note" brief="密钥在添加好友时按好友设置，双方一致即可。" detailed="连接密钥在「添加好友」里按好友单独设置，双方必须一致；留空则用默认加密，修改强度后重连生效。" full="全局加密强度决定默认 AES 位数；针对具体好友的连接密钥请在「添加好友」时按需设置，双方填写必须一致，留空则直接使用默认加密。双方强度不一致时程序会自动协商对齐；修改强度后，已经建立的加密连接在下次重新连接时按新强度生效。" />

        <div className="lite-h">AI</div>
        <Hint className="lite-note" brief="可选填模型 API Key 启用 AI，不填不影响正常聊天传输。" detailed="接入自己的模型 API Key 后即可使用 AI 助手；未接入时 AI 不在好友列表显示，也不影响普通好友聊天和文件传输。" full="AI 功能完全可选：填入你自己的模型 API Key 并保存后启用。未接入 API 时 AI 好友不会出现在好友列表中，普通好友的聊天、文件、语音传输均不受任何影响；接入后可在好友列表或此处管理模型参数。好友列表的搜索、置顶、隐藏和备注对所有好友（含 AI）通用。" />
        <AiSettingsPanel variant="lite" />

        <div className="lite-h">外观</div>
<div className="lite-row" style={{ flexWrap: 'wrap', gap: 8 }}>
  <span>界面功能提示</span>
  {([['off', '关闭'], ['brief', '精简'], ['detailed', '详细'], ['full', '完整']] as Array<[HintLevel, string]>).map(([v, label]) => (
    <button
      key={v}
      type="button"
      className={`lite-btn${hintLevel === v ? ' primary' : ''}`}
      onClick={() => {
        setHintLevel(v);
        applyHintLevel(v);
        void (window as any).api.setSettings({ hintLevel: v });
      }}
    >{label}</button>
  ))}
</div>
        <div className="lite-row">
          <label>深浅色</label>
          <button className={`lite-btn ${liteTheme === 'light' ? 'primary' : ''}`} onClick={() => commitTheme('light')}>浅色</button>
          <button className={`lite-btn ${liteTheme === 'dark' ? 'primary' : ''}`} onClick={() => commitTheme('dark')}>深色</button>
          <button className={`lite-btn ${liteTheme === 'system' ? 'primary' : ''}`} onClick={() => commitTheme('system')}>跟随系统</button>
          <button className={`lite-btn ${liteTheme === 'time' ? 'primary' : ''}`} onClick={() => commitTheme('time')}>跟随时间</button>
        </div>
        {liteTheme === 'time' && (
          <div className="lite-schedule">
            <label>
              <input
                type="checkbox"
                checked={!!schedule.useSunTimes}
                onChange={(e) => {
                  const v = e.target.checked;
                  if (v) void locateSun();
                  else changeSchedule({ useSunTimes: false });
                }}
              />
              跟随当地日出日落
            </label>
            {schedule.useSunTimes ? (
              <div className="lite-schedule-body">
                <div>{schedule.geoLabel || '正在获取当前网络位置…'}</div>
                <Hint className="lite-note" brief={todaySun ? `今日 ${todaySun.sunrise} 日出，${todaySun.sunset} 日落。` : '未获取到日出日落，请联网重试。'} detailed={todaySun ? `今日日出 ${todaySun.sunrise}，日落 ${todaySun.sunset}；夜间自动深色。` : '暂时查不到当地日出日落信息，请联网后点击「重新定位」。'} full={todaySun ? `今日当地日出时间为 ${todaySun.sunrise}，日落时间为 ${todaySun.sunset}；开启后日落至次日日出自动切换深色主题，日出至日落使用浅色主题。` : '当前网络位置查询未返回有效日出日落数据，请检查网络连接后点击「重新定位」重试；也可以关闭跟随日出日落，改用手动白天/夜晚时间。'} />
                <button className="lite-btn" disabled={geoBusy} onClick={() => void locateSun()}>{geoBusy ? '定位中…' : '重新定位'}</button>
              </div>
            ) : (
              <div className="lite-row">
                <label>白天开始<input type="time" value={schedule.dayStart} onChange={(e) => changeSchedule({ dayStart: e.target.value })} /></label>
                <label>夜晚开始<input type="time" value={schedule.nightStart} onChange={(e) => changeSchedule({ nightStart: e.target.value })} /></label>
              </div>
            )}
          </div>
        )}

        <div className="lite-h">运行偏好</div>
        <div className="lite-row">
          <label>发送键</label>
          <button className={`lite-btn ${sendKey === 'enter' ? 'primary' : ''}`} onClick={() => changeSendKey('enter')}>Enter 发送</button>
          <button className={`lite-btn ${sendKey === 'shift-enter' ? 'primary' : ''}`} onClick={() => changeSendKey('shift-enter')}>Shift+Enter 发送</button>
          <span>Ctrl+Enter 始终发送</span>
        </div>
        {isPortable ? (
          <Hint className="lite-note" brief="便携版不写注册表，关掉窗口就完全退出，数据随身带。" detailed="便携版无托盘与后台驻留，关闭窗口即退出，不写注册表、不开机自启；数据只存在程序目录的 Data 与「下载」文件夹。" full="当前为便携版：没有系统托盘驻留，关闭主窗口后进程完全退出，不写入 Windows 注册表也不添加开机自启；全部配置、聊天记录保存在便携版所在目录的 Data 文件夹，接收的文件保存在「下载」文件夹，拷贝整个文件夹即可换电脑使用。" />
        ) : (
          <div className="lite-row">
            <label>启动与驻留</label>
            <label><input type="checkbox" checked={autoStart} onChange={(e) => toggle('autoStart', e.target.checked)} /> 开机自启动</label>
            <label><input type="checkbox" checked={minToTray} onChange={(e) => toggle('minimizeToTray', e.target.checked)} /> 关闭窗口时最小化到托盘</label>
          </div>
        )}

        <div className="lite-row"><label>界面模式</label></div>
        <ModeSelect simple={simple} fullReady={fullReady} busy={modeBusy} progress={modePct} onPick={onPickMode} onCancel={onCancelMode} />
        {modeErr && <div className="err">{modeErr}</div>}

        <div className="lite-row">
          <label>程序更新</label>
          <span>当前 {version || '—'}</span>
          <select
            className="lite-channel-select"
            aria-label="更新渠道"
            value={updateChannel}
            onChange={(e) => {
              const ch = e.target.value === 'stable' ? 'stable' : 'dev';
              setUpdateChannel(ch);
              void (window.api as any).setSettings({ updateChannel: ch });
            }}
          >
            <option value="dev">开发版</option>
            <option value="stable">正式版</option>
          </select>
          <button className="lite-btn" onClick={onCheckUpdate} disabled={modeBusy}>检查更新</button>
        </div>
        <div className="lite-channel-note">开发版跟随第 4 位构建号更新；正式版只在前三位版本号升级时推送</div>

        <div className="lite-row">
          <label>缓存</label>
          <span>{fmtSize(cache?.size)}</span>
          <button className="lite-btn" onClick={() => setCleanAsk(true)}>清理缓存</button>
          {cleanTip && <span className="lite-note" style={{ margin: 0 }}>{cleanTip}</span>}
        </div>
        <Hint className="lite-note" brief={<>缓存目录：{cache?.path || '检测中…'}（一并清理完整界面缓存，不影响聊天记录）。</>} detailed={<>同时清理界面缓存、已下载的完整界面资源包与临时安装文件；好友、聊天记录和设置保留。</>} full={<>同时清理传输分片、语音临时文件、运行日志、已下载的完整界面资源包及临时安装文件。聊天记录、好友列表、设置和密钥均保留；下次切回完整模式需重新联网下载。</>} />

        <div className="lite-h">程序维护</div>
        {!repairOpen ? (
          <div className="lite-row">
            <button className="lite-btn" onClick={() => setRepairOpen(true)}>检查并修复程序代码</button>
          </div>
        ) : (
          <div className="lite-row">
            <span>
              {repairBusy
                ? (repairPct ?? 0) >= 100
                  ? '下载完成，正在启动安装程序…'
                  : `正在下载安装包… ${repairPct ?? 0}%`
                : repairErr
                  ? `修复失败：${repairErr}`
                  : '将重新下载同版本安装包覆盖安装，保留聊天记录与全部设置。'}
            </span>
            {repairBusy ? (
              <button className="lite-btn" disabled={(repairPct ?? 0) >= 100} onClick={() => void cancelRepair()}>取消下载</button>
            ) : (
              <>
                <button className="lite-btn primary" onClick={() => void repairApp()}>{repairErr ? '重试' : '开始修复'}</button>
                <button className="lite-btn" onClick={() => { setRepairErr(''); setRepairOpen(false); }}>取消</button>
              </>
            )}
          </div>
        )}

        <div className="lite-h">其他</div>
        <div className="lite-row">
          <button className="lite-btn" onClick={() => setResetAsk(true)}>恢复默认设置</button>
        </div>

        <div className="lite-h">关于</div>
        <div className="lite-about-box">
          安全传输 {version || ''}（{isPortable ? '便携版' : '安装版'}）
          <Hint as="span" className="lite-about-inline" brief=" · 端到端加密聊天与文件传输。" detailed=" · 局域网 / 公网点对点加密通信与文件传输，MIT 协议开源。" full=" · 支持局域网与公网点对点直连的加密聊天、文件续传、语音与 AI 助手，采用 X25519 握手与 AES-GCM 加密，代码以 MIT 协议开源。" />
          <br />
          GitHub：<span className="lite-link" onClick={() => void window.api.openExternal('https://github.com/huzeyou2023-collab/secure-transfer')}>https://github.com/huzeyou2023-collab/secure-transfer</span>
          <br />
          镜像（GitHub 加速入口）：
          <span className="lite-link" onClick={() => void window.api.openExternal('https://gh-proxy.com/https://github.com/huzeyou2023-collab/secure-transfer')}>仓库镜像</span>
          {' · '}
          <span className="lite-link" onClick={() => void window.api.openExternal('https://gh-proxy.com/https://github.com/huzeyou2023-collab/secure-transfer/releases')}>下载镜像</span>
        </div>
      </div>

      <CountdownDialog
        open={cleanAsk}
        seconds={0}
        title="清理缓存"
        description="将同时清理界面缓存、完整界面资源包与临时安装文件。聊天记录、好友和设置不受影响。"
        confirmText="确认清理"
        onCancel={() => setCleanAsk(false)}
        onConfirm={() => void clearCache()}
      />
      <CountdownDialog
        open={resetAsk}
        seconds={0}
        title="恢复默认设置"
        description="只恢复应用设置为默认状态，不会删除好友和聊天记录；加密强度不会被重置。"
        confirmText="恢复默认设置"
        onCancel={() => setResetAsk(false)}
        onConfirm={() => void resetAll()}
      />
      {cropSrc && <AvatarCropModal src={cropSrc} onCancel={() => setCropSrc('')} onConfirm={(png) => void confirmCrop(png)} />}
    </>
  );
};
