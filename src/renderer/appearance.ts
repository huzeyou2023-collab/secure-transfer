/**
 * 外观（Liquid Glass v3）参数模型
 * ────────────────────────────────────────────────────────────
 * 参照 macOS 26 Tahoe / macOS 27 的 Liquid Glass：
 *   · 白色为底（白底不透明窗口，避免 DWM 合成穿透）
 *   · 背景为马卡龙粉彩；可调浓度 / 不透明度
 *   · 玻璃面板 = 模糊 + 饱和 + 镜面高光 + 边缘提亮 + 柔和投影
 *   · 全局超椭圆 squircle（corner-shape），圆角可调（更大更明显）
 * 所有参数均可在「设置 → 外观」独立页调整，持久化在 settings.json。
 */

import { setShadowStrength } from './shadowfx';
import { scheduledDark, type DaySchedule } from '../shared/theme-time';

/** 主题模式：手动浅色 / 手动深色 / 跟随系统 / 跟随时间 */
export type ThemeMode = 'light' | 'dark' | 'system' | 'time';

export interface Appearance {
  /** 背景色（#rrggbb，马卡龙预设或取色器自定义） */
  background: string;
  /** 背景浓度 0–100：0 近乎纯白，100 马卡龙色最饱和 */
  intensity: number;
  /** 窗口不透明度 20–100%，由 Electron 原生窗口合成，Windows/macOS 行为一致 */
  opacity: number;
  /** 毛玻璃强度 0–60px */
  blur: number;
  /** 窗口圆角 8–48px（窗口化与全屏统一使用；全屏时四角由纯黑填充） */
  radius: number;
  /** 强调色 #rrggbb */
  accent: string;
  /** 玻璃镜面高光强度 0–100 */
  specular: number;
  /** 玻璃投影强度 0–100（物理光影强度） */
  shadow: number;
  /** 主题模式：light 手动浅色 / dark 手动深色 / system 跟随系统 / time 跟随自定义时间或日出日落 */
  theme: ThemeMode;
  dayStart: string;
  nightStart: string;
  useSunTimes: boolean;
  lat: number | null;
  lon: number | null;
  geoLabel: string;
  /** 整体外观主题：windows 原生材质 / macos 代码模拟 */
  themeStyle: 'windows' | 'macos';
  /** 兼容旧字段：由 themeStyle 派生 */
  windowControls: 'mac' | 'win';
  /** 最大化时隐藏任务栏（全屏覆盖） */
  hideTaskbarOnMax: boolean;
}

interface ColorPreset {
  id: string;
  name: string;
  hex: string;
}

/** 马卡龙背景预设（30 色，低饱和粉彩；白底友好） */
export const BACKGROUND_PRESETS: ColorPreset[] = [
  { id: 'sakura', name: '樱花粉', hex: '#ffe3ec' },
  { id: 'peach', name: '蜜桃', hex: '#ffdcc9' },
  { id: 'apricot', name: '杏橙', hex: '#ffe3c2' },
  { id: 'lemon', name: '柠檬', hex: '#fff3bf' },
  { id: 'lime', name: '青柠', hex: '#d9f5d6' },
  { id: 'matcha', name: '抹茶', hex: '#dff0c8' },
  { id: 'mint', name: '薄荷', hex: '#cff1e1' },
  { id: 'seasalt', name: '海盐', hex: '#cfeff7' },
  { id: 'sky', name: '天空蓝', hex: '#d6ebff' },
  { id: 'haze', name: '雾霾蓝', hex: '#dce4fa' },
  { id: 'blueberry', name: '蓝莓', hex: '#d9e1ff' },
  { id: 'lavender', name: '薰衣草', hex: '#e3daff' },
  { id: 'wisteria', name: '紫藤', hex: '#efe1f7' },
  { id: 'rose', name: '玫瑰', hex: '#fbd9e8' },
  { id: 'coral', name: '珊瑚', hex: '#ffd8d2' },
  { id: 'milkcoffee', name: '奶咖', hex: '#f0e4d8' },
  { id: 'oat', name: '燕麦', hex: '#f5ebdd' },
  { id: 'cream', name: '奶油白', hex: '#fbf6ee' },
  { id: 'silver', name: '银灰', hex: '#eef1f5' },
  { id: 'lake', name: '湖水绿', hex: '#cbe9e4' },
  { id: 'melon', name: '蜜瓜', hex: '#ffe9c7' },
  { id: 'grape', name: '葡萄', hex: '#ead9f7' },
  { id: 'mist', name: '晨雾', hex: '#eef3fa' },
  { id: 'azure', name: '天青', hex: '#d3eef9' },
  { id: 'honey', name: '蜜糖', hex: '#ffebcb' },
  { id: 'blush', name: '桃粉', hex: '#ffe6dc' },
  { id: 'aqua', name: '薄荷蓝', hex: '#d2f0ed' },
  { id: 'lilac', name: '雾紫', hex: '#e8ddf5' },
  { id: 'periwinkle', name: '长春花', hex: '#e0e6ff' },
  { id: 'white', name: '纯白', hex: '#ffffff' },
];

