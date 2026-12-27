import { app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, shell, Notification, ipcMain, screen } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { DiscoveryService } from './discovery/discovery-service';
import { Store } from './secure/store';
import { PeerManager } from './secure/session';
import { registerIpcHandlers, filterUiContacts } from './ipc-handlers';
import { initProfileSync, withPeerAvatars } from './profile-sync';
import { AiService } from './ai/ai-service';
import { registerAiIpc } from './ai/ipc';
import { DEFAULT_STRENGTH, Strength, normalizeStrength } from './secure/keys';
import { checkUpdate, installUpdate, installFullUi, type UpdateInfo, type Progress } from './updater';
import { scheduledDark, sunTimes, type DaySchedule } from './theme-time';
import { locateByIp } from './geo';

app.setName('安全传输');
app.setAppUserModelId('com.securetransfer.app');
process.title = '安全传输';

// 版本号统一为四位（与 package.json 的 version 一致），前缀小写 v
export const APP_VERSION = (() => {
  try { return 'v' + app.getVersion(); } catch { return 'v7.1.0.5'; }
})();

interface AppearanceSettings {
  background: string;
  intensity: number;
  opacity: number;
  blur: number;
  radius: number;
  accent: string;
  specular: number;
  shadow: number;
  /** 主题模式：light 手动浅色 / dark 手动深色 / system 跟随系统 / time 跟随时间 */
  theme: 'light' | 'dark' | 'system' | 'time';
  dayStart?: string;
  nightStart?: string;
  useSunTimes?: boolean;
  lat?: number | null;
  lon?: number | null;
  geoLabel?: string;
  /** 整体主题：windows 原生材质 / macos 代码模拟 */
  themeStyle?: 'windows' | 'macos';
  /** 兼容旧字段，由 themeStyle 派生 */
  windowControls: 'mac' | 'win';
  /** 最大化时隐藏任务栏 */
  hideTaskbarOnMax: boolean;
}

/** 回车键行为：enter = Enter 发送 / Shift+Enter 换行；shift-enter = 相反 */
export type SendKeyMode = 'enter' | 'shift-enter';

interface PhysicsSettings {
  enabled: boolean;
  lightX: number;
  lightY: number;
  material: 'glass' | 'frost' | 'metal' | 'jelly';
  bounce: number;
  rebound: number;
  ripple: number;
  particles: number;
  viscosity: number;
  gravity: number;
  thickness: number;
  refraction: number;
}

interface AppSettings {
  autoStart: boolean;
  minimizeToTray: boolean;
  appearance: AppearanceSettings;
  physics: PhysicsSettings;
  sendKey: SendKeyMode;
  /** 加密强度（位）：64/128/192/256/512/1024，默认 256 */
  encStrength: Strength;
  /** 文字通道位置：0 = 与文件同一通道，1..100 = 独立加密通道 */
  textChannel: number;
  /** 首次启动简介页是否已跳过 */
  onboardingDone: boolean;
  /** 深色模式纯黑提示：用户勾选「不再提示」后为 true */
  darkNoticeOff: boolean;
  /** 简易模式：true = 原生极简界面（默认）；false = 完整界面（需从资源仓库下载） */
  simpleMode: boolean;
  simpleTheme?: 'light' | 'dark' | 'system' | 'time';
  simpleSchedule?: DaySchedule & { geoLabel?: string };
  /** 切换界面模式后下次启动要展示的一次性提示 */
  modeNotice?: '' | 'simple' | 'full' | 'missing';
  /** 界面功能提示详细程度 */
  hintLevel?: 'off' | 'brief' | 'detailed' | 'full';
}

const DEFAULT_PHYSICS: PhysicsSettings = {
  enabled: false,
  lightX: 0.72,
  lightY: 0.22,
  material: 'glass',
  bounce: 0.55,
  rebound: 0.62,
  ripple: 0.7,
  particles: 26,
  viscosity: 0.35,
  gravity: 1,
  thickness: 0.55,
  refraction: 0.6,
};

const DEFAULT_APPEARANCE: AppearanceSettings = {
  background: '#dce4fa',
  intensity: 82,
  opacity: 1,
  blur: 30,
  radius: 20,
  accent: '#007aff',
  specular: 76,
  shadow: 58,
  theme: 'light',
  dayStart: '07:00',
  nightStart: '19:00',
  useSunTimes: false,
  lat: null,
  lon: null,
  geoLabel: '',
  themeStyle: 'windows',
  windowControls: 'win',
  hideTaskbarOnMax: false,
};

const DEFAULT_SETTINGS: AppSettings = {
  autoStart: false,
  minimizeToTray: false,
  appearance: DEFAULT_APPEARANCE,
  physics: DEFAULT_PHYSICS,
  sendKey: 'enter',
  encStrength: DEFAULT_STRENGTH,
  textChannel: 100,
  onboardingDone: false,
  darkNoticeOff: false,
  // 安装版与便携版默认都是简易模式：原生极简界面，完整界面需在设置里联网下载
  simpleMode: true,
  simpleTheme: 'light',
  simpleSchedule: { dayStart: '07:00', nightStart: '19:00', useSunTimes: false, lat: null, lon: null, geoLabel: '' },
  hintLevel: 'detailed',
};

// 便携版：resources/app 下存在 portable.flag 或由 electron-builder portable 启动器注入环境变量。
// 便携版无托盘、无自启、关窗即退、不写注册表，数据只落在便携版自身目录。
const isPortable = (() => {
  try {
    const candidates = [
      path.join(process.resourcesPath, 'portable.flag'),
      path.join(process.resourcesPath, 'app', 'portable.flag'),
      path.join(__dirname, '..', 'portable.flag'),
      path.join(__dirname, '..', '..', 'portable.flag'),
    ];
    if (process.env.PORTABLE_EXECUTABLE_DIR) return true;
    return candidates.some((f) => { try { return fs.existsSync(f); } catch { return false; } });
  } catch {
    return false;
  }
})();

// 便携版：userData 与下载目录全部重定向到便携版 exe 所在目录，删文件夹即卸载、零残留
if (isPortable) {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
    || path.dirname(process.execPath);
  try {
    const dataDir = path.join(portableDir, 'Data');
    const downloadDir = path.join(portableDir, '下载');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(downloadDir, { recursive: true });
    app.setPath('userData', dataDir);
    app.setPath('downloads', downloadDir);
  } catch { /* 忽略：目录不可写时退回默认路径 */ }
}

/** 重启应用：便携版运行在启动器的临时解压目录里，relaunch 会随启动器退出被清掉，需重新拉起便携 exe */
function relaunchApp(): void {
  closeModeProgress();
  const portableExe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (isPortable && portableExe && fs.existsSync(portableExe)) {
    try {
      spawn(portableExe, process.argv.slice(1), { detached: true, stdio: 'ignore', env: process.env }).unref();
      app.exit(0);
      return;
    } catch { /* 回退 app.relaunch */ }
  }
  app.relaunch();
  app.exit(0);
}

