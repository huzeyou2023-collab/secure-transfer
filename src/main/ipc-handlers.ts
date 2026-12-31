import { ipcMain, dialog, BrowserWindow, shell, app, clipboard, nativeImage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { uuidv4 } from './util';
import { PeerManager } from './secure/session';
import { getHaomiRuntimePrefs, haomiVaultSummary, normalizeHaomiRuntimePrefs, rotateOwnBook, setHaomiRuntimePrefs } from './secure/haomi';
import { APP_VERSION, type SendKeyMode } from './index';
import { Strength } from './secure/keys';
import { getNetworkInfo } from './net-info';
import { getAmbientInfo } from './ambient';
import { withPeerAvatars, notifySelfProfileChanged, kickProfileSync, markLocalRenamed } from './profile-sync';

interface SettingsApi {
  isPortable: boolean;
  getSettings: () => {
    autoStart: boolean; minimizeToTray: boolean; appearance: any; sendKey: SendKeyMode;
    encStrength: Strength; textChannel: number; onboardingDone: boolean; haomi?: any;
    darkNoticeOff: boolean;
    hintLevel?: 'off' | 'brief' | 'detailed' | 'full';
  };
  getCryptoInfo: () => { strength: Strength; hasCustomKey: boolean };
  setSettings: (s: Partial<{
    autoStart: boolean; minimizeToTray: boolean; appearance: any; sendKey: SendKeyMode;
    encStrength: Strength; textChannel: number; onboardingDone: boolean; haomi?: any;
    darkNoticeOff: boolean;
    hintLevel?: 'off' | 'brief' | 'detailed' | 'full';
  }>) => any;
  setEncryption: (strength: Strength, password?: string | null, oldPassword?: string) => any;
}

/** 返回给渲染层的设置（不再有本机全局密钥；保留 hasEncSecret=false 兼容旧界面字段） */
function publicSettings(s: ReturnType<SettingsApi['getSettings']>) {
  return { ...s, hasEncSecret: false };
}

/** 渲染层不允许直接改加密字段与界面模式字段（必须走 set-encryption / set-mode，便于界面做二次确认） */
function stripEncryptionFields(s: any): any {
  if (!s || typeof s !== 'object') return {};
  const { encStrength, encSecret, hasEncSecret, simpleMode, modeNotice, ...rest } = s;
  return rest;
}

const manualConnectAt = new Map<string, number>();
const manualAddHostAt: Array<{ host: string; ts: number }> = [];

/** 后台自动重连保持静默：仅手动触发连接后 20 秒窗口内（或已在线前）才向前端暴露 connecting */
export function filterUiContacts<T extends { id?: string; online?: boolean; connecting?: boolean }>(list: T[]): T[] {
  const now = Date.now();
  for (const [k, ts] of manualConnectAt) {
    if (now - ts > 20000) manualConnectAt.delete(k);
  }
  while (manualAddHostAt.length && now - manualAddHostAt[0].ts > 20000) manualAddHostAt.shift();
  return (list || []).map((c) => {
    if (!c.connecting) {
      if (c.online) manualConnectAt.delete(String(c.id || ''));
      return c;
    }
    const host = (c as any).host ? String((c as any).host) : '';
    const byAdd = host && manualAddHostAt.some((a) => a.host === host && now - a.ts < 20000);
    const show = byAdd || !!(c.id && manualConnectAt.has(String(c.id)) && now - manualConnectAt.get(String(c.id))! < 20000);
    return show ? c : { ...c, connecting: false };
  });
}

function normTextChannel(v: unknown): number {
  const n = Number(v);
  const opts = [25, 50, 75, 100];
  if (!Number.isFinite(n)) return 100;
  let best = opts[0];
  for (const o of opts) if (Math.abs(n - o) <= Math.abs(n - best)) best = o;
  return best;
}

function buildHaomiInfo(settingsApi: SettingsApi) {
  const s = settingsApi.getSettings() as any;
  const prefs = normalizeHaomiRuntimePrefs(s.haomi);
  setHaomiRuntimePrefs(prefs);
  const sum = haomiVaultSummary();
  return {
    ...sum,
    prefs: getHaomiRuntimePrefs(),
    textChannel: normTextChannel(s.textChannel),
    tableChars: 128,
    plainPrefix: 'H2P.',
    cipherPrefix: 'H2.',
  };
}

export function registerIpcHandlers(peers: PeerManager, settingsApi: SettingsApi): void {
  for (const ch of ['get-haomi-info', 'set-haomi-prefs', 'haomi-rotate-book']) {
    try { ipcMain.removeHandler(ch); } catch {}
  }
  ipcMain.handle('get-haomi-info', () => buildHaomiInfo(settingsApi));
  ipcMain.handle('set-haomi-prefs', (_e, patch: any) => {
    const prev = ((settingsApi.getSettings() as any).haomi || {});
    const merged = normalizeHaomiRuntimePrefs({ ...prev, ...(patch || {}) });
    setHaomiRuntimePrefs(merged);
    settingsApi.setSettings({ haomi: merged });
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('settings:changed');
    }
    return { ok: true, info: buildHaomiInfo(settingsApi) };
  });
  ipcMain.handle('haomi-rotate-book', () => {
    rotateOwnBook();
    return { ok: true, info: buildHaomiInfo(settingsApi) };
  });

  ipcMain.handle('get-self', () => peers.getSelfInfo());

  ipcMain.handle('get-runtime-info', () => ({
    version: APP_VERSION,
    isPortable: settingsApi.isPortable,
    settings: publicSettings(settingsApi.getSettings()),
  }));

  ipcMain.handle('get-settings', () => publicSettings(settingsApi.getSettings()));

  ipcMain.handle('get-crypto-info', () => settingsApi.getCryptoInfo());

  ipcMain.handle('set-encryption', (_e, strength: Strength, password: string | null, oldPassword?: string) => {
    try {
      const s = settingsApi.setEncryption(strength, password, oldPassword);
      return { success: true, settings: publicSettings(s) };
    } catch (err: any) {
      return { success: false, error: err?.message || '保存失败' };
    }
  });

  // 本机网络信息（固定 IPv6 / 公网 IPv4 / 局域网 IPv4），结果在主进程缓存
  ipcMain.handle('get-network-info', () => getNetworkInfo());

  // 环境光 / 桌面背景采样（物理光影模拟使用）
  ipcMain.handle('get-ambient-info', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    return getAmbientInfo(win);
  });

  // 复制到系统剪贴板（渲染层 navigator.clipboard 在 file:// 下不可靠）
  ipcMain.handle('copy-text', (_e, text: string) => {
    try {
      clipboard.writeText(String(text ?? ''));
      return { success: true };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle('set-settings', (e, s: any) => {
    const pub = publicSettings(settingsApi.setSettings(stripEncryptionFields(s)));
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('settings:changed', pub);
    }
    return pub;
  });

  ipcMain.handle('get-login-item', () => {
    try {
      return app.getLoginItemSettings().openAtLogin;
    } catch {
      return false;
    }
  });

  ipcMain.handle('get-contacts', () => filterUiContacts(withPeerAvatars(peers.getContacts())));

  // 手动连接（聊天页「连接」按钮）：忽略退避，立即握手；只有手动连接才显示「连接中」
  ipcMain.handle('connect-peer', async (_e, id: string) => {
    manualConnectAt.set(String(id), Date.now());
    return peers.connectNow(id);
  });

  ipcMain.handle('add-friend', async (_e, host: string, port: number, key?: string, strength?: Strength) => {
    try {
      manualAddHostAt.push({ host: host.trim(), ts: Date.now() });
      const r = await peers.addFriend(host.trim(), Number(port) || 42815, key, strength);
      return r.ok ? { success: true, pending: !!r.pending } : { success: false, error: r.error || '添加失败' };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('remove-friend', (_e, id: string) => {
    peers.removeFriend(id);
    return { success: true };
  });

  ipcMain.handle('rename-friend', (_e, id: string, name: string) => {
    peers.renameFriend(id, name);
    markLocalRenamed(id, name);
    return { success: true };
  });

  // 聊天页头部强度选择器：设置连接该好友时使用的加密强度（= 对方强度）
  ipcMain.handle('set-contact-enc', (_e, id: string, strength: Strength) => {
    peers.setContactEncStrength(id, strength);
    return { success: true };
  });

  ipcMain.handle('respond-friend-request', (_e, id: string, accepted: boolean, key?: string) => {
    return peers.respondFriendRequest(id, !!accepted, key);
  });

  ipcMain.handle('send-text', (_e, peerId: string, text: string) => {
    try {
      peers.sendText(peerId, text);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('send-file', async (_e, peerId: string, filePath: string, opts?: { kind?: 'voice'; secs?: number }) => {
    try {
      const r = await peers.sendFile(peerId, filePath, opts);
      return { success: r.ok, error: r.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 用系统默认关联程序打开（图片查看器 / 播放器）；系统未配置关联时由系统弹出选择提示
  ipcMain.handle('open-path', async (_e, p: string) => {
    const target = peers.resolveOpenable(String(p || ''));
    if (!target) return { success: false, error: '文件不存在或已被清理' };
    try {
      const err = await shell.openPath(target);
      return err ? { success: false, error: err } : { success: true };
    } catch (e: any) {
      return { success: false, error: e?.message || '无法打开文件' };
    }
  });

  // 媒体文件另存为（下载）
  ipcMain.handle('save-file-as', async (e, p: string) => {
    const target = peers.resolveOpenable(String(p || ''));
    if (!target) return { success: false, error: '文件不存在或已被清理' };
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    if (!win) return { success: false, error: '窗口不可用' };
    const r = await dialog.showSaveDialog(win, {
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), path.basename(target)),
    });
    if (r.canceled || !r.filePath) return { success: false, canceled: true };
    try {
      if (path.resolve(r.filePath) !== path.resolve(target)) fs.copyFileSync(target, r.filePath);
      return { success: true, path: r.filePath };
    } catch (err: any) {
      return { success: false, error: err?.message || '保存失败' };
    }
  });

  ipcMain.handle('mark-read', (_e, peerId: string) => {
    peers.markRead(peerId);
    return { success: true };
  });

  ipcMain.handle('get-history', (_e, peerId: string) => {
    return peers.getHistory(peerId);
  });

  ipcMain.handle('open-downloads', () => {
    shell.openPath(peers.getDownloadsDir());
    return { success: true };
  });

  ipcMain.handle('select-files', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('set-self-profile', (_e, name: string, avatar: string) => {
    peers.setSelfProfile(name || '', avatar || '');
    try {
      const d = (peers as any).discovery;
      if (d && name && name.trim()) d.selfName = name.trim();
    } catch { /* 忽略 */ }
    notifySelfProfileChanged();
    kickProfileSync();
    return { success: true };
  });

  ipcMain.handle('pick-avatar', async () => {
    const win = BrowserWindow.getFocusedWindow();
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'ico', 'avif'] }] });
    if (r.canceled || !r.filePaths.length) return '';
    // 任意图片格式统一转 PNG（最长边压到 512px），避免数据过大拖慢发现广播
    const img = nativeImage.createFromPath(r.filePaths[0]);
    if (img.isEmpty()) return '';
    const s = img.getSize();
    const max = 512;
    const k = s.width > max || s.height > max ? Math.min(max / s.width, max / s.height) : 1;
    const small = k < 1
      ? img.resize({ width: Math.max(1, Math.round(s.width * k)), height: Math.max(1, Math.round(s.height * k)), quality: 'good' })
      : img;
    return 'data:image/png;base64,' + small.toPNG().toString('base64');
  });

  // 视频封面等代理文件：渲染层取帧后写入缓存，返回绝对路径供消息流复用
  ipcMain.handle('save-preview', (_e, id: string, dataUrl: string) => {
    try {
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) return { success: false };
      const name = String(id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'p';
      const out = peers.previewPath(name + '.png');
      fs.writeFileSync(out, Buffer.from(dataUrl.split(',')[1] || '', 'base64'));
      return { success: true, path: out };
    } catch {
      return { success: false };
    }
  });

  // 语音只存缓存不直接发送：返回路径，界面挂到输入框待发区，用户按发送才发
  ipcMain.handle('save-voice', async (_e, _peerId: string, b64: string, _name: string) => {
    try {
      const m = /^data:audio\/(\w+);base64,(.+)$/.exec(b64 || '');
      const ext = m ? m[1] : 'webm';
      const buf = Buffer.from(m ? m[2] : b64, 'base64');
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const fp = peers.voicePath(`voice-${stamp}-${uuidv4().slice(0, 6)}.${ext}`);
      fs.writeFileSync(fp, buf);
      return { success: true, path: fp, size: buf.length };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 统一缓存目录：设置页展示大小与一键清理
  ipcMain.handle('get-cache-info', () => peers.getCacheInfo());

  ipcMain.handle('clear-cache', () => {
    try {
      peers.clearCache();
      return { success: true, ...peers.getCacheInfo() };
    } catch (err: any) {
      return { success: false, error: err?.message || '清理失败' };
    }
  });
}