/** 强调色预设（macOS 26/27 系统色，浅色模式） */
export const ACCENT_PRESETS: ColorPreset[] = [
  { id: 'blue', name: '系统蓝', hex: '#3b5dfe' },
  { id: 'indigo', name: '靛蓝', hex: '#6c7cf2' },
  { id: 'purple', name: '紫', hex: '#9b6ef3' },
  { id: 'pink', name: '粉', hex: '#f26d7d' },
  { id: 'red', name: '红', hex: '#ef6a5b' },
  { id: 'orange', name: '橙', hex: '#f59e52' },
  { id: 'yellow', name: '黄', hex: '#e5b53a' },
  { id: 'green', name: '绿', hex: '#46b97a' },
  { id: 'mint', name: '薄荷', hex: '#35b8aa' },
  { id: 'teal', name: '青绿', hex: '#3eb5c6' },
  { id: 'cyan', name: '青', hex: '#4aa3e8' },
  { id: 'brown', name: '棕', hex: '#b59484' },
  { id: 'graphite', name: '石墨', hex: '#8e95a5' },
  { id: 'brand', name: '品牌蓝', hex: '#6e8ef7' },
];

/** 旧版（v4.2）预设 id → 新马卡龙色 */
const LEGACY_BACKGROUNDS: Record<string, string> = {
  aurora: '#dce4fa',
  violet: '#e3daff',
  mint: '#cff1e1',
  sand: '#f5ebdd',
  rose: '#fbd9e8',
};

