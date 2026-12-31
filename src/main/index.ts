import { app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, shell, Notification, ipcMain, screen, type Rectangle } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { DiscoveryService } from './discovery/discovery-service';
import { Store } from './secure/store';
import { PeerManager } from './secure/session';
import { registerIpcHandlers, filterUiContacts } from './ipc-handlers';
import { initProfileSync, withPeerAvatars, kickProfileSync, getCachedProfile, enrichRequestPayload } from './profile-sync';
import { AiService } from './ai/ai-service';
import { registerAiIpc } from './ai/ipc';
import { DEFAULT_STRENGTH, Strength, normalizeStrength } from './secure/keys';
import { checkUpdate, installUpdate, installFullUi, type UpdateInfo, type Progress } from './updater';
import { scheduledDark, sunTimes, type DaySchedule } from './theme-time';
import { locateByIp } from './geo';
import { normalizeHaomiRuntimePrefs, setHaomiRuntimePrefs, type HaomiRuntimePrefs } from './secure/haomi';

app.setName('安全传输');
app.setAppUserModelId('com.securetransfer.app');
process.title = '安全传输';

// 版本号统一为四位（与 package.json 的 version 一致），前缀小写 v
export const APP_VERSION = (() => {
  try { return 'v' + app.getVersion(); } catch { return 'v7.1.0.10'; }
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
  /** 豪密文字独立密钥占比档位：25 / 50 / 75 / 100 */
  textChannel: number;
  haomi?: Partial<HaomiRuntimePrefs>;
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
  /** 更新渠道：dev 开发版（跟随第 4 位构建号），stable 正式版（只跟随前三位版本号升级） */
  updateChannel?: 'dev' | 'stable';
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
  accent: '#3b5dfe',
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
  haomi: { lowWarnCount: 64, staleDays: 7, spanPreset: 'standard' },
  onboardingDone: false,
  darkNoticeOff: false,
  // 安装版与便携版默认都是简易模式：原生极简界面，完整界面需在设置里联网下载
  simpleMode: true,
  simpleTheme: 'light',
  simpleSchedule: { dayStart: '07:00', nightStart: '19:00', useSunTimes: false, lat: null, lon: null, geoLabel: '' },
  hintLevel: 'detailed',
  updateChannel: 'stable',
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

/** Windows 原生三键 overlay 高度随圆角微调：圆角越大按钮越向下内收，远离超椭圆顶角弧线（区间 38–48px） */
function overlayHeightForRadius(radius: number): number {
  const r = Math.min(48, Math.max(8, Number.isFinite(radius) ? radius : 20));
  return Math.min(48, Math.round(38 + (r - 8) * 0.25));
}

/** 完整界面窗口外框：Windows 皮肤走系统原生三键与原生拖动吸附；macOS 皮肤恢复透明无边框 + 自绘红绿灯；macOS 主机用原生红绿灯 */
function fullChromeOptions(themeStyle: 'windows' | 'macos', dark: boolean, width: number, height: number, minWidth: number, minHeight: number, opacity: number, radius = 20): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') {
    return {
      width, height, minWidth, minHeight,
      transparent: false,
      frame: true,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 17 },
      backgroundColor: dark ? '#000000' : '#f2f5fc',
      opacity: clampOpacityMain(opacity),
      roundedCorners: true,
      hasShadow: true,
    };
  }
  if (themeStyle === 'macos') {
    // macOS 皮肤在 Windows：保留自绘红绿灯与超椭圆外框，但不透明 thickFrame 窗口才能调起系统原生 Aero Snap/最大化/半屏
    return {
      width, height, minWidth, minHeight,
      backgroundColor: dark ? '#14161d' : '#f2f5fc',
      transparent: false,
      frame: false,
      thickFrame: true,
      hasShadow: true,
      roundedCorners: true,
      opacity: clampOpacityMain(opacity),
    };
  }
  return {
    width, height, minWidth, minHeight,
    transparent: false,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: dark ? '#f3f3f3' : '#1b1b1b',
      height: overlayHeightForRadius(radius),
    },
    roundedCorners: true,
    thickFrame: true,
    hasShadow: true,
    backgroundColor: dark ? '#000000' : '#f2f5fc',
    opacity: clampOpacityMain(opacity),
  };
}

/* ── Windows 系统原生窗口超椭圆外轮廓（SetWindowRgn）+ 原生三键高度同步 ──
   transparent:false 让 Aero Snap/Snap Layouts/原生三键可用；外轮廓交给系统窗口区域裁剪，
   最大化/全屏时清除自定义区域恢复纯系统矩形，不自行接管拖动或吸附。 */
const nativeChromeWins = new Set<BrowserWindow>();
const macShapeWins = new Set<BrowserWindow>();
const nativeFrameWins = new Set<BrowserWindow>();
let aiWindowIsSimple: boolean | null = null;

function usesWinNativeOverlay(themeStyle: 'windows' | 'macos'): boolean {
  return process.platform === 'win32' && themeStyle === 'windows';
}
const shapeSyncCache = new Map<number, { ovKey: string; rgnKey: string }>();
const shapeSyncTimers = new Map<number, NodeJS.Timeout>();
let shapeHelper: import('child_process').ChildProcess | null = null;

function killShapeHelper(): void {
  const h = shapeHelper;
  shapeHelper = null;
  if (h && !h.killed) { try { h.kill(); } catch { /* 忽略 */ } }
}

function resolveShapeDllPath(): string {
  const list = [
    process.resourcesPath ? path.join(process.resourcesPath, 'st-win-shape.dll') : '',
    path.join(app.getAppPath(), 'resources', 'st-win-shape.dll'),
  ].filter(Boolean);
  return list.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || list[list.length - 1];
}

let shapeHelperReady = false;
const pendingShapeCmds = new Map<number, string>();