let mainWindow: BrowserWindow | null = null;
let aiWindow: BrowserWindow | null = null;

export function clampOpacityMain(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0.2, n)) : 1;
}

/** 完整界面窗口外框统一参数（主窗口与独立 AI 窗口共用，Windows 嵌入原生三键，macOS 自绘无边框） */
function fullChromeOptions(themeStyle: 'windows' | 'macos', dark: boolean, width: number, height: number, minWidth: number, minHeight: number, opacity: number): Electron.BrowserWindowConstructorOptions {
  const base: Electron.BrowserWindowConstructorOptions = {
    width, height, minWidth, minHeight,
    backgroundColor: '#00000000',
    opacity: clampOpacityMain(opacity),
    roundedCorners: true,
    thickFrame: true,
  };
  if (themeStyle === 'windows') {
    return {
      ...base,
      transparent: true,
      frame: true,
      hasShadow: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#f3f3f3' : '#1b1b1b', height: 48 },
    };
  }
  return { ...base, transparent: true, frame: false, hasShadow: false };
}

/** 独立 AI 聊天窗口：加载完整版 AI 界面（优先用户完整 UI 资源，缺省回退安装包内置完整资源） */
function openAiChatWindow(): BrowserWindow {
  if (aiWindow && !aiWindow.isDestroyed()) {
    if (aiWindow.isMinimized()) aiWindow.restore();
    aiWindow.show();
    aiWindow.focus();
    return aiWindow;
  }
  const s = readSettings();
  const dark = resolveThemeMain(s.appearance.theme, s.appearance) === 'dark';
  const w = new BrowserWindow({
    ...fullChromeOptions(s.appearance.themeStyle === 'macos' ? 'macos' : 'windows', dark, 780, 840, 560, 480, s.appearance.opacity),
    title: 'AI 助手 - 安全传输',
    icon: iconPathForMode(false),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  aiWindow = w;
  w.on('closed', () => { if (aiWindow === w) aiWindow = null; });
  w.on('maximize', () => w.webContents.send('window:state', true));
  w.on('unmaximize', () => w.webContents.send('window:state', false));
  w.on('enter-full-screen', () => w.webContents.send('window:state', true));
  w.on('leave-full-screen', () => w.webContents.send('window:state', false));
  w.webContents.on('before-input-event', (_e, input) => {
    if (w.isDestroyed() || !w.isFullScreen()) return;
    if (input.key === 'Escape' || input.key === 'F11') w.setFullScreen(false);
  });
  w.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  if (process.env.NODE_ENV === 'development') {
    void w.loadURL('http://localhost:5173/#ai');
  } else {
    const userFull = path.join(fullUiDir(), 'index.html');
    const bundledFull = path.join(__dirname, '../renderer-full/index.html');
    const target = (fullUiReady() && fs.existsSync(userFull)) ? userFull : bundledFull;
    void w.loadFile(target, { hash: 'ai' });
  }
  return w;
}
let tray: Tray | null = null;
let peers: PeerManager;
let store: Store;
let isQuitting = false;

/** 最近一次更新检测结果 / 已通知过的版本（同一版本只弹一次） */
let lastUpdate: UpdateInfo | null = null;
let notifiedVersion = '';
/** 首次启动是否待选择界面模式 / 完整界面自动恢复状态 */
let modeChoicePending = false;
let restoreState: { on: boolean; error: string } = { on: false, error: '' };
let downloadCtl: AbortController | null = null;
let fullUiCtl: AbortController | null = null;
let modeSwitching = false;

// 独立原生进度窗：放在主窗口旁边，覆盖下载、清理和重启阶段。
interface ModeProgressView { title: string; detail: string; percent: number; done: boolean; error: boolean }
let modeProgressWin: BrowserWindow | null = null;
let modeProgressState: ModeProgressView = { title: '', detail: '', percent: 0, done: false, error: false };
let modeProgressReady = false;
let modeProgressCloseTimer: NodeJS.Timeout | null = null;

const defaultIconPath = () => path.join(__dirname, '../../resources/icon.png');
const liteIconPath = (dark = false) => path.join(__dirname, '../../resources', dark ? 'icon-lite-dark.png' : 'icon-lite-light.png');
const runtimeIconFile = () => path.join(app.getPath('userData'), 'app-icon.png');
const fullIconFile = () => path.join(app.getPath('userData'), 'app-icon-full.png');
const runtimeIcoFile = () => path.join(app.getPath('userData'), 'app-icon.ico');
const iconStateFile = () => path.join(app.getPath('userData'), 'icon-state.json');
function savedIconMode(): 'lite' | 'full' | '' {
  try {
    const v = JSON.parse(fs.readFileSync(iconStateFile(), 'utf-8'));
    return v.mode === 'lite' || v.mode === 'full' ? v.mode : '';
  } catch { return ''; }
}
function runtimeIconPath() {
  try { return fs.existsSync(runtimeIconFile()) ? runtimeIconFile() : defaultIconPath(); }
  catch { return defaultIconPath(); }
}
function liteIconForSettings() {
  try {
    const s = readSettings();
    return liteIconPath(resolveThemeMain(s.simpleTheme || 'light', s.simpleSchedule) === 'dark');
  } catch { return liteIconPath(false); }
}
function iconPathForMode(simple: boolean) {
  if (simple) return liteIconForSettings();
  try {
    if (fs.existsSync(fullIconFile())) return fullIconFile();
    if (savedIconMode() === 'full' && fs.existsSync(runtimeIconFile())) return runtimeIconFile();
  } catch { /* 忽略 */ }
  return defaultIconPath();
}
function startupIconPath() {
  try {
    const s = readSettings();
    return iconPathForMode(s.simpleMode !== false || !fullUiReady());
  } catch { return defaultIconPath(); }
}
function iconDataUrl(file: string) {
  try { return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`; }
  catch { return ''; }
}
function shortcutDirs(): string[] {
  const dirs = new Set<string>();
  const add = (p: string | undefined) => { if (p) dirs.add(p); };
  try { add(app.getPath('desktop')); } catch { /* 忽略 */ }
  try { const od = path.join(os.homedir(), 'OneDrive', 'Desktop'); if (fs.existsSync(od)) add(od); } catch { /* 忽略 */ }
  try { add(path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')); } catch { /* 忽略 */ }
  try { add(path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar')); } catch { /* 忽略 */ }
  const pub = process.env.PUBLIC || 'C:\\Users\\Public';
  add(path.join(pub, 'Desktop'));
  add(path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  return [...dirs];
}
function syncShortcutIcons(iconFile: string): boolean {
  if (!iconFile || !fs.existsSync(iconFile)) return false;
  let changed = false;
  for (const dir of shortcutDirs()) {
    let files: string[] = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.toLowerCase().endsWith('.lnk')) continue;
      const p = path.join(dir, f);
      try {
        const existing = shell.readShortcutLink(p);
        const target = path.basename(String(existing?.target || '').toLowerCase());
        if (!existing?.target || (target !== 'securetransfer.exe' && target !== '安全传输.exe')) continue;
        shell.writeShortcutLink(p, 'replace', {
          target: existing.target,
          args: existing.args || '',
          cwd: existing.cwd || '',
          description: existing.description || '安全传输',
          icon: iconFile,
          iconIndex: 0,
          appUserModelId: (existing as any).appUserModelId || 'com.securetransfer.app',
        });
        changed = true;
      } catch { /* 单个快捷方式失败不影响整体 */ }
    }
  }
  if (changed) refreshShellIcons();
  return changed;
}
function writeRuntimeIcon(pngBuf: Buffer, mode: 'lite' | 'full'): { ico: string; icoOk: boolean } {
  fs.writeFileSync(runtimeIconFile(), pngBuf);
  let icoOk = false;
  try { fs.writeFileSync(runtimeIcoFile(), pngToIco(pngBuf)); icoOk = true; } catch { /* 忽略 */ }
  fs.writeFileSync(iconStateFile(), JSON.stringify({ mode }));
  return { ico: runtimeIcoFile(), icoOk };
}
function syncStartupIconCache(): void {
  try {
    const simple = readSettings().simpleMode !== false || !fullUiReady();
    const source = startupIconPath();
    const png = fs.readFileSync(source);
    const currentMode = savedIconMode();
    const same = currentMode === (simple ? 'lite' : 'full') && fs.existsSync(runtimeIconFile()) && fs.readFileSync(runtimeIconFile()).equals(png);
    if (!same) writeRuntimeIcon(png, simple ? 'lite' : 'full');
    const ico = runtimeIcoFile();
    if (fs.existsSync(ico)) syncShortcutIcons(ico);
  } catch { /* 忽略 */ }
}
function refreshTrayIcon(): void {
  if (!tray) return;
  const img = nativeImage.createFromPath(iconPathForMode(readSettings().simpleMode !== false || !fullUiReady()));
  if (!img.isEmpty()) tray.setImage(img.resize({ width: 16, height: 16, quality: 'best' }));
}

function closeModeProgress() {
  if (modeProgressCloseTimer) clearTimeout(modeProgressCloseTimer);
  modeProgressCloseTimer = null;
  const w = modeProgressWin;
  modeProgressWin = null;
  modeProgressReady = false;
  if (w && !w.isDestroyed()) w.destroy();
}

function renderModeProgress() {
  const w = modeProgressWin;
  if (!w || w.isDestroyed() || !modeProgressReady) return;
  const s = JSON.stringify(modeProgressState);
  void w.webContents.executeJavaScript(`(()=>{const s=${s};
    document.getElementById('mode-stage').textContent=s.title;
    document.getElementById('mode-detail').textContent=s.detail;
    const bar=document.getElementById('mode-bar');bar.style.width=s.percent+'%';bar.style.background=s.error?'#dc2626':'var(--accent)';
  })()`).catch(() => {});
}

function updateModeProgress(patch: Partial<ModeProgressView>) {
  modeProgressState = { ...modeProgressState, ...patch };
  renderModeProgress();
}

function showModeProgress(simple: boolean, detail: string) {
  closeModeProgress();
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const display = screen.getDisplayMatching(parent?.getBounds() || screen.getPrimaryDisplay().bounds);
  const area = display.workArea;
  const pb = parent?.getBounds();
  const width = 360, height = 190;
  let x = pb ? pb.x + pb.width + 14 : area.x + Math.round((area.width - width) / 2);
  if (x + width > area.x + area.width && pb) x = pb.x - width - 14;
  if (x < area.x) x = area.x + Math.round((area.width - width) / 2);
  const y = pb ? Math.max(area.y, Math.min(pb.y + 72, area.y + area.height - height)) : area.y + Math.round((area.height - height) / 2);
  const s = readSettings();
  const a = s.appearance || DEFAULT_SETTINGS.appearance;
  const dark = simple
    ? resolveThemeMain(s.simpleTheme || 'light', s.simpleSchedule) === 'dark'
    : resolveThemeMain(a.theme) === 'dark';
  const accent = simple ? '#0078d7' : (/^#[0-9a-fA-F]{6}$/.test(a.accent) ? a.accent : '#3b82f6');
  const markPath = iconPathForMode(simple);
  const w = new BrowserWindow({
    width, height, x, y, parent, title: '正在切换界面', show: false,
    resizable: false, minimizable: false, maximizable: false, closable: false,
    alwaysOnTop: true, skipTaskbar: true, autoHideMenuBar: true, icon: markPath,
    backgroundColor: dark ? '#111318' : '#f5f7fb',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  modeProgressWin = w;
  modeProgressState = { title: `切换到${simple ? '简易' : '完整'}模式`, detail, percent: 0, done: false, error: false };
  w.once('ready-to-show', () => { if (!w.isDestroyed()) w.show(); });
  w.on('closed', () => { if (modeProgressWin === w) { modeProgressWin = null; modeProgressReady = false; } });
  w.webContents.once('did-finish-load', () => { if (modeProgressWin === w) { modeProgressReady = true; renderModeProgress(); } });
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="color-scheme" content="${dark ? 'dark' : 'light'}"><style>
    :root{--accent:${accent}}*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:${dark ? '#111318' : '#f5f7fb'};color:${dark ? '#f3f4f6' : '#20242c'};padding:22px;user-select:none}
    main{display:flex;gap:14px;align-items:center}#mode-mark{display:block;width:38px;height:38px;object-fit:contain}#mode-stage{font-size:16px;font-weight:650}#mode-detail{margin-top:8px;font-size:12px;line-height:1.5;color:${dark ? '#aeb4c0' : '#667085'};min-height:36px}
    #mode-track{height:6px;margin-top:18px;border-radius:9px;background:${dark ? '#30343d' : '#dfe4ec'};overflow:hidden}#mode-bar{height:100%;width:0;background:var(--accent);transition:width .18s ease}footer{margin-top:12px;font-size:11px;color:${dark ? '#8e95a3' : '#8a94a6'}}</style></head><body>
    <main><img id="mode-mark" src="${iconDataUrl(markPath)}" alt=""><div><div id="mode-stage"></div><div id="mode-detail"></div></div></main><div id="mode-track"><div id="mode-bar"></div></div><footer>切换期间请勿重复操作，完成后会自动重新启动。</footer></body></html>`;
  void w.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`).catch(() => { if (modeProgressWin === w) closeModeProgress(); });
}

function completeModeProgress(detail: string) { updateModeProgress({ detail, percent: 100, done: true }); }

function failModeProgress(detail: string) {
  updateModeProgress({ title: '切换未完成', detail, error: true });
  const w = modeProgressWin;
  modeProgressCloseTimer = setTimeout(() => { if (modeProgressWin === w) closeModeProgress(); }, 2400);
}

function publishModeDownload(p: Progress) {
  sendToRenderer('mode:progress', p);
  updateModeProgress({ percent: p.percent, detail: `正在下载完整界面资源… ${p.percent}%` });
}

/** 后台自动补下完整界面资源包：成功后自动重启回完整界面，失败保留简易界面并提示可重试 */
function startFullUiRestore(): void {
  if (modeSwitching || restoreState.on) return;
  modeSwitching = true;
  restoreState = { on: true, error: '' };
  const ctl = new AbortController();
  fullUiCtl = ctl;
  showModeProgress(false, '正在准备恢复完整界面资源…');
  installFullUi(fullUiDir(), app.getVersion(), publishModeDownload, ctl.signal)
    .then(() => {
      restoreState = { on: false, error: '' };
      completeModeProgress('完整界面已就绪，正在重新启动…');
      setTimeout(relaunchApp, 650);
    })
    .catch((e: any) => {
      modeSwitching = false;
      restoreState = { on: false, error: ctl.signal.aborted ? '' : (e?.message || '下载失败') };
      if (ctl.signal.aborted) closeModeProgress();
      else {
        failModeProgress(restoreState.error);
        sendToRenderer('restore:error', restoreState.error);
      }
    })
    .finally(() => { if (fullUiCtl === ctl) fullUiCtl = null; });
}

// 简易模式：关闭 GPU 硬件加速，软件渲染更省电、占用更低（必须在 ready 之前调用）
(() => {
  let simple = true;
  try {
    const raw = fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf-8').replace(/^\uFEFF/, '');
    simple = JSON.parse(raw).simpleMode !== false;
  } catch { /* 首次启动无配置文件：按默认简易模式 */ }
  if (simple) {
    try { app.disableHardwareAcceleration(); } catch { /* 忽略 */ }
  }
})();

/** 完整界面资源目录（放在 userData，可被用户态直接删除） */
const fullUiDir = (): string => path.join(app.getPath('userData'), 'full-ui');

function fullUiReady(): boolean {
  try {
    const dir = fullUiDir();
    if (!fs.existsSync(path.join(dir, 'index.html'))) return false;
    const v = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf-8'));
    return String(v.version || '').replace(/^v/i, '') === app.getVersion().replace(/^v/i, '');
  } catch {
    return false;
  }
}

function sendToRenderer(channel: string, payload?: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

/** 手动最大化：透明无边框窗口原生 maximize 会盖住自动隐藏任务栏，改用「贴合工作区」代替 */
let manualMaxBounds: Electron.Rectangle | null = null;
let topBeforeMax = false;
const suspendTopOnMax = () => {
  const w = mainWindow;
  if (!w || w.isDestroyed()) return;
  topBeforeMax = w.isAlwaysOnTop();
  if (topBeforeMax) {
    w.setAlwaysOnTop(false);
    w.webContents.send('window:top', false);
  }
};
const restoreTopAfterMax = () => {
  const w = mainWindow;
  if (!w || w.isDestroyed()) return;
  if (topBeforeMax) {
    w.setAlwaysOnTop(true);
    w.webContents.send('window:top', true);
    topBeforeMax = false;
  }
};

/** 主进程侧主题解析（与渲染层一致：time 在 19:00–07:00 使用深色） */
function resolveThemeMain(mode: 'light' | 'dark' | 'system' | 'time', schedule?: DaySchedule): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (mode === 'time') return scheduledDark(new Date(), schedule) ? 'dark' : 'light';
  try { return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'; } catch { return 'light'; }
}

/** 重建主窗口（窗口控制键切换时用）：保留位置 / 最大化 / 全屏 / 可见状态 */
let rebuildTimer: NodeJS.Timeout | null = null;
function rebuildWindow(): void {
  if (rebuildTimer) return;
  rebuildTimer = setTimeout(async () => {
    rebuildTimer = null;
    const w = mainWindow;
    if (!w || w.isDestroyed()) return;
    const bounds = w.getBounds();
    const wasMax = w.isMaximized();
    const wasFull = w.isFullScreen();
    const wasVisible = w.isVisible();
    try {
      const nw = await createWindow();
      if (wasMax) nw.maximize();
      else if (wasFull) nw.setFullScreen(true);
      else nw.setBounds(bounds);
      if (wasVisible) nw.show();
      w.destroy();
      if (aiWindow && !aiWindow.isDestroyed()) {
        const ab = aiWindow.getBounds();
        const aiMax = aiWindow.isMaximized();
        aiWindow.destroy();
        const na = openAiChatWindow();
        if (aiMax) na.maximize(); else na.setBounds(ab);
      }
    } catch (e) {
      const failed = mainWindow;
      if (failed && failed !== w && !failed.isDestroyed()) failed.destroy();
      mainWindow = w;
      if (wasVisible && !w.isDestroyed()) w.show();
      console.error('主题窗口重建失败', e);
    }
  }, 80);
}

function readSettings(): AppSettings {
  const merged = { ...DEFAULT_SETTINGS, ...store.readJson<Partial<AppSettings>>('settings.json', {}) };
  // 外观 / 物理引擎深合并：旧 settings.json 缺新字段时补默认值
  merged.appearance = { ...DEFAULT_APPEARANCE, ...(merged.appearance || {}) };
  merged.appearance.themeStyle = merged.appearance.themeStyle === 'macos' ? 'macos' : 'windows';
  merged.appearance.windowControls = merged.appearance.themeStyle === 'macos' ? 'mac' : 'win';
  merged.appearance.opacity = clampOpacityMain(merged.appearance.opacity);
  merged.appearance.useSunTimes = !!merged.appearance.useSunTimes;
  merged.physics = { ...DEFAULT_PHYSICS, ...(merged.physics || {}) };
  merged.simpleTheme = ['dark', 'system', 'time'].includes(merged.simpleTheme as string) ? merged.simpleTheme : 'light';
  merged.simpleSchedule = { ...DEFAULT_SETTINGS.simpleSchedule, ...(merged.simpleSchedule || {}) };
  // 旧版本机全局密钥已废弃，读取时直接丢弃
  delete (merged as any).encSecret;
  if (!['off', 'brief', 'detailed', 'full'].includes(String(merged.hintLevel))) merged.hintLevel = 'detailed';
  return merged;
}

function writeSettings(s: AppSettings): void {
  store.writeJson('settings.json', s);
}

function applyAutoStart(on: boolean): void {
  // 便携版绝不触碰注册表（连删除 Run 键都不做）
  if (isPortable) return;
  app.setLoginItemSettings({ openAtLogin: on });
}

function applySimpleNativeTheme(): void {
  const s = readSettings();
  if (s.simpleMode === false) return;
  const theme = resolveThemeMain(s.simpleTheme || 'light', s.simpleSchedule);
  nativeTheme.themeSource = theme;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(theme === 'dark' ? '#000000' : '#ffffff');
  }
}

async function createWindow(): Promise<BrowserWindow> {
  const settings = readSettings();
  // 简易模式：Windows 原生边框 + 不透明纯色底 + 无阴影无圆角，界面全部由原生风格控件构成
  const simple = settings.simpleMode !== false || !fullUiReady();
  if (simple) {
    const simpleTheme = resolveThemeMain(settings.simpleTheme || 'light', settings.simpleSchedule);
    nativeTheme.themeSource = simpleTheme;
    mainWindow = new BrowserWindow({
      show: false,
      width: 1000,
      height: 660,
      minWidth: 760,
      minHeight: 500,
      title: '安全传输',
      icon: liteIconPath(simpleTheme === 'dark'),
      transparent: false,
      frame: true,
      backgroundColor: simpleTheme === 'dark' ? '#000000' : '#ffffff',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (process.env.NODE_ENV === 'development') {
      await mainWindow.loadURL('http://localhost:5173/lite.html');
    } else {
      await mainWindow.loadFile(path.join(__dirname, '../renderer-lite/lite.html'));
    }
  } else {
    const themeStyle = settings.appearance.themeStyle;
    const dark = resolveThemeMain(settings.appearance.theme, settings.appearance) === 'dark';
    nativeTheme.themeSource = dark ? 'dark' : 'light';
    const common = {
      show: false,
      title: '安全传输',
      icon: startupIconPath(),
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    } as const;

    if (process.platform === 'darwin') {
      // macOS 使用原生红绿灯（hiddenInset），保留原生圆角/全屏行为，不自绘重叠三键
      mainWindow = new BrowserWindow({
        ...common,
        width: 1168,
        height: 828,
        minWidth: 800,
        minHeight: 580,
        transparent: false,
        frame: true,
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 14, y: 17 },
        backgroundColor: dark ? '#000000' : '#f5f7fb',
        opacity: settings.appearance.opacity,
        hasShadow: true,
        roundedCorners: true,
      });
    } else {
      mainWindow = new BrowserWindow({
        ...common,
        ...fullChromeOptions(themeStyle === 'macos' ? 'macos' : 'windows', dark, themeStyle === 'windows' ? 1124 : 1168, themeStyle === 'windows' ? 784 : 828, 800, 580, settings.appearance.opacity),
      });
    }

    if (process.env.NODE_ENV === 'development') {
      await mainWindow.loadURL('http://localhost:5173');
    } else {
      await mainWindow.loadFile(path.join(fullUiDir(), 'index.html'));
    }
  }

  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  // 全屏（隐藏任务栏）逃生通道：Esc / F11 随时退出全屏，杜绝「进得去出不来」
  mainWindow.webContents.on('before-input-event', (_e, input) => {
    const win = mainWindow;
    if (!win || win.isDestroyed() || !win.isFullScreen()) return;
    const k = input.key;
    if (k === 'Escape' || k === 'F11') {
      win.setFullScreen(false);
      if (win.isMaximized()) win.unmaximize();
    }
  });

  ipcMain.removeHandler('window-action');
  ipcMain.handle('window-action', (e, action: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return { success: false };
    if (action === 'minimize') {
      win.minimize();
    } else if (action === 'close') {
      win.close();
    } else if (action === 'maximize') {
      // 绿色按钮 / 系统三键 = 最大化 / 还原。
      // 「最大化时隐藏任务栏」走全屏；否则用「贴合工作区」代替原生 maximize，
      // 避免透明无边框窗口最大化后盖住自动隐藏任务栏、导致任务栏唤不出来。
      const hide = !!readSettings().appearance.hideTaskbarOnMax;
      if (win.isFullScreen()) {
        win.setFullScreen(false);
        if (manualMaxBounds) { win.setBounds(manualMaxBounds); manualMaxBounds = null; }
        else if (win.isMaximized()) win.unmaximize();
      } else if (manualMaxBounds) {
        win.setBounds(manualMaxBounds);
        manualMaxBounds = null;
        restoreTopAfterMax();
        win.webContents.send('window:state', false);
      } else if (win.isMaximized()) {
        win.unmaximize();
      } else if (hide) {
        win.setFullScreen(true);
      } else {
        win.maximize();
      }
    } else if (action === 'toggle-always-on-top') {
      const next = !win.isAlwaysOnTop();
      win.setAlwaysOnTop(next);
      return { success: true, alwaysOnTop: next };
    }
    return { success: true };
  });

  const setThemeStyle = (style: 'windows' | 'macos') => {
    const s = readSettings();
    if (s.appearance.themeStyle === style) return { success: true };
    s.appearance.themeStyle = style;
    s.appearance.windowControls = style === 'windows' ? 'win' : 'mac';
    writeSettings(s);
    rebuildWindow();
    return { success: true };
  };
  ipcMain.removeHandler('set-theme-style');
  ipcMain.handle('set-theme-style', (_e, style: 'windows' | 'macos') => {
    if (style !== 'windows' && style !== 'macos') return { success: false };
    return setThemeStyle(style);
  });
  ipcMain.removeHandler('set-window-controls');
  ipcMain.handle('set-window-controls', (_e, mode: 'mac' | 'win') => {
    if (mode !== 'mac' && mode !== 'win') return { success: false };
    return setThemeStyle(mode === 'win' ? 'windows' : 'macos');
  });
  // 模式切换「立即重启」：真正重启（relaunch 保留参数与便携版形态），不能只关窗口
  ipcMain.removeHandler('app-restart');
  ipcMain.handle('app-restart', () => {
    relaunchApp();
    return { success: true };
  });
  ipcMain.removeHandler('set-app-icon');
  ipcMain.handle('set-app-icon', (_e, dataUrl: string) => {
    try {
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) return { success: false };
      const img = nativeImage.createFromDataURL(dataUrl);
      if (img.isEmpty()) return { success: false };
      const simple = readSettings().simpleMode !== false || !fullUiReady();
      const win = mainWindow;
      if (win && !win.isDestroyed()) win.setIcon(img);
      if (tray) tray.setImage(img.resize({ width: 16, height: 16, quality: 'best' }));
      const png = img.toPNG();
      const { ico, icoOk } = writeRuntimeIcon(png, simple ? 'lite' : 'full');
      if (!simple) fs.writeFileSync(fullIconFile(), png);
      syncShortcutIcons(icoOk ? ico : runtimeIconFile());
      if (modeProgressWin && !modeProgressWin.isDestroyed()) {
        modeProgressWin.setIcon(img);
        const url = `data:image/png;base64,${png.toString('base64')}`;
        void modeProgressWin.webContents.executeJavaScript(`(()=>{const m=document.getElementById('mode-mark');if(m)m.src=${JSON.stringify(url)};})()`).catch(() => {});
      }
      return { success: true };
    } catch {
      return { success: false };
    }
  });

  ipcMain.removeHandler('set-titlebar-theme');
  ipcMain.handle('set-titlebar-theme', (_e, theme: 'light' | 'dark') => {
    nativeTheme.themeSource = theme === 'dark' ? 'dark' : 'light';
    const s = readSettings();
    if (s.simpleMode === false && s.appearance.themeStyle === 'windows' && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setTitleBarOverlay?.({
          color: '#00000000',
          symbolColor: theme === 'dark' ? '#f3f3f3' : '#1b1b1b',
          height: 48,
        });
      } catch { /* 完整界面恢复期间，简易窗口未启用标题栏覆盖层 */ }
    }
    if (aiWindow && !aiWindow.isDestroyed() && s.appearance.themeStyle === 'windows') {
      try {
        aiWindow.setTitleBarOverlay?.({ color: '#00000000', symbolColor: theme === 'dark' ? '#f3f3f3' : '#1b1b1b', height: 48 });
      } catch { /* 忽略 */ }
    }
    return { success: true };
  });

  ipcMain.removeHandler('set-window-opacity');
  ipcMain.handle('set-window-opacity', (e, opacity: number) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const value = Number(opacity);
    if (!win || win.isDestroyed() || !Number.isFinite(value)) return { success: false };
    const next = Math.min(1, Math.max(0.2, value));
    try {
      for (const t of new Set([win, mainWindow, aiWindow].filter((x): x is BrowserWindow => !!x && !x.isDestroyed()))) {
        try { t.setOpacity(next); } catch { /* 忽略单窗失败 */ }
      }
      return { success: true, opacity: win.getOpacity() };
    } catch {
      return { success: false };
    }
  });

  // ── mac 模式自绘缩放手柄：渲染层拖动 → 主进程按屏幕光标差值改窗口大小 ──
  type ResizeEdge = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
  let resizeCtx: { edge: ResizeEdge; sx: number; sy: number; bounds: Electron.Rectangle } | null = null;
  let resizeTimer: NodeJS.Timeout | null = null;
  const endResize = () => {
    resizeCtx = null;
    if (resizeTimer) { clearInterval(resizeTimer); resizeTimer = null; }
  };
  ipcMain.removeHandler('window-resize-start');
  ipcMain.handle('window-resize-start', (e, edge: ResizeEdge) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isFullScreen() || win.isMaximized()) return { success: false };
    const p = screen.getCursorScreenPoint();
    resizeCtx = { edge, sx: p.x, sy: p.y, bounds: win.getBounds() };
    if (resizeTimer) clearInterval(resizeTimer);
    resizeTimer = setInterval(() => {
      if (!resizeCtx || !win || win.isDestroyed()) { endResize(); return; }
      const c = screen.getCursorScreenPoint();
      const dx = c.x - resizeCtx.sx;
      const dy = c.y - resizeCtx.sy;
      const b = resizeCtx.bounds;
      const [mw, mh] = win.getMinimumSize();
      const minW = mw || 560, minH = mh || 480;
      let { x, y, width, height } = b;
      if (resizeCtx.edge.includes('e')) width = Math.max(minW, b.width + dx);
      if (resizeCtx.edge.includes('s')) height = Math.max(minH, b.height + dy);
      if (resizeCtx.edge.includes('w')) { width = Math.max(minW, b.width - dx); x = b.x + (b.width - width); }
      if (resizeCtx.edge.includes('n')) { height = Math.max(minH, b.height - dy); y = b.y + (b.height - height); }
      win.setBounds({ x, y, width, height }, false);
    }, 16);
    return { success: true };
  });
  ipcMain.removeHandler('window-resize-end');
  ipcMain.handle('window-resize-end', () => { endResize(); return { success: true }; });

  // 传输中心：断点续传与进行中传输的快照
  ipcMain.removeHandler('get-transfers');
  ipcMain.handle('get-transfers', () => peers.listTransfers());

  // 最大化 / 还原状态同步给渲染层；置顶的临时解除/恢复由模块级 suspendTopOnMax / restoreTopAfterMax 处理
  mainWindow.on('maximize', () => { suspendTopOnMax(); mainWindow?.webContents.send('window:state', true); });
  mainWindow.on('unmaximize', () => { restoreTopAfterMax(); mainWindow?.webContents.send('window:state', false); });
  mainWindow.on('move', () => {
    const win = mainWindow;
    if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen() || manualMaxBounds) return;
    if (readSettings().appearance.themeStyle !== 'macos') return;
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    if (cursor.y <= area.y + 2 && cursor.x >= area.x && cursor.x <= area.x + area.width) win.maximize();
  });
  // 全屏（最大化隐藏任务栏）同样按「最大化」布局处理
  mainWindow.on('enter-full-screen', () => { suspendTopOnMax(); mainWindow?.webContents.send('window:state', true); });
  mainWindow.on('leave-full-screen', () => { restoreTopAfterMax(); mainWindow?.webContents.send('window:state', false); });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    // 便携版：直接退出；安装版：仅当设置“关闭最小化到托盘”开启时才驻留
    const minimize = !isPortable && readSettings().minimizeToTray;
    if (!isQuitting && minimize) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    // 清理缩放手柄轮询等（若在关窗时仍挂起）
  });

  return mainWindow;
}

function createTray(): void {
  const s = readSettings();
  const iconPath = iconPathForMode(s.simpleMode !== false || !fullUiReady());
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon.resize({ width: 16, height: 16, quality: 'best' }));
  tray.setToolTip('安全传输');

  const menu = Menu.buildFromTemplate([
    { label: '打开安全传输', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus(); });
}

function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on('click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  n.show();
}

/** 更新检测：启动后首次 + 定时 + 手动；自动检测时同一版本只主动弹一次 */
async function doCheckUpdate(manual: boolean): Promise<UpdateInfo> {
  const info = await checkUpdate(isPortable);
  lastUpdate = info;
  if (!manual && info.hasUpdate && info.latest !== notifiedVersion) {
    notifiedVersion = info.latest;
    sendToRenderer('update:available', info);
    if (!mainWindow || !mainWindow.isVisible()) notify('发现新版本', `v${info.latest} 可用，打开安全传输即可更新`);
  }
  return info;
}

async function bootstrap(): Promise<void> {
  store = new Store();
  syncStartupIconCache();
  const discovery = new DiscoveryService();
  peers = new PeerManager(store, discovery);

  const ai = new AiService(store, peers, {
    version: APP_VERSION,
    isPortable,
    simpleMode: () => readSettings().simpleMode !== false,
    notify: (title, body) => notify(title, body),
  });
  registerAiIpc(ai);
  ai.bindWindows(
    () => [mainWindow, aiWindow].filter((w): w is BrowserWindow => !!w && !w.isDestroyed()),
    () => { openAiChatWindow(); },
  );
  ipcMain.handle('contact-meta:get', () => ai.getContactMeta());
  ipcMain.handle('contact-meta:set-item', (_e, id: string, patch: any) => ai.setContactMetaItem(String(id || ''), patch || {}));
  ipcMain.handle('contact-meta:set-prefs', (_e, prefs: any) => ai.setPinSeparator(prefs || {}));

  registerIpcHandlers(peers, {
    isPortable,
    getSettings: readSettings,
    getCryptoInfo: () => peers.getCryptoInfo(),
    setSettings: (s: Partial<AppSettings>) => {
      const prev = readSettings();
      const next = { ...prev, ...s };
      writeSettings(next);
      if (s.simpleTheme || s.simpleSchedule || s.simpleMode !== undefined) applySimpleNativeTheme();
      applyAutoStart(next.autoStart);
      // 托盘按需创建/销毁
      if (next.minimizeToTray && !isPortable && !tray) createTray();
      if (!next.minimizeToTray && tray) { tray.destroy(); tray = null; }
      // 加密配置变化：立即用于后续所有连接（已建立的会话保持原密钥，重连后生效）
      if (next.encStrength !== prev.encStrength) {
        peers.setCryptoConfig({ strength: next.encStrength });
      }
      if (next.textChannel !== prev.textChannel) peers.setTextChannel(next.textChannel);
      return next;
    },
    /** 设置全局加密强度（连接密钥在添加好友时按好友关系设置） */
    setEncryption: (strength: Strength) => {
      const next: AppSettings = { ...readSettings(), encStrength: normalizeStrength(strength) };
      writeSettings(next);
      peers.setCryptoConfig({ strength: next.encStrength });
      return next;
    },
  });

  peers.on('contacts', (list) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('contacts:updated', filterUiContacts(withPeerAvatars(list)));
    }
  });
  initProfileSync(peers, store, () => {
    try { (peers as any).emitContacts?.(); } catch { /* 忽略 */ }
  });
  peers.on('chat', (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('chat:message', msg);
      if (!mainWindow.isVisible()) {
        notify('收到新消息', `${msg.name || '好友'}：${msg.text.slice(0, 60)}`);
      }
    }
  });
  peers.on('chat-status', (s) => {
    mainWindow?.webContents.send('chat:status', s);
  });
  peers.on('friendreq', (req) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('friend:request', req);
    }
    notify('好友申请', req.keyRequired ? `${req.name} 请求添加你为好友（需输入连接密钥）` : `${req.name} 请求添加你为好友`);
  });
  peers.on('friendaccept', (info) => {
    mainWindow?.webContents.send('friend:accepted', info);
    notify('好友申请通过', `${info.name} 同意了你的好友申请`);
  });
  peers.on('frienddeny', (info) => {
    mainWindow?.webContents.send('friend:denied', info);
    notify('好友申请被拒绝', `${info.name} 拒绝了你的好友申请`);
  });
  peers.on('file', (p) => {
    mainWindow?.webContents.send('file:progress', p);
  });
  peers.on('secwarn', (w) => {
    mainWindow?.webContents.send('security:warn', w);
    notify('安全警告', `与 ${w.name} 的身份校验失败，连接已拒绝`);
  });

  // 先应用一次加密配置，保证后续入站/外连使用正确的强度
  peers.setCryptoConfig({ strength: readSettings().encStrength });
  peers.setTextChannel(readSettings().textChannel);
  peers.start();

  // 安装版：按设置决定是否启用托盘；便携版：永不创建托盘
  if (!isPortable && readSettings().minimizeToTray) createTray();
  applyAutoStart(readSettings().autoStart);

  // 完整界面缺失时保留用户模式选择：窗口先以简易界面打开，后台自动补下资源包，成功后自动重启回完整界面
  if (readSettings().simpleMode === false && !fullUiReady()) startFullUiRestore();

  ipcMain.handle('get-mode-info', () => {
    const s = readSettings();
    const notice = s.modeNotice || '';
    if (notice) {
      s.modeNotice = '';
      writeSettings(s);
    }
    return {
      version: APP_VERSION,
      isPortable,
      simpleMode: s.simpleMode !== false,
      fullUiReady: fullUiReady(),
      notice,
      update: lastUpdate,
      needModeChoice: modeChoicePending,
      restoringFull: restoreState.on,
      restoreError: restoreState.error,
    };
  });

  // 首次启动界面模式选择：写入选择并标记完成；选完整界面则下载资源后重启
  ipcMain.handle('choose-start-mode', async (_e, simple: boolean) => {
    if (modeSwitching || restoreState.on) return { success: false, error: '已有界面切换任务进行中' };
    modeSwitching = true;
    const s = readSettings();
    modeChoicePending = false;
    try { fs.writeFileSync(path.join(app.getPath('userData'), 'mode-choice.json'), JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
    if (simple) {
      s.simpleMode = true;
      writeSettings(s);
      modeSwitching = false;
      return { success: true, restarting: false };
    }
    s.simpleMode = false;
    writeSettings(s);
    const ctl = new AbortController();
    fullUiCtl = ctl;
    showModeProgress(false, '正在准备完整界面资源…');
    try {
      await installFullUi(fullUiDir(), app.getVersion(), publishModeDownload, ctl.signal);
    } catch (e: any) {
      modeSwitching = false;
      const aborted = ctl.signal.aborted;
      const error = aborted ? '已取消下载，临时文件已清理' : (e?.message || '下载失败');
      if (aborted) {
        s.simpleMode = true;
        writeSettings(s);
        try { fs.rmSync(path.join(app.getPath('userData'), 'mode-choice.json'), { force: true }); } catch { /* 忽略 */ }
        modeChoicePending = true;
        closeModeProgress();
      } else failModeProgress(error);
      return { success: false, canceled: aborted, error };
    } finally {
      if (fullUiCtl === ctl) fullUiCtl = null;
    }
    completeModeProgress('完整界面已就绪，正在重新启动…');
    setTimeout(relaunchApp, 650);
    return { success: true, restarting: true };
  });

  ipcMain.handle('retry-restore-full', () => {
    if (restoreState.on) return { success: false, error: '正在下载中' };
    startFullUiRestore();
    return { success: true };
  });

  ipcMain.handle('set-mode', async (_e, simple: boolean) => {
    if (modeSwitching || restoreState.on) return { success: false, error: '已有界面切换任务进行中' };
    modeSwitching = true;
    const s = readSettings();
    showModeProgress(simple, simple ? '正在移除完整界面资源并保留聊天数据…' : '正在准备完整界面资源…');
    if (simple) {
      // 仅删除界面资源，settings、好友、消息与下载目录均保留。
      try { fs.rmSync(fullUiDir(), { recursive: true, force: true }); } catch { /* 忽略 */ }
      s.simpleMode = true;
      s.modeNotice = 'simple';
      writeSettings(s);
      completeModeProgress('简易模式已就绪，正在重新启动…');
      setTimeout(relaunchApp, 650);
      return { success: true, restarting: true };
    }
    if (!fullUiReady()) {
      const ctl = new AbortController();
      fullUiCtl = ctl;
      try {
        await installFullUi(fullUiDir(), app.getVersion(), publishModeDownload, ctl.signal);
      } catch (e: any) {
        modeSwitching = false;
        const error = ctl.signal.aborted ? '已取消下载' : (e?.message || '下载失败');
        if (ctl.signal.aborted) closeModeProgress();
        else failModeProgress(error);
        return { success: false, canceled: ctl.signal.aborted, error };
      } finally {
        if (fullUiCtl === ctl) fullUiCtl = null;
      }
    }
    s.simpleMode = false;
    s.modeNotice = 'full';
    writeSettings(s);
    completeModeProgress('完整模式已就绪，正在重新启动…');
    setTimeout(relaunchApp, 650);
    return { success: true, restarting: true };
  });

  ipcMain.handle('check-update', () => doCheckUpdate(true));

  ipcMain.handle('open-external', (_e, url: string) => {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
    void shell.openExternal(url);
    return true;
  });

  ipcMain.handle('download-update', async () => {
    if (downloadCtl) return { success: false, error: '已有下载任务进行中' };
    if (!lastUpdate || !lastUpdate.hasUpdate) return { success: false, error: '当前没有可用的更新' };
    const ctl = new AbortController();
    downloadCtl = ctl;
    try {
      const r = await installUpdate(lastUpdate, isPortable, (p) => sendToRenderer('update:progress', p), ctl.signal);
      if (r.ok) setTimeout(() => { isQuitting = true; app.quit(); }, 1500);
      return r;
    } finally {
      if (downloadCtl === ctl) downloadCtl = null;
    }
  });

  ipcMain.handle('cancel-download', () => {
    downloadCtl?.abort();
    return { success: true };
  });

  ipcMain.handle('cancel-mode-download', () => {
    fullUiCtl?.abort();
    return { success: true };
  });

  ipcMain.handle('clear-full-ui-cache', () => {
    if (modeSwitching || restoreState.on) return { success: false, error: '界面资源正在下载或切换，暂不能清理' };
    const s = readSettings();
    if (!s.simpleMode) return { success: false, error: '完整界面正在使用中；请先切换到简易模式' };
    try {
      fs.rmSync(fullUiDir(), { recursive: true, force: true });
      for (const name of fs.readdirSync(os.tmpdir())) {
        if (name.startsWith('secure-transfer-full-ui-')) {
          fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
        }
      }
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e?.message || '缓存清理失败' };
    }
  });

  ipcMain.handle('locate-geo', async (_e, simple = true) => {
    try {
      const geo = await locateByIp();
      const s = readSettings();
      if (simple) {
        s.simpleSchedule = { ...(s.simpleSchedule || {}), lat: geo.lat, lon: geo.lon, geoLabel: geo.label, useSunTimes: true };
      } else {
        Object.assign(s.appearance, { lat: geo.lat, lon: geo.lon, geoLabel: geo.label, useSunTimes: true });
      }
      writeSettings(s);
      if (simple) applySimpleNativeTheme();
      const schedule = simple ? s.simpleSchedule : s.appearance;
      return { success: true, geo, sun: sunTimes(new Date(), geo.lat, geo.lon), schedule };
    } catch (e: any) {
      return { success: false, error: e?.message || '定位失败，请检查网络' };
    }
  });

  // 同版本安装修复：重新下载本版本安装包并静默覆盖安装，保留用户数据（userData 不受安装器影响）
  ipcMain.handle('repair-app', async () => {
    if (downloadCtl) return { success: false, error: '已有下载任务进行中' };
    const ctl = new AbortController();
    downloadCtl = ctl;
    try {
      const info = await checkUpdate(isPortable, app.getVersion());
      if (!info.url) {
        if (isPortable) return { success: false, error: '便携版无法在线自修复：请从 GitHub 发布页或备份压缩包重新解压便携版文件，替换 exe 即可（Data 目录保留数据）。' };
        return { success: false, error: info.error || '未找到安装包下载地址' };
      }
      const r = await installUpdate(info, isPortable, (p) => sendToRenderer('repair:progress', p), ctl.signal);
      if (r.canceled) return { success: false, canceled: true };
      if (!r.ok) return { success: false, error: r.error || '修复失败' };
      setTimeout(() => { isQuitting = true; app.quit(); }, isPortable ? 800 : 1500);
      return { success: true };
    } catch (e: any) {
      if (ctl.signal.aborted) return { success: false, canceled: true };
      return { success: false, error: e?.message || '修复失败' };
    } finally {
      if (downloadCtl === ctl) downloadCtl = null;
    }
  });

  // 首次启动模式选择判定：无 settings.json（全新安装）时询问；有配置文件（升级用户）按已有模式继续
  {
    const userData = app.getPath('userData');
    const choiceFile = path.join(userData, 'mode-choice.json');
    if (fs.existsSync(choiceFile)) {
      modeChoicePending = false;
    } else if (fs.existsSync(path.join(userData, 'settings.json'))) {
      try { fs.writeFileSync(choiceFile, JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
      modeChoicePending = false;
    } else {
      modeChoicePending = true;
    }
  }

  const win = await createWindow();
  mainWindow = win;
  win.show();

  // 自动更新：启动 8 秒后首次检测，此后每 6 小时检测一次（防止长时间开着错过更新）
  setTimeout(() => { void doCheckUpdate(false); }, 8000);
  setInterval(() => { void doCheckUpdate(false); }, 6 * 60 * 60 * 1000);
}

/** 首次运行把 Windows 通知优先级默认设为「高」（Rank=1），不设为「顶部」(99)；之后尊重用户手动调整 */
function initNotificationRank(): void {
  if (process.platform !== 'win32') return;
  try {
    const marker = path.join(app.getPath('userData'), 'notify-rank.json');
    if (fs.existsSync(marker)) return;
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\electron.app.安全传输';
    spawn('reg.exe', ['add', key, '/v', 'Rank', '/t', 'REG_DWORD', '/d', '1', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    fs.writeFileSync(marker, JSON.stringify({ rank: 1 }));
  } catch { /* 忽略 */ }
}

/** 把 PNG 打包成多尺寸 ICO（PNG 压缩条目，Vista+ 支持），供桌面快捷方式使用；直接用 PNG 会被资源管理器显示成异常图标 */
function pngToIco(png: Buffer): Buffer {
  const im = nativeImage.createFromBuffer(png);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const entries = sizes.map((s) => ({
    size: s,
    data: im.resize({ width: s, height: s, quality: 'best' }).toPNG(),
  }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let off = 6 + dir.length;
  entries.forEach((e, i) => {
    const p = i * 16;
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, p);
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, p + 1);
    dir.writeUInt8(0, p + 2);
    dir.writeUInt8(0, p + 3);
    dir.writeUInt16LE(1, p + 4);
    dir.writeUInt16LE(32, p + 6);
    dir.writeUInt32LE(e.data.length, p + 8);
    dir.writeUInt32LE(off, p + 12);
    off += e.data.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

/** 通知资源管理器刷新图标缓存（覆盖安装或快捷方式图标变更后立即生效） */
function refreshShellIcons(): void {
  try {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = "Add-Type -Namespace St -Name Native -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);'; [St.Native]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)";
    spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, stdio: 'ignore' }).unref();
  } catch { /* 忽略 */ }
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    initNotificationRank();
    bootstrap();
  });
}

app.on('window-all-closed', () => {
  // 便携版与安装版默认：窗口全部关闭即退出进程
  app.quit();
});

app.on('activate', () => {
  if (mainWindow) mainWindow.show();
  else createWindow();
});

app.on('before-quit', () => {
  isQuitting = true;
});