export const DEFAULT_APPEARANCE: Appearance = {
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

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function normHex(v: unknown, fallback: string): string {
  if (typeof v === 'string' && HEX_RE.test(v.trim())) return v.trim().toLowerCase();
  return fallback;
}

/** 补全 / 夹取外观参数（兼容 v4.2 旧 settings.json） */
const LEGACY_ACCENT_MAP: Record<string, string> = {
  '#0088ff': '#3b5dfe',
  '#6155f5': '#3b5dfe',
  '#cb30e0': '#9b6ef3',
  '#ff2d55': '#f26d7d',
  '#ff383c': '#ef6a5b',
  '#ff8d28': '#f59e52',
  '#ffcc00': '#e5b53a',
  '#34c759': '#46b97a',
  '#00c8b3': '#35b8aa',
  '#00c3d0': '#3eb5c6',
  '#00c0e8': '#4aa3e8',
  '#ac7f5e': '#b59484',
  '#8e8e93': '#8e95a5',
  '#5b7cfa': '#6e8ef7',
  '#007aff': '#3b5dfe'
};

function migrateAccent(hex: string): string {
  return LEGACY_ACCENT_MAP[String(hex || '').toLowerCase()] || hex;
}

export function normalizeAppearance(a?: Partial<Appearance> | null): Appearance {
  const src: any = a || {};
  let background = normHex(src.background, '');
  // v4.2 无 background 字段（只有 backgroundId）→ 视为旧版，外观整体迁移到 v5 默认值
  const legacy = !background;
  if (legacy) {
    background = LEGACY_BACKGROUNDS[src.backgroundId] || DEFAULT_APPEARANCE.background;
  }
  const pick = (v: unknown, def: number) => (legacy ? def : Number(v ?? def));
  const theme = legacy || !src.theme ? DEFAULT_APPEARANCE.theme : src.theme;
  return {
    background,
    intensity: clamp(pick(src.intensity, DEFAULT_APPEARANCE.intensity), 0, 100),
    opacity: clamp(pick(src.opacity, DEFAULT_APPEARANCE.opacity), 0.2, 1),
    blur: clamp(pick(src.blur, DEFAULT_APPEARANCE.blur), 0, 60),
    radius: clamp(pick(src.radius, DEFAULT_APPEARANCE.radius), 8, 48),
    accent: migrateAccent(normHex(src.accent, DEFAULT_APPEARANCE.accent)),
    specular: clamp(pick(src.specular, DEFAULT_APPEARANCE.specular), 0, 100),
    shadow: clamp(pick(src.shadow, DEFAULT_APPEARANCE.shadow), 0, 100),
    theme: theme === 'dark' || theme === 'system' || theme === 'time' ? theme : 'light',
    dayStart: typeof src.dayStart === 'string' ? src.dayStart : DEFAULT_APPEARANCE.dayStart,
    nightStart: typeof src.nightStart === 'string' ? src.nightStart : DEFAULT_APPEARANCE.nightStart,
    useSunTimes: !!src.useSunTimes,
    lat: Number.isFinite(Number(src.lat)) ? Number(src.lat) : null,
    lon: Number.isFinite(Number(src.lon)) ? Number(src.lon) : null,
    geoLabel: typeof src.geoLabel === 'string' ? src.geoLabel : '',
    themeStyle: src.themeStyle === 'macos' ? 'macos' : 'windows',
    windowControls: src.themeStyle === 'macos' ? 'mac' : 'win',
    hideTaskbarOnMax: !!src.hideTaskbarOnMax,
  };
}

/* ── 颜色工具 ───────────────────────────────────────────── */

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex(r: number, g: number, b: number): string {
  const f = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${f(r)}${f(g)}${f(b)}`;
}

/** 把颜色与白色混合：amount=0 原色，amount=1 纯白 */
function mixWhite(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.min(1, Math.max(0, amount));
  return rgbToHex(r + (255 - r) * a, g + (255 - g) * a, b + (255 - b) * a);
}

/** 深色基底（蓝黑）：所有深色渐变都压向这一族色，保留背景色相 */
const DARK_BASE: [number, number, number] = [16, 19, 28];

/** 把颜色与深色基底混合：amount=0 原色，amount=1 纯深基底 */
function mixDark(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.min(1, Math.max(0, amount));
  return rgbToHex(
    r + (DARK_BASE[0] - r) * a,
    g + (DARK_BASE[1] - g) * a,
    b + (DARK_BASE[2] - b) * a,
  );
}

/** 解析主题模式为实际深浅；时间模式支持自定义昼夜时刻或当地日出日落 */
export function resolveTheme(mode: ThemeMode | undefined, schedule?: DaySchedule | null): 'light' | 'dark' {
  if (mode === 'dark') return 'dark';
  if (mode === 'system') {
    try {
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch { return 'light'; }
  }
  if (mode === 'time') return scheduledDark(new Date(), schedule) ? 'dark' : 'light';
  return 'light';
}

/** 生成背景 CSS（马卡龙粉彩 + 柔光；深色模式锁定纯黑，不随背景色/主题色变化，OLED 省电） */
export function buildBackgroundCss(a: Appearance, theme: 'light' | 'dark' = 'light'): string {
  if (theme === 'dark') return '#000000';
  const s = a.intensity / 100;
  const glowA = mixWhite(a.background, 0.10 - 0.10 * s);
  const glowB = mixWhite(a.background, 0.32 - 0.20 * s);
  const mid = mixWhite(a.background, 0.52 - 0.42 * s);
  const bottom = mixWhite(a.background, 0.72 - 0.42 * s);
  return [
    `radial-gradient(1200px 700px at 12% -16%, ${glowA} 0%, transparent 64%)`,
    `radial-gradient(940px 560px at 94% -8%, ${glowB} 0%, transparent 60%)`,
    `radial-gradient(820px 500px at 58% 120%, ${mixWhite(a.background, 0.48 - 0.28 * s)} 0%, transparent 68%)`,
    `linear-gradient(163deg, ${mixWhite(a.background, 0.28 - 0.18 * s)} 0%, ${mid} 56%, ${bottom} 100%)`,
  ].join(', ');
}

/** 主题监听：system 模式监听系统深浅变化；time 模式每分钟重算；变化时整体重应用 */
let themeWatcher: { cleanup: () => void } | null = null;
let lastApplied: Appearance | null = null;

/**
 * 折射 shader 用背景色（WebGL 玻璃层重建背景渐变的 4 个关键色）
 * applyAppearance 时按当前主题计算好存这里，GlassRenderer 直接读取。
 */
export interface ShaderBg {
  a: [number, number, number];   // 左上角光晕色
  b: [number, number, number];   // 右上角光晕色
  mid: [number, number, number]; // 中段主色
  bottom: [number, number, number]; // 底部主色
}
let shaderBg: ShaderBg = { a: [220, 228, 250], b: [214, 224, 250], mid: [205, 214, 240], bottom: [180, 190, 220] };

/** 读取当前 shader 背景色（未应用外观时返回默认） */
export function getShaderBg(): ShaderBg {
  return shaderBg;
}

function watchTheme(a: Appearance): void {
  themeWatcher?.cleanup();
  themeWatcher = null;
  if (a.theme === 'system') {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onChange = () => { if (lastApplied) applyAppearance(lastApplied); };
    try { mq?.addEventListener?.('change', onChange); } catch { try { (mq as any)?.addListener?.(onChange); } catch {} }
    themeWatcher = { cleanup: () => { try { mq?.removeEventListener?.('change', onChange); } catch {} } };
  } else if (a.theme === 'time') {
    const timer = window.setInterval(() => { if (lastApplied) applyAppearance(lastApplied); }, 60_000);
    themeWatcher = { cleanup: () => window.clearInterval(timer) };
  }
}

/** 把外观参数写到 CSS 变量（全局立即生效） */
export function applyAppearance(a: Appearance): void {
  const root = document.documentElement;
  const spec = a.specular / 100;
  const sh = a.shadow / 100;
  const theme = resolveTheme(a.theme, a);
  // 深色模式玻璃更扁平：增强玻璃层透明度与高光，保证 Liquid Glass 质感
  const glassSpec = theme === 'dark' ? Math.min(1, spec * 1.22) : spec;
  const prevStyle = lastApplied?.themeStyle;

  root.dataset.theme = theme;
  root.dataset.themeStyle = a.themeStyle;
  lastApplied = a;
  watchTheme(a);

  root.style.setProperty('--app-bg', buildBackgroundCss(a, theme));
  // 折射 shader 背景色（与 --app-bg 同源，供 WebGL 玻璃层重建）
  {
    const s = a.intensity / 100;
    const to = (c: string) => { const [r, g, b] = hexToRgb(c); return [r, g, b] as [number, number, number]; };
    if (theme === 'dark') {
      // 深色锁纯黑：折射玻璃层的背景采样同样给纯黑
      shaderBg = { a: [0, 0, 0], b: [0, 0, 0], mid: [0, 0, 0], bottom: [0, 0, 0] };
    } else {
      shaderBg = {
        a: to(mixWhite(a.background, 0.10 - 0.10 * s)),
        b: to(mixWhite(a.background, 0.32 - 0.20 * s)),
        mid: to(mixWhite(a.background, 0.52 - 0.42 * s)),
        bottom: to(mixWhite(a.background, 0.72 - 0.42 * s)),
      };
    }
  }
  // 不透明度交给原生窗口合成，避免只淡化背景、文字和控件却保持不透明。
  root.style.setProperty('--app-opacity', '1');
  {
    const s = a.intensity / 100;
    const rgba = (hex: string, alpha: number) => {
      const [r, g, b] = hexToRgb(hex);
      return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
    };
    if (theme === 'dark') {
      root.style.setProperty('--app-tint-soft', `rgba(8, 10, 16, ${(0.5 + 0.18 * s).toFixed(3)})`);
      root.style.setProperty('--app-tint', `rgba(6, 8, 14, ${(0.58 + 0.18 * s).toFixed(3)})`);
    } else {
      root.style.setProperty('--app-tint-soft', rgba(mixWhite(a.background, 0.30 - 0.20 * s), 0.20 + 0.12 * s));
      root.style.setProperty('--app-tint', rgba(mixWhite(a.background, 0.40 - 0.24 * s), 0.28 + 0.14 * s));
    }
  }
  try { void (window as any).api?.setWindowOpacity?.(a.opacity); } catch { /* 忽略 */ }
  root.style.setProperty('--glass-blur', `${a.blur}px`);
  root.style.setProperty('--app-radius', `${a.radius}px`);
  // 窗口圆角严格等于滑块值；内层大面板小于外壳；内边距随半径增大往里收，防止角部顶穿裁切
  const r = a.radius;
  root.style.setProperty('--r-window', `${r}px`);
  root.style.setProperty('--r-xl', `${Math.max(14, Math.round(r * 1.15))}px`);
  root.style.setProperty('--r-card', `${Math.max(12, Math.round(r * 0.95))}px`);
  root.style.setProperty('--r-lg', `${r}px`);
  // Windows 原生三键模式外框由系统窗口区域裁剪不留内缩边；macOS 皮肤透明无边框窗口留出透明外圈给圆角与投影
  root.style.setProperty('--win-pad', '0px');
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const isMacStyle = a.themeStyle === 'macos';
  const rc = isMacStyle
    ? (r <= 20 ? 9 + (8 * (r - 8)) / 12 : 17 + (6 * (r - 20)) / 28)
    : (r <= 20 ? 7 + (7 * (r - 8)) / 12 : 14 + (6 * (r - 20)) / 28);
  const ri = r <= 20 ? 7 + (5 * (r - 8)) / 12 : 12 + (4 * (r - 20)) / 28;
  const rs = r <= 20 ? 9 + (5 * (r - 8)) / 12 : 14 + (6 * (r - 20)) / 28;
  root.style.setProperty('--r-md', `${r}px`);
  root.style.setProperty('--r-ctrl', `${r1(rc)}px`);
  root.style.setProperty('--r-icon', `${r1(ri)}px`);
  root.style.setProperty('--r-sm', `${r1(rs)}px`);
  root.style.setProperty('--r-xs', `${r1(Math.max(6, rs * 0.65))}px`);
  root.style.setProperty('--accent', a.accent);
  {
    const [ar, ag, ab] = hexToRgb(a.accent);
    root.style.setProperty('--accent-rgb', `${ar}, ${ag}, ${ab}`);
  }
  root.style.setProperty('--on-accent', luminance(a.accent) > 168 ? '#1b1b1b' : '#ffffff');

  // 窗口轮廓与悬浮投影跟随背景不透明度：拉低不透明度时同步变淡，
  // 避免透明窗口上残留白色内轮廓和四角投影（低不透明度「两个角」根因）
  {
    const o = a.opacity;
    // 只保留顶部高光与投影，不再画整圈白色内外描边（低不透明度「四角残留 / 一圈白边」根因）
    root.style.setProperty('--win-shadow', theme === 'dark'
      ? [
        `0 22px 52px -12px rgba(0, 0, 0, ${(0.55 * o).toFixed(3)})`,
        `0 8px 22px -8px rgba(0, 0, 0, ${(0.38 * o).toFixed(3)})`,
        `inset 0 1.5px 2px rgba(var(--w-rgb), ${(0.12 * o).toFixed(3)})`,
      ].join(', ')
      : [
        `0 22px 52px -12px rgba(16, 24, 56, ${(0.42 * o).toFixed(3)})`,
        `0 8px 22px -8px rgba(16, 24, 56, ${(0.26 * o).toFixed(3)})`,
        `inset 0 1.5px 2px rgba(var(--w-rgb), ${(0.24 * o).toFixed(3)})`,
      ].join(', '));
  }

  // 玻璃材质层次（高光 / 底色透明度 / 投影）→ 数值由 JS 计算，CSS 直接消费
  root.style.setProperty('--glass-alpha', (0.18 + 0.30 * glassSpec).toFixed(3));
  root.style.setProperty('--glass-alpha-strong', (0.34 + 0.34 * glassSpec).toFixed(3));
  root.style.setProperty('--glass-sheen', (0.30 + 0.55 * glassSpec).toFixed(3));
  root.style.setProperty('--glass-edge', (0.45 + 0.45 * glassSpec).toFixed(3));
  root.style.setProperty('--shadow-a', (0.10 + 0.24 * sh).toFixed(3));
  root.style.setProperty('--shadow-b', (0.05 + 0.14 * sh).toFixed(3));
  root.style.setProperty('--shadow-float-a', (0.12 + 0.22 * sh).toFixed(3));
  root.style.setProperty('--shadow-float-b', (0.08 + 0.16 * sh).toFixed(3));
  root.style.setProperty('--shadow-lift', `${(1 + 2.2 * sh).toFixed(1)}px`);
  root.style.setProperty('--lift', `${(1 + 1.6 * sh).toFixed(1)}px`);

  // 物理光影：双光源阴影强度跟随「悬浮投影」设置
  setShadowStrength(a.shadow);

  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';

  root.dataset.winControls = a.windowControls;
  if (prevStyle !== a.themeStyle) {
    try { (window as any).api?.setThemeStyle?.(a.themeStyle); } catch { /* 忽略 */ }
  }
  // 同步系统原生三键（titleBarOverlay）的亮暗主题
  try { (window as any).api?.setTitlebarTheme?.(theme); } catch { /* 忽略 */ }

  // 任务栏 / 窗口 / 托盘图标：底色跟随主题色，白色纸飞机剪影
  scheduleAppIcon(a.accent);
}

/* ── 应用图标（运行时动态绘制：底色 = 主题色，白色纸飞机） ── */

/** 感知亮度（0–255）：Y = 0.299R + 0.587G + 0.114B */
function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** 纸飞机轮廓（24×24 网格，机头指向右上） */
const PLANE_PATH = 'M19.8 6.1 4.2 11l3.65 1.3.35 3.8 2.4-2.2 3.5 1.9Z';

function drawBrandIcon(accent: string, size: number): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const u = size / 256;

  // 超椭圆圆角方形（squircle 近似：圆角 23%）
  const r = size * 0.225;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, r);
  ctx.clip();

  // 底色：主题色渐变，整体调浅并降低底部压暗
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, mixWhite(accent, 0.38));
  grad.addColorStop(0.55, mixWhite(accent, 0.20));
  grad.addColorStop(1, mixWhite(accent, 0.08));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // 白色纸飞机剪影：轻微投影提升立体感
  ctx.save();
  ctx.translate(size * 0.5, size * 0.5);
  ctx.scale(u * 10.4, u * 10.4);
  ctx.translate(-12, -11.4);
  const plane = new Path2D(PLANE_PATH);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
  ctx.shadowBlur = 3 * (size / 256);
  ctx.shadowOffsetY = 1.4 * (size / 256);
  ctx.fillStyle = '#ffffff';
  ctx.fill(plane);
  ctx.restore();

  return c.toDataURL('image/png');
}

/** 在 256×256 画布上绘制应用图标并返回 dataURL（底色为主题色，白色纸飞机） */
export function drawAppIcon(accent: string, size = 256): string {
  return drawBrandIcon(accent, size);
}

/** 界面内品牌图与任务栏/托盘/窗口图标共用同一份绘制结果，确保取色一致 */
export function drawDisplayIcon(accent: string, size = 256): string {
  return drawAppIcon(accent, size);
}

let iconTimer: number | undefined;
/** 主题色变化后 120ms 防抖同步图标（IPC 通知主进程 setIcon） */
function scheduleAppIcon(accent: string): void {
  window.dispatchEvent(new CustomEvent('st-app-icon', { detail: accent }));
  window.clearTimeout(iconTimer);
  iconTimer = window.setTimeout(() => {
    try {
      (window as any).api?.setAppIcon?.(drawAppIcon(accent), accent);
    } catch { /* 忽略 */ }
  }, 120);
}