function flushPendingShapes(): void {
  if (!shapeHelperReady || !shapeHelper || !shapeHelper.stdin?.writable) return;
  shapeSyncCache.clear();
  pendingShapeCmds.clear();
  for (const w of [...nativeChromeWins, ...macShapeWins]) {
    if (w && !w.isDestroyed()) syncWinNativeShape(w);
  }
}

function ensureShapeHelper(): import('child_process').ChildProcess | null {
  if (process.platform !== 'win32') return null;
  if (shapeHelper && shapeHelper.exitCode === null && shapeHelper.stdin?.writable) return shapeHelper;
  try {
    const dllPath = resolveShapeDllPath();
    if (!dllPath || !fs.existsSync(dllPath)) return null;
    const dllEsc = dllPath.replace(/'/g, "''");
    const scriptPath = path.join(app.getPath('userData'), `win-shape-helper-${process.pid}.ps1`);
    const psContent = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  $bytes = [System.IO.File]::ReadAllBytes('${dllEsc}')`,
      '  $asm = [System.Reflection.Assembly]::Load($bytes)',
      "  $t = $asm.GetType('StWinShape', $true)",
      "  $script:mTry = $t.GetMethod('TryApply')",
      "  $script:mClear = $t.GetMethod('Clear')",
      "  [Console]::Out.WriteLine('READY')",
      '  [Console]::Out.Flush()',
      '} catch {',
      "  [Console]::Out.WriteLine('LOADFAIL')",
      '  [Console]::Out.Flush()',
      '  exit 1',
      '}',
      'while ($true) {',
      '  $line = [Console]::In.ReadLine()',
      '  if ($null -eq $line) { break }',
      '  if ([string]::IsNullOrWhiteSpace($line)) { continue }',
      '  try {',
      '    $j = $line | ConvertFrom-Json',
      '    $h = [long]::Parse([string]$j.hwnd)',
      '    if ($j.clear) { $null = $script:mClear.Invoke($null, @($h)); [Console]::Out.WriteLine(\'OK\') }',
      "    else { $ok = $script:mTry.Invoke($null, @($h, [int]$j.r, [int]$j.rtr)); if ($ok) { [Console]::Out.WriteLine('OK') } else { [Console]::Out.WriteLine('SKIP') } }",
      "  } catch { [Console]::Out.WriteLine('ERR') }",
      '  [Console]::Out.Flush()',
      '}',
    ].join('\r\n');
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, '\uFEFF' + psContent, 'utf8');
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    shapeHelper = child;
    shapeHelperReady = false;
    let outBuf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      outBuf += chunk;
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.trim();
        if (line === 'READY' && shapeHelper === child) {
          shapeHelperReady = true;
          setTimeout(flushPendingShapes, 30);
        }
      }
    });
    child.stdin?.on('error', () => { /* 管道断开由 exit 统一清理 */ });
    const onDead = () => {
      if (shapeHelper === child) {
        shapeHelper = null;
        shapeHelperReady = false;
        shapeSyncCache.clear();
      }
      try { fs.unlinkSync(scriptPath); } catch { /* 忽略 */ }
    };
    child.on('exit', onDead);
    child.on('error', onDead);
    return child;
  } catch { return null; }
}

function syncWinNativeShape(win: BrowserWindow): void {
  if (process.platform !== 'win32' || !win || win.isDestroyed() || (!nativeChromeWins.has(win) && !macShapeWins.has(win))) return;
  try {
    const s = readSettings();
    const r = Math.min(48, Math.max(8, Number(s.appearance.radius) || 20));
    const dark = resolveThemeMain(s.appearance.theme, s.appearance) === 'dark';
    const ovH = overlayHeightForRadius(r);
    const ovKey = `${r}:${ovH}:${dark ? 'd' : 'l'}`;
    const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0).toString());
    const b = win.getBounds();
    const disp = screen.getDisplayMatching(b);
    const wa = disp.workArea;
    const fullBounds = disp.bounds;
    // 仅最大化、全屏或铺满工作区/整屏时清除自定义区域；普通窗口四角统一随圆角半径裁剪
    const coversWa = b.x <= wa.x + 2 && b.y <= wa.y + 2 && b.width >= wa.width - 4 && b.height >= wa.height - 4;
    const coversScreen = b.x <= fullBounds.x + 1 && b.y <= fullBounds.y + 1 && b.width >= fullBounds.width - 2 && b.height >= fullBounds.height - 2;
    const expanded = win.isMaximized() || win.isFullScreen() || coversWa || coversScreen;
    const rtr = r;
    const rgnKey = expanded ? 'clear' : `${b.width}x${b.height}:${Math.round(r)}:${Math.round(rtr)}@${disp.scaleFactor}`;
    const prev = shapeSyncCache.get(win.id);
    const helper = ensureShapeHelper();
    const ready = !!(shapeHelperReady && helper && helper.exitCode === null && helper.stdin?.writable);
    if (ready && nativeChromeWins.has(win) && (!prev || prev.ovKey !== ovKey)) {
      try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#f3f3f3' : '#1b1b1b', height: ovH }); } catch { /* 忽略 */ }
    }
    const cmd = expanded ? { hwnd: String(hwnd), clear: 1 } : { hwnd: String(hwnd), r: Math.round(r), rtr: Math.round(rtr) };
    if (!ready) {
      pendingShapeCmds.set(win.id, JSON.stringify(cmd));
      return;
    }
    if (!prev || prev.rgnKey !== rgnKey) {
      helper!.stdin!.write(JSON.stringify(cmd) + '\n');
    }
    shapeSyncCache.set(win.id, { ovKey: ready ? ovKey : (prev?.ovKey || ''), rgnKey });
  } catch { /* 窗口销毁竞态忽略 */ }
}

function scheduleNativeShapeSync(win: BrowserWindow, immediate = false): void {
  if (process.platform !== 'win32' || !win || win.isDestroyed() || (!nativeChromeWins.has(win) && !macShapeWins.has(win))) return;
  const existing = shapeSyncTimers.get(win.id);
  if (existing) { clearTimeout(existing); shapeSyncTimers.delete(win.id); }
  if (immediate) { syncWinNativeShape(win); return; }
  const t = setTimeout(() => {
    shapeSyncTimers.delete(win.id);
    syncWinNativeShape(win);
  }, 24);
  shapeSyncTimers.set(win.id, t);
}

/** 独立 AI 聊天窗口：完整模式加载完整版 AI；简易模式使用系统原生窗口边框 + 简易版 AI 界面 */
function openAiChatWindow(): BrowserWindow {
  const s = readSettings();
  const simple = s.simpleMode !== false || !fullUiReady();
  if (aiWindow && !aiWindow.isDestroyed()) {
    if (aiWindowIsSimple === simple) {
      if (aiWindow.isMinimized()) aiWindow.restore();
      aiWindow.show();
      aiWindow.focus();
      return aiWindow;
    }
    try { aiWindow.destroy(); } catch { /* 忽略 */ }
    aiWindow = null;
    aiWindowIsSimple = null;
  }
  if (simple) {
    const simpleDark = resolveThemeMain(s.simpleTheme || 'light', s.simpleSchedule) === 'dark';
    nativeTheme.themeSource = simpleDark ? 'dark' : 'light';
    const w = new BrowserWindow({
      width: 780, height: 840, minWidth: 560, minHeight: 480,
      title: 'AI 助手 - 安全传输',
      icon: iconPathForMode(true),
      autoHideMenuBar: true,
      show: false,
      transparent: false,
      frame: true,
      backgroundColor: simpleDark ? '#000000' : '#ffffff',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    aiWindow = w;
    aiWindowIsSimple = true;
    nativeFrameWins.add(w);
    w.once('ready-to-show', () => { if (!w.isDestroyed()) w.show(); });
    w.on('closed', () => { nativeFrameWins.delete(w); if (aiWindow === w) { aiWindow = null; aiWindowIsSimple = null; } });
    attachChromeEvents(w);
    w.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
    if (process.env.NODE_ENV === 'development') {
      void w.loadURL('http://localhost:5173/lite.html#ai');
    } else {
      void w.loadFile(path.join(__dirname, '../renderer-lite/lite.html'), { hash: 'ai' });
    }
    return w;
  }
  const dark = resolveThemeMain(s.appearance.theme, s.appearance) === 'dark';
  const themeStyle: 'windows' | 'macos' = s.appearance.themeStyle === 'macos' ? 'macos' : 'windows';
  const w = new BrowserWindow({
    ...fullChromeOptions(themeStyle, dark, 780, 840, 560, 480, s.appearance.opacity, s.appearance.radius),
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
  aiWindowIsSimple = false;
  if (usesWinNativeOverlay(themeStyle)) nativeChromeWins.add(w);
  else if (process.platform === 'win32' && themeStyle === 'macos') macShapeWins.add(w);
  w.on('closed', () => { if (aiWindow === w) { aiWindow = null; aiWindowIsSimple = null; } });
  attachChromeEvents(w);
  w.webContents.on('did-finish-load', () => syncWinNativeShape(w));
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
let modeOpSeq = 0;
let fullUiMissingPrompt = false;
const modeChoiceFile = () => path.join(app.getPath('userData'), 'mode-choice.json');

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
    if (!simple && fs.existsSync(fullIconFile())) {
      // 完整模式优先沿用上次动态主题色图标，避免被静态旧色图标覆盖
      const fullPng = fs.readFileSync(fullIconFile());
      if (!fs.existsSync(runtimeIconFile()) || !fs.readFileSync(runtimeIconFile()).equals(fullPng)) {
        writeRuntimeIcon(fullPng, 'full');
      } else if (!fs.existsSync(runtimeIcoFile())) {
        try { fs.writeFileSync(runtimeIcoFile(), pngToIco(fullPng)); } catch { /* 忽略 */ }
      }
      const fullIco = runtimeIcoFile();
      if (fs.existsSync(fullIco)) syncShortcutIcons(fullIco);
      return;
    }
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

/** 用户主动触发的完整界面下载（确认下载或重试）：取消不报错，下载成功后才落盘 simpleMode=false 并重启 */
function startFullUiRestore(): void {
  if (modeSwitching || restoreState.on || fullUiCtl) return;
  const op = ++modeOpSeq;
  restoreState = { on: true, error: '' };
  const ctl = new AbortController();
  fullUiCtl = ctl;
  showModeProgress(false, '正在下载完整界面资源包…');
  installFullUi(fullUiDir(), app.getVersion(), (p) => {
    if (op === modeOpSeq) publishModeDownload(p);
  }, ctl.signal)
    .then(() => {
      if (op !== modeOpSeq || ctl.signal.aborted) { closeModeProgress(); return; }
      const s = readSettings();
      s.simpleMode = false;
      writeSettings(s);
      fullUiMissingPrompt = false;
      restoreState = { on: false, error: '' };
      modeSwitching = false;
      completeModeProgress('完整界面已就绪，正在重新启动…');
      setTimeout(relaunchApp, 650);
    })
    .catch((e: any) => {
      restoreState = { on: false, error: '' };
      if (op !== modeOpSeq || ctl.signal.aborted) {
        closeModeProgress();
        return;
      }
      modeSwitching = false;
      const msg = e?.message || '下载失败';
      restoreState = { on: false, error: msg };
      failModeProgress(msg);
      sendToRenderer('restore:error', msg);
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

/** 窗口展开态与缩放统一状态机（每个窗口独立状态、串行操作、缩放定时器绝不跨态泄漏） */
type ChromeMode = 'normal' | 'max' | 'cover-taskbar';
type ResizeEdge = 'nw' | 'n' | 'ne' | 'e' | 's' | 'se' | 'sw' | 'w';
interface ChromeState {
  mode: ChromeMode;
  savedBounds: Electron.Rectangle | null;
  savedTop: boolean;
  applying: boolean;
  emitTimer: NodeJS.Timeout | null;
}
interface ResizeJob {
  edge: ResizeEdge;
  sx: number;
  sy: number;
  bounds: Electron.Rectangle;
  startedAt: number;
}
const chromeStates = new Map<number, ChromeState>();
const chromeBoundWins = new WeakSet<BrowserWindow>();
const resizeJobs = new Map<number, ResizeJob>();
const winOpChains = new Map<number, Promise<unknown>>();
let chromeIpcRegistered = false;
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function getCState(win: BrowserWindow): ChromeState {
  let st = chromeStates.get(win.id);
  if (!st) {
    st = { mode: 'normal', savedBounds: null, savedTop: false, applying: false, emitTimer: null };
    chromeStates.set(win.id, st);
  }
  return st;
}

function isChromeExpanded(win: BrowserWindow): boolean {
  if (!win || win.isDestroyed()) return false;
  const st = getCState(win);
  if (st.mode === 'cover-taskbar') return true;
  return win.isMaximized() || win.isFullScreen();
}

function stopResizeForWin(win: BrowserWindow): void {
  resizeJobs.delete(win.id);
}

function enqueueWinOp<T>(win: BrowserWindow, task: () => Promise<T>): Promise<T> {
  const prev = winOpChains.get(win.id) || Promise.resolve();
  const next = prev.then(task, task);
  winOpChains.set(win.id, next.catch(() => {}));
  return next;
}

function emitChromeState(win: BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  const st = getCState(win);
  const exp = isChromeExpanded(win);
  if (!st.applying) {
    if (st.mode === 'cover-taskbar') {
      const b = win.getBounds();
      const area = screen.getDisplayMatching(b).bounds;
      // cover-taskbar 用 setBounds 手动铺满（原生 isMaximized 恒为 false），只按几何位置/尺寸偏离判定退出覆盖，绝不可误清 savedBounds
      const drifted = Math.abs(b.x - area.x) > 6 || Math.abs(b.y - area.y) > 6 || b.width < area.width - 6 || b.height < area.height - 6;
      if (drifted) {
        const top = st.savedTop;
        st.mode = 'normal';
        st.savedBounds = null;
        win.setAlwaysOnTop(top);
        win.webContents.send('window:state', false);
        return;
      }
    } else {
      const osExp = win.isMaximized() || win.isFullScreen();
      if (osExp && st.mode !== 'max') st.mode = 'max';
      else if (!osExp && st.mode !== 'normal') { st.mode = 'normal'; st.savedBounds = null; }
    }
  }
  win.webContents.send('window:state', exp);
}

function scheduleChromeSync(win: BrowserWindow): void {
  const st = getCState(win);
  if (st.emitTimer) clearTimeout(st.emitTimer);
  st.emitTimer = setTimeout(() => { st.emitTimer = null; emitChromeState(win); }, 50);
}

function exitFullscreenAsync(w: BrowserWindow): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); w.off('leave-full-screen', finish); resolve(); };
    const t = setTimeout(finish, 600);
    w.once('leave-full-screen', finish);
    try { w.setFullScreen(false); } catch { finish(); }
  });
}

async function enterChromeExpanded(win: BrowserWindow, targetMode: 'max' | 'cover-taskbar'): Promise<boolean> {
  const st = getCState(win);
  if (win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  st.applying = true;
  stopResizeForWin(win);
  try {
    if (win.isFullScreen()) await exitFullscreenAsync(win);
    if (st.mode === 'normal') {
      st.savedBounds = win.getBounds();
      st.savedTop = win.isAlwaysOnTop();
    }
    const normalB = st.savedBounds || win.getBounds();
    if (targetMode === 'cover-taskbar') {
      const area = screen.getDisplayMatching(normalB).bounds;
      // 先退出原生最大化标志再铺满显示器 bounds，避免被系统缓存到错误的还原尺寸
      if (win.isMaximized()) win.unmaximize();
      st.mode = 'cover-taskbar';
      win.setAlwaysOnTop(true);
      win.setBounds(area, false);
      emitChromeState(win);
      win.focus();
      await sleepMs(60);
      if (!win.isDestroyed() && st.mode === 'cover-taskbar') {
        const cur = win.getBounds();
        if (cur.x !== area.x || cur.y !== area.y || Math.abs(cur.width - area.width) > 2 || Math.abs(cur.height - area.height) > 2) {
          win.setBounds(area, false);
          emitChromeState(win);
        }
      }
    } else {
      st.mode = 'max';
      if (st.savedTop && win.isAlwaysOnTop()) win.setAlwaysOnTop(false);
      win.maximize();
      emitChromeState(win);
      await sleepMs(60);
    }
  } finally {
    st.applying = false;
  }
  const out = isChromeExpanded(win);
  emitChromeState(win);
  return out;
}

async function exitChromeExpanded(win: BrowserWindow): Promise<boolean> {
  const st = getCState(win);
  if (win.isDestroyed()) return false;
  st.applying = true;
  stopResizeForWin(win);
  const restoreB = st.savedBounds ? { ...st.savedBounds } : (win.getNormalBounds ? win.getNormalBounds() : null);
  const savedTop = st.savedTop;
  st.mode = 'normal';
  st.savedBounds = null;
  try {
    win.setAlwaysOnTop(savedTop);
    if (win.isFullScreen()) await exitFullscreenAsync(win);
    if (win.isMaximized()) win.unmaximize();
    if (restoreB) {
      await sleepMs(60);
      if (!win.isDestroyed()) win.setBounds(restoreB, false);
      await sleepMs(120);
      if (!win.isDestroyed() && st.mode === 'normal') {
        const cur = win.getBounds();
        if (win.isMaximized() || cur.x !== restoreB.x || cur.y !== restoreB.y || Math.abs(cur.width - restoreB.width) > 2 || Math.abs(cur.height - restoreB.height) > 2) {
          if (win.isMaximized()) win.unmaximize();
          win.setBounds(restoreB, false);
        }
      }
    }
  } finally {
    st.applying = false;
  }
  if (!win.isDestroyed()) win.setAlwaysOnTop(savedTop);
  emitChromeState(win);
  return isChromeExpanded(win);
}

/* 顶栏拖动/吸附/分屏/最大化/还原全部交还系统原生窗口管理器（CSS -webkit-app-region: drag + 系统原生三键），不自写吸附状态机。 */

function attachChromeEvents(win: BrowserWindow): void {
  if (!win || chromeBoundWins.has(win)) return;
  chromeBoundWins.add(win);
  getCState(win).savedTop = win.isAlwaysOnTop();
  const wid = win.id;

  if (nativeChromeWins.has(win) || macShapeWins.has(win)) {
    // 平移不改变窗口宽高与圆角，保持自定义区域跟随窗口移动；尺寸变化/最大化/还原时去重同步
    win.on('moved', () => scheduleNativeShapeSync(win, true));
  }
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => { if (!win.isDestroyed()) scheduleNativeShapeSync(win, true); }, 400);
  });

  win.on('maximize', () => {
    const st = getCState(win);
    if (!st.applying) st.mode = 'max';
    emitChromeState(win);
    scheduleNativeShapeSync(win, true);
  });
  win.on('unmaximize', () => {
    const st = getCState(win);
    if (!st.applying && st.mode !== 'cover-taskbar') { st.mode = 'normal'; st.savedBounds = null; }
    emitChromeState(win);
    scheduleNativeShapeSync(win);
  });
  win.on('enter-full-screen', () => {
    scheduleNativeShapeSync(win, true);
    const st = getCState(win);
    if (!st.applying) st.mode = 'max';
    emitChromeState(win);
  });
  win.on('leave-full-screen', () => { const st = getCState(win); if (st.mode !== 'cover-taskbar' && !win.isDestroyed() && !st.savedTop && win.isAlwaysOnTop()) { try { win.setAlwaysOnTop(false); } catch { /* 忽略 */ } } emitChromeState(win); scheduleNativeShapeSync(win); });
  win.on('restore', () => { scheduleChromeSync(win); scheduleNativeShapeSync(win); });
  win.on('move', () => { scheduleChromeSync(win); });
  win.on('resize', () => { scheduleChromeSync(win); scheduleNativeShapeSync(win); });
  win.on('focus', () => {
    const st = getCState(win);
    if (!st.applying && st.mode === 'cover-taskbar' && !win.isDestroyed()) {
      win.setAlwaysOnTop(true);
      const b = win.getBounds();
      const area = screen.getDisplayMatching(b).bounds;
      if (b.width < area.width - 2 || b.height < area.height - 2 || b.x !== area.x || b.y !== area.y) win.setBounds(area, false);
    }
  });
  win.on('blur', () => {
    stopResizeForWin(win);
    const st = getCState(win);
    // 失焦立即释放置顶，绝不挡住其他软件或任务栏操作
    if (st.mode === 'cover-taskbar' && !win.isDestroyed()) win.setAlwaysOnTop(false);
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (win.isDestroyed()) return;
    const st = getCState(win);
    if ((input.key === 'Escape' || input.key === 'F11') && (win.isFullScreen() || st.mode === 'cover-taskbar')) {
      e.preventDefault();
      enqueueWinOp(win, async () => {
        if (win.isDestroyed()) return false;
        if (win.isFullScreen()) await exitFullscreenAsync(win);
        return exitChromeExpanded(win);
      });
    }
  });
  win.on('closed', () => {
    nativeChromeWins.delete(win);
    macShapeWins.delete(win);
    const st = shapeSyncTimers.get(wid);
    if (st) clearTimeout(st);
    shapeSyncTimers.delete(wid);
    shapeSyncCache.delete(wid);
    const t = chromeStates.get(wid)?.emitTimer;
    if (t) clearTimeout(t);
    chromeStates.delete(wid);
    winOpChains.delete(wid);
    resizeJobs.delete(wid);
  });
}

function registerChromeIpc(): void {
  if (chromeIpcRegistered) return;
  chromeIpcRegistered = true;

  ipcMain.handle('get-window-state', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return { maximized: false, alwaysOnTop: false };
    return { maximized: isChromeExpanded(win), alwaysOnTop: win.isAlwaysOnTop() };
  });

  ipcMain.handle('window-action', (e, action: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return { success: false };
    if (action === 'minimize') {
      win.minimize();
      return { success: true, maximized: isChromeExpanded(win) };
    }
    if (action === 'close') {
      win.close();
      return { success: true };
    }
    if (action === 'toggle-always-on-top') {
      const st = getCState(win);
      const next = st.mode === 'cover-taskbar' && !win.isAlwaysOnTop() ? true : !win.isAlwaysOnTop();
      win.setAlwaysOnTop(next);
      if (st.mode === 'cover-taskbar') st.savedTop = next;
      return { success: true, alwaysOnTop: next, maximized: isChromeExpanded(win) };
    }
    if (action === 'maximize') {
      if (nativeChromeWins.has(win) || nativeFrameWins.has(win)) {
        if (win.isFullScreen() || getCState(win).mode === 'cover-taskbar') {
          void exitChromeExpanded(win);
          return { success: true, maximized: false };
        }
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        return { success: true, maximized: win.isMaximized() };
      }
      return enqueueWinOp(win, async () => {
        if (win.isDestroyed()) return { success: false, maximized: false };
        const cur = isChromeExpanded(win);
        const hide = !!readSettings().appearance.hideTaskbarOnMax;
        const maximized = cur ? await exitChromeExpanded(win) : await enterChromeExpanded(win, hide ? 'cover-taskbar' : 'max');
        return { success: true, maximized };
      });
    }
    return { success: false, maximized: isChromeExpanded(win) };
  });

  ipcMain.handle('window-resize-start', (e, payload: ResizeEdge | { edge: ResizeEdge; x: number; y: number }) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return { success: false };
    stopResizeForWin(win);
    if (isChromeExpanded(win) || win.isMaximized() || win.isFullScreen()) return { success: false };
    const edge: ResizeEdge = typeof payload === 'string' ? payload : payload.edge;
    const p = typeof payload === 'string' ? screen.getCursorScreenPoint() : { x: Number(payload.x), y: Number(payload.y) };
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return { success: false };
    resizeJobs.set(win.id, { edge, sx: p.x, sy: p.y, bounds: win.getBounds(), startedAt: Date.now() });
    return { success: true };
  });
  // 事件驱动缩放：由捕获指针的 pointermove 上报屏幕坐标差值，无后台定时器，结构上杜绝泄漏
  const applyResizeMove = (win: BrowserWindow | null, pos: { x: number; y: number }) => {
    if (!win || win.isDestroyed()) return;
    const job = resizeJobs.get(win.id);
    if (!job) return;
    if (win.isMaximized() || win.isFullScreen() || isChromeExpanded(win) || Date.now() - job.startedAt > 180000) {
      stopResizeForWin(win);
      return;
    }
    const dx = Number(pos.x) - job.sx, dy = Number(pos.y) - job.sy;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const bb = job.bounds;
    const [mw, mh] = win.getMinimumSize();
    const minW = mw || 560, minH = mh || 480;
    let { x, y, width, height } = bb;
    if (job.edge.includes('e')) width = Math.max(minW, bb.width + dx);
    if (job.edge.includes('s')) height = Math.max(minH, bb.height + dy);
    if (job.edge.includes('w')) { width = Math.max(minW, bb.width - dx); x = bb.x + (bb.width - width); }
    if (job.edge.includes('n')) { height = Math.max(minH, bb.height - dy); y = bb.y + (bb.height - height); }
    win.setBounds({ x, y, width, height }, false);
  };
  ipcMain.handle('window-resize-move', (e, pos: { x: number; y: number }) => {
    applyResizeMove(BrowserWindow.fromWebContents(e.sender), pos || { x: 0, y: 0 });
    return { success: true };
  });
  ipcMain.handle('window-resize-end', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) stopResizeForWin(win);
    return { success: true };
  });
}


let rebuildTimer: NodeJS.Timeout | null = null;
function rebuildWindow(): void {
  if (rebuildTimer) return;
  rebuildTimer = setTimeout(async () => {
    rebuildTimer = null;
    const w = mainWindow;
    if (!w || w.isDestroyed()) return;
    const st = getCState(w);
    const wasExpanded = isChromeExpanded(w);
    const wasCover = st.mode === 'cover-taskbar';
    const normalB = st.savedBounds || (w.isMaximized() ? w.getNormalBounds() : w.getBounds());
    const wasVisible = w.isVisible();
    const aw = aiWindow;
    const aiSt = aw && !aw.isDestroyed() ? getCState(aw) : null;
    const aiExpanded = !!(aw && !aw.isDestroyed() && isChromeExpanded(aw));
    const aiCover = aiSt?.mode === 'cover-taskbar';
    const aiNormalB = aw && !aw.isDestroyed() ? (aiSt?.savedBounds || (aw.isMaximized() ? aw.getNormalBounds() : aw.getBounds())) : null;
    const aiVisible = !!(aw && !aw.isDestroyed() && aw.isVisible());
    try {
      const nw = await createWindow();
      nw.setBounds(normalB);
      if (wasVisible) nw.show();
      if (wasExpanded) await enterChromeExpanded(nw, wasCover ? 'cover-taskbar' : 'max');
      w.destroy();
      if (aw && !aw.isDestroyed()) {
        aw.destroy();
        const na = openAiChatWindow();
        if (aiNormalB) na.setBounds(aiNormalB);
        if (aiVisible) na.show();
        if (aiExpanded) await enterChromeExpanded(na, aiCover ? 'cover-taskbar' : 'max');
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

/** 主进程侧主题解析（与渲染层一致：time 在 19:00–07:00 使用深色） */
function resolveThemeMain(mode: 'light' | 'dark' | 'system' | 'time', schedule?: DaySchedule): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (mode === 'time') return scheduledDark(new Date(), schedule) ? 'dark' : 'light';
  try { return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'; } catch { return 'light'; }
}

function normalizeTextChannel(v: unknown): number {
  const n = Number(v);
  const opts = [25, 50, 75, 100];
  if (!Number.isFinite(n)) return 100;
  let best = opts[0];
  for (const o of opts) if (Math.abs(n - o) <= Math.abs(n - best)) best = o;
  return best;
}

function normalizeHaomiSettings(raw: any): HaomiRuntimePrefs {
  return normalizeHaomiRuntimePrefs(raw, { lowWarnCount: 64, staleDays: 7, spanPreset: 'standard' });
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
  merged.textChannel = normalizeTextChannel(merged.textChannel);
  merged.updateChannel = merged.updateChannel === 'dev' ? 'dev' : 'stable';
  merged.haomi = normalizeHaomiSettings(merged.haomi);
  setHaomiRuntimePrefs(merged.haomi);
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
  const bg = theme === 'dark' ? '#000000' : '#ffffff';
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(bg);
  if (aiWindow && aiWindowIsSimple && !aiWindow.isDestroyed()) aiWindow.setBackgroundColor(bg);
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
    nativeFrameWins.add(mainWindow);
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
        ...fullChromeOptions(themeStyle === 'macos' ? 'macos' : 'windows', dark, themeStyle === 'windows' ? 1124 : 1168, themeStyle === 'windows' ? 784 : 828, 800, 580, settings.appearance.opacity, settings.appearance.radius),
      });
    }

    if (process.env.NODE_ENV === 'development') {
      await mainWindow.loadURL('http://localhost:5173');
    } else {
      await mainWindow.loadFile(path.join(fullUiDir(), 'index.html'));
    }
  }

  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  if (!simple && usesWinNativeOverlay(settings.appearance.themeStyle === 'macos' ? 'macos' : 'windows')) nativeChromeWins.add(mainWindow);
  if (!simple && process.platform === 'win32' && settings.appearance.themeStyle === 'macos') macShapeWins.add(mainWindow);
  attachChromeEvents(mainWindow);
  mainWindow.webContents.on('did-finish-load', () => { if (mainWindow) syncWinNativeShape(mainWindow); });
  registerChromeIpc();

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
  let lastAppliedIconKey = '';
  ipcMain.handle('set-app-icon', (_e, dataUrl: string, accent?: string) => {
    try {
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) return { success: false };
      const stNow = readSettings();
      const curAccent = String((stNow as any).appearance?.accent || '#3b82f6').toLowerCase();
      // 忽略其他窗口在设置尚未加载时按默认色生成的过期图标，避免覆盖共享缓存导致图标色不一致
      if (accent && String(accent).toLowerCase() !== curAccent) return { success: true, skipped: 'stale-accent' };
      const img = nativeImage.createFromDataURL(dataUrl);
      if (img.isEmpty()) return { success: false };
      const simple = stNow.simpleMode !== false || !fullUiReady();
      const png = img.toPNG();
      const key = `${simple}:${curAccent}:${png.length}:${png.subarray(0, 48).toString('hex')}`;
      if (key === lastAppliedIconKey) return { success: true, unchanged: true };
      lastAppliedIconKey = key;
      const win = mainWindow;
      if (win && !win.isDestroyed()) win.setIcon(img);
      if (aiWindow && !aiWindow.isDestroyed()) aiWindow.setIcon(img);
      if (tray) tray.setImage(img.resize({ width: 16, height: 16, quality: 'best' }));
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
    for (const w of [...nativeChromeWins, ...macShapeWins]) {
      if (w && !w.isDestroyed()) {
        try { w.setBackgroundColor(theme === 'dark' ? '#000000' : '#f2f5fc'); } catch { /* 忽略 */ }
        shapeSyncCache.delete(w.id);
        syncWinNativeShape(w);
      }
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

  // 最大化 / 还原 / 全屏状态同步、缩放热区由模块级 attachChromeEvents / registerChromeIpc 统一管理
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
    nativeFrameWins.delete(mainWindow as any);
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
  const info = await checkUpdate(isPortable, undefined, readSettings().updateChannel === 'dev' ? 'dev' : 'stable');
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
  try {
    const prof = store.readJson<{ name?: string; avatar?: string }>('profile.json', {});
    if (prof && prof.name && prof.name.trim()) {
      peers.setSelfProfile(prof.name.trim(), prof.avatar || '');
      discovery.selfName = prof.name.trim();
    }
  } catch { /* 忽略 */ }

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
      const next: AppSettings = { ...prev, ...s };
    next.updateChannel = next.updateChannel === 'dev' ? 'dev' : 'stable';
      // appearance 深合并：部分字段更新（如仅改圆角）不得冲掉主题色/背景/材质/主题样式等其余外观设置
      if (s.appearance && typeof s.appearance === 'object') {
        next.appearance = { ...(prev.appearance || {}), ...(s.appearance as object) } as AppSettings['appearance'];
      }
      next.textChannel = normalizeTextChannel(next.textChannel);
      next.haomi = normalizeHaomiSettings(
        s.haomi && typeof s.haomi === 'object' ? { ...(prev.haomi || {}), ...(s.haomi as object) } : (prev.haomi || {})
      );
      writeSettings(next);
      setHaomiRuntimePrefs(next.haomi);
      if (s.simpleTheme || s.simpleSchedule || s.simpleMode !== undefined) applySimpleNativeTheme();
      if (s.appearance) {
        const isDarkNow = resolveThemeMain(next.appearance.theme, next.appearance) === 'dark';
        for (const w of [...nativeChromeWins, ...macShapeWins]) {
          if (w && !w.isDestroyed()) {
            try { w.setBackgroundColor(isDarkNow ? '#000000' : '#f2f5fc'); } catch { /* 忽略 */ }
            shapeSyncCache.delete(w.id);
            scheduleNativeShapeSync(w, true);
          }
        }
      }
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
  const lastReqPayloads = new Map<string, any>();
  initProfileSync(peers, store, () => {
    try { (peers as any).emitContacts?.(); } catch { /* 忽略 */ }
    try {
      const inc = (peers as any).incomingReq as Map<string, unknown> | undefined;
      if (inc && mainWindow && !mainWindow.isDestroyed()) {
        for (const id of inc.keys()) {
          const cached = lastReqPayloads.get(String(id)) || { id, name: '', host: '', port: 0 };
          mainWindow.webContents.send('friend:request', enrichRequestPayload(cached));
        }
      }
    } catch { /* 忽略 */ }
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
    lastReqPayloads.set(String(req.id), req);
    const out = enrichRequestPayload(req);
    lastReqPayloads.set(String(req.id), out);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('friend:request', out);
    }
    notify('好友申请', req.keyRequired ? `${out.name} 请求添加你为好友（需输入连接密钥）` : `${out.name} 请求添加你为好友`);
    kickProfileSync();
    setTimeout(() => kickProfileSync(), 450);
    setTimeout(() => kickProfileSync(), 1200);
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
  if (readSettings().simpleMode === false && !fullUiReady()) {
    const s = readSettings();
    s.simpleMode = true;
    writeSettings(s);
    fullUiMissingPrompt = true;
  }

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
      pendingFullDownload: fullUiMissingPrompt,
      restoringFull: restoreState.on,
      restoreError: restoreState.error,
    };
  });

  // 首次启动界面模式选择：选简易立即落定不重启；选完整只在下载成功后才写入 simpleMode=false
  ipcMain.handle('choose-start-mode', async (_e, simple: boolean) => {
    if (simple) {
      modeOpSeq++;
      fullUiCtl?.abort();
      fullUiCtl = null;
      restoreState = { on: false, error: '' };
      modeSwitching = false;
      fullUiMissingPrompt = false;
      closeModeProgress();
      const s = readSettings();
      s.simpleMode = true;
      writeSettings(s);
      try { fs.writeFileSync(modeChoiceFile(), JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
      modeChoicePending = false;
      return { success: true, restarting: false };
    }
    if (modeSwitching || fullUiCtl) return { success: false, error: '已有界面切换任务进行中' };
    const op = ++modeOpSeq;
    modeSwitching = true;
    const ctl = new AbortController();
    fullUiCtl = ctl;
    try {
      showModeProgress(false, '正在下载完整界面资源包…');
      await installFullUi(fullUiDir(), app.getVersion(), (p) => {
        if (op === modeOpSeq) publishModeDownload(p);
      }, ctl.signal);
      if (op !== modeOpSeq || ctl.signal.aborted) throw new Error('已取消下载');
      const s = readSettings();
      s.simpleMode = false;
      writeSettings(s);
      fullUiMissingPrompt = false;
      try { fs.writeFileSync(modeChoiceFile(), JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
      modeChoicePending = false;
      modeSwitching = false;
      completeModeProgress('完整界面已就绪，正在进入…');
      setTimeout(relaunchApp, 650);
      return { success: true, restarting: true };
    } catch (e: any) {
      const msg = String(e?.message || e);
      const canceled = op !== modeOpSeq || ctl.signal.aborted || msg.includes('取消');
      if (op === modeOpSeq) {
        modeSwitching = false;
        closeModeProgress();
        if (canceled) {
          const s = readSettings();
          s.simpleMode = true;
          writeSettings(s);
          fullUiMissingPrompt = false;
          try { fs.writeFileSync(modeChoiceFile(), JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
          modeChoicePending = false;
        } else {
          failModeProgress(msg);
          sendToRenderer('restore:error', msg);
        }
      }
      return canceled ? { success: false, canceled: true, error: '已取消下载，临时文件已清理' } : { success: false, error: msg };
    } finally {
      if (fullUiCtl === ctl) fullUiCtl = null;
    }
  });

  ipcMain.handle('retry-restore-full', () => {
    if (restoreState.on || fullUiCtl || modeSwitching) return { success: false, error: '正在下载中' };
    fullUiMissingPrompt = false;
    startFullUiRestore();
    return { success: true };
  });

  ipcMain.handle('set-mode', async (_e, simple: boolean) => {
    if (simple) {
      modeOpSeq++;
      fullUiCtl?.abort();
      fullUiCtl = null;
      restoreState = { on: false, error: '' };
      modeSwitching = false;
      fullUiMissingPrompt = false;
      closeModeProgress();
      try { fs.rmSync(fullUiDir(), { recursive: true, force: true }); } catch { /* 忽略 */ }
      const s = readSettings();
      s.simpleMode = true;
      s.modeNotice = '';
      writeSettings(s);
      try { fs.writeFileSync(modeChoiceFile(), JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
      modeChoicePending = false;
      setTimeout(relaunchApp, 250);
      return { success: true, restarting: true };
    }
    if (modeSwitching || fullUiCtl) return { success: false, error: '已有界面切换任务进行中' };
    const op = ++modeOpSeq;
    modeSwitching = true;
    try {
      if (!fullUiReady()) {
        const ctl = new AbortController();
        fullUiCtl = ctl;
        showModeProgress(false, '正在下载完整界面资源包…');
        try {
          await installFullUi(fullUiDir(), app.getVersion(), (p) => {
            if (op === modeOpSeq) publishModeDownload(p);
          }, ctl.signal);
        } finally {
          if (fullUiCtl === ctl) fullUiCtl = null;
        }
      }
      if (op !== modeOpSeq) { closeModeProgress(); return { success: false, canceled: true, error: '已取消下载' }; }
      const s = readSettings();
      s.simpleMode = false;
      s.modeNotice = 'full';
      writeSettings(s);
      fullUiMissingPrompt = false;
      try { fs.writeFileSync(modeChoiceFile(), JSON.stringify({ chosen: true })); } catch { /* 忽略 */ }
      modeChoicePending = false;
      modeSwitching = false;
      completeModeProgress('完整模式已就绪，正在重新启动…');
      setTimeout(relaunchApp, 650);
      return { success: true, restarting: true };
    } catch (e: any) {
      const msg = String(e?.message || e);
      const canceled = op !== modeOpSeq || msg.includes('取消');
      if (op === modeOpSeq) {
        modeSwitching = false;
        if (canceled) closeModeProgress();
        else failModeProgress(msg);
      }
      return canceled ? { success: false, canceled: true, error: '已取消下载，临时文件已清理' } : { success: false, error: msg };
    }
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
    modeOpSeq++;
    fullUiCtl?.abort();
    fullUiCtl = null;
    restoreState = { on: false, error: '' };
    modeSwitching = false;
    closeModeProgress();
    setTimeout(() => {
      if (fullUiCtl) return;
      try {
        for (const n of fs.readdirSync(os.tmpdir())) {
          if (n.startsWith('secure-transfer-full-ui-')) {
            try { fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true }); } catch { /* 忽略 */ }
          }
        }
      } catch { /* 忽略 */ }
    }, 1200);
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
  killShapeHelper();
});
app.on('will-quit', killShapeHelper);
