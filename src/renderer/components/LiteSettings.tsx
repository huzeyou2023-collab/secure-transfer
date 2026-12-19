import React, { useEffect, useState } from 'react';
import { ModeSelect } from './ModeSelect';
import { pickAvatarImage } from '../services/avatar';
import { AvatarCropModal } from './AvatarCropModal';
import { applyLiteTheme, type LiteTheme } from '../lite-theme';
import { getInitials, getAvatarGradient } from '../services/device';
import type { EncryptionStrength, SendKeyMode } from '../types';
import { ENCRYPTION_STRENGTHS, DEFAULT_ENCRYPTION_STRENGTH } from '../types';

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
  onCheckUpdate: () => void;
  onClose: () => void;
  onProfileSaved: () => void;
  onSendKeyChange: (m: SendKeyMode) => void;
  onStrengthChange: (s: EncryptionStrength) => void;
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
  onPickMode, onCheckUpdate, onClose, onProfileSaved, onSendKeyChange, onStrengthChange,
}) => {
  const [nick, setNick] = useState(self.name);
  const [avatar, setAvatar] = useState(self.avatar || '');
  const [strength, setStrength] = useState<EncryptionStrength>(DEFAULT_ENCRYPTION_STRENGTH);
  const [hasKey, setHasKey] = useState(false);
  const [key, setKey] = useState('');
  const [oldKey, setOldKey] = useState('');
  const [encErr, setEncErr] = useState('');
  const [sendKey, setSendKey] = useState<SendKeyMode>('enter');
  const [liteTheme, setLiteTheme] = useState<LiteTheme>('light');
  const [autoStart, setAutoStart] = useState(false);
  const [minToTray, setMinToTray] = useState(false);
  const [cache, setCache] = useState<{ path: string; size: number } | null>(null);
  const [avatarZoom, setAvatarZoom] = useState(false);
  const [cropSrc, setCropSrc] = useState('');
  /** 检查并修复程序代码 */
  const [repairOpen, setRepairOpen] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [repairPct, setRepairPct] = useState<number | null>(null);
  const [repairErr, setRepairErr] = useState('');

  useEffect(() => {
    const api = window.api as any;
    api.getRuntimeInfo().then((r: any) => {
      setSendKey(r.settings?.sendKey === 'shift-enter' ? 'shift-enter' : 'enter');
      setLiteTheme(r.settings?.simpleTheme === 'dark' ? 'dark' : 'light');
      setAutoStart(!!r.settings?.autoStart);
      setMinToTray(!!r.settings?.minimizeToTray);
      setStrength(r.settings?.encStrength || DEFAULT_ENCRYPTION_STRENGTH);
      setHasKey(!!r.settings?.hasEncSecret);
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
  const applyEnc = async (s: EncryptionStrength, pwd: string | null, old?: string) => {
    setEncErr('');
    const r = await window.api.setEncryption(s, pwd, old);
    if (!r?.success) { setEncErr(r?.error || '保存失败'); return; }
    setStrength(s);
    setHasKey(!!r.settings?.hasEncSecret);
    setKey('');
    setOldKey('');
    onStrengthChange(s);
  };
  const changeSendKey = (m: SendKeyMode) => {
    setSendKey(m);
    window.api.setSettings({ sendKey: m });
    onSendKeyChange(m);
  };
  const changeLiteTheme = (t: LiteTheme) => {
    setLiteTheme(t);
    applyLiteTheme(t);
    window.api.setSettings({ simpleTheme: t });
  };
  const toggle = (k: 'autoStart' | 'minimizeToTray', v: boolean) => {
    const next = k === 'autoStart' ? { autoStart: v, minimizeToTray: minToTray } : { autoStart, minimizeToTray: v };
    setAutoStart(next.autoStart);
    setMinToTray(next.minimizeToTray);
    window.api.setSettings(next);
  };
  const clearCache = async () => {
    if (!window.confirm('确定清理全部缓存吗？未送达消息和未完成的传输会一并清除。')) return;
    const r = await window.api.clearCache();
    if (r?.success) setCache({ path: r.path || '', size: r.size ?? 0 });
  };
  const resetAll = async () => {
    if (!window.confirm('确定恢复所有设置为默认状态吗？只恢复设置，不会删除好友和聊天记录；加密强度与自定义密钥不会被重置。')) return;
    await window.api.setSettings({ autoStart: false, minimizeToTray: false, sendKey: 'enter', simpleTheme: 'light' });
    setAutoStart(false);
    setMinToTray(false);
    setSendKey('enter');
    setLiteTheme('light');
    applyLiteTheme('light');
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

  return (
    <>
      <div className="lite-set-head">
        <button className="lite-btn" onClick={onClose}>‹ 返回</button>
        <b>设置</b>
      </div>
      <div className="lite-set">
        <div className="lite-h">个人资料</div>
        <div className="lite-row">
          <label>昵称</label>
          <input className="lite-input" value={nick} onChange={(e) => setNick(e.target.value)} maxLength={24} />
          <button className="lite-btn primary" onClick={() => void saveProfile(nick, avatar)}>保存</button>
          <button className="lite-btn" onClick={() => void changeAvatar()}>更换头像</button>
          {avatar ? (
            <img className="lite-avatar" src={avatar} alt="当前头像" title="点击查看完整头像" onClick={() => setAvatarZoom(true)} />
          ) : (
            <span className="lite-avatar lite-avatar-ph" style={{ background: getAvatarGradient(nick || self.name) }} title="当前头像">{getInitials(nick || self.name)}</span>
          )}
        </div>

        <div className="lite-h">加密</div>
        <div className="lite-row">
          <label>加密强度</label>
          <select value={strength} onChange={(e) => void applyEnc(Number(e.target.value) as EncryptionStrength, null)}>
            {ENCRYPTION_STRENGTHS.map((s) => <option key={s} value={s}>{s} 位</option>)}
          </select>
          <span>当前 {strength} 位 · {hasKey ? '已设置自定义密钥' : '默认密钥（ECDH 自动协商）'}</span>
        </div>
        <div className="lite-row">
          <label>自定义密钥</label>
          <input className="lite-input" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="与对方填写相同的密钥" />
          <button className="lite-btn" onClick={() => void applyEnc(strength, key, oldKey)} disabled={!key.trim()}>设置密钥</button>
          <button className="lite-btn" onClick={() => void applyEnc(strength, '', oldKey)} disabled={!hasKey}>清除密钥</button>
        </div>
        {hasKey && (
          <div className="lite-row">
            <label>旧密钥</label>
            <input className="lite-input" type="password" value={oldKey} onChange={(e) => setOldKey(e.target.value)} placeholder="修改或清除密钥时必须填写" />
          </div>
        )}
        {encErr && <div className="err">{encErr}</div>}
        <div className="lite-note">连接时以被连接方的配置为准，强度不一致会自动协商；修改后已建立的连接在下次重连时生效。</div>

        <div className="lite-h">外观</div>
        <div className="lite-row">
          <label>深浅色</label>
          <button className={`lite-btn ${liteTheme === 'light' ? 'primary' : ''}`} onClick={() => changeLiteTheme('light')}>浅色</button>
          <button className={`lite-btn ${liteTheme === 'dark' ? 'primary' : ''}`} onClick={() => changeLiteTheme('dark')}>深色</button>
          <span>图标随深浅色切换</span>
        </div>

        <div className="lite-h">运行偏好</div>
        <div className="lite-row">
          <label>发送键</label>
          <button className={`lite-btn ${sendKey === 'enter' ? 'primary' : ''}`} onClick={() => changeSendKey('enter')}>Enter 发送</button>
          <button className={`lite-btn ${sendKey === 'shift-enter' ? 'primary' : ''}`} onClick={() => changeSendKey('shift-enter')}>Shift+Enter 发送</button>
          <span>Ctrl+Enter 始终发送</span>
        </div>
        {isPortable ? (
          <div className="lite-note">当前为便携版：无托盘、无后台驻留、关闭窗口即退出，不写注册表、不开机自启；数据仅保存在便携版所在目录（Data\、下载\）。</div>
        ) : (
          <div className="lite-row">
            <label>启动与驻留</label>
            <label><input type="checkbox" checked={autoStart} onChange={(e) => toggle('autoStart', e.target.checked)} /> 开机自启动</label>
            <label><input type="checkbox" checked={minToTray} onChange={(e) => toggle('minimizeToTray', e.target.checked)} /> 关闭窗口时最小化到托盘</label>
          </div>
        )}

        <div className="lite-row"><label>界面模式</label></div>
        <ModeSelect simple={simple} fullReady={fullReady} busy={modeBusy} progress={modePct} onPick={onPickMode} />
        {modeErr && <div className="err">{modeErr}</div>}

        <div className="lite-row">
          <label>程序更新</label>
          <span>当前 {version || '—'}</span>
          <button className="lite-btn" onClick={onCheckUpdate} disabled={modeBusy}>检查更新</button>
        </div>

        <div className="lite-row">
          <label>缓存</label>
          <span>{fmtSize(cache?.size)}</span>
          <button className="lite-btn" onClick={() => void clearCache()}>清理缓存</button>
        </div>
        <div className="lite-note">缓存目录 {cache?.path || '检测中…'}，包含断点续传分片、语音临时文件、未送达消息、传输记录与运行日志。</div>

        <div className="lite-row">
          <label>其他</label>
          <button className="lite-btn" onClick={() => void resetAll()}>恢复默认设置</button>
        </div>

        <div className="lite-h">关于</div>
        <div className="lite-note">
          安全传输 {version || ''}（{isPortable ? '便携版' : '安装版'}）· 局域网 / 公网点对点加密通信与文件传输 · X25519 握手 + AES-GCM · MIT 协议开源
          <br />
          GitHub：<span className="lite-link" onClick={() => void window.api.openExternal('https://github.com/huzeyou2023-collab/secure-transfer')}>https://github.com/huzeyou2023-collab/secure-transfer</span>
        </div>

        <div className="lite-h">程序维护</div>
        {!repairOpen ? (
          <div className="lite-row">
            <label>防止程序损坏</label>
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
      </div>

      {avatarZoom && avatar && (
        <div className="cd-mask" onClick={() => setAvatarZoom(false)}>
          <div className="cd-card" onClick={(e) => e.stopPropagation()}>
            <div className="cd-title">完整头像</div>
            <img src={avatar} alt="完整头像" style={{ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain' }} />
          </div>
        </div>
      )}
      {cropSrc && <AvatarCropModal src={cropSrc} onCancel={() => setCropSrc('')} onConfirm={(png) => void confirmCrop(png)} />}
    </>
  );
};
