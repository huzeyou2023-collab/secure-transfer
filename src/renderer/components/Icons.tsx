import React from 'react';

/**
 * 统一线稿图标：24x24 网格、1.8 描边、圆角线帽，currentColor 取色
 * 风格参考微信/QQ/抖音的线性图标，无 emoji、无自带底色
 */
export type IconName =
  | 'file' | 'paperclip' | 'mic' | 'folder' | 'stop' | 'lock'
  | 'user' | 'palette' | 'gear' | 'info' | 'download' | 'upload' | 'atom' | 'transfer'
  | 'emoji' | 'resume' | 'play'
  | 'bot' | 'search' | 'pin' | 'pushpin' | 'eye-off' | 'eye' | 'external' | 'more' | 'sparkles';

/** 纸飞机 Logo 图形：纯白剪影，轮廓与应用图标一致 */
export const ShieldGlyph: React.FC<{ size?: number }> = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M19.8 6.1 4.2 11l3.65 1.3.35 3.8 2.4-2.2 3.5 1.9Z" fill="currentColor" />
  </svg>
);

const S = {
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  fill: 'none',
};

const PATHS: Record<IconName, React.ReactNode> = {
  // 折角文档（微信式文件）
  file: (
    <>
      <path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z" {...S} />
      <path d="M13.5 3.5V8.5H19" {...S} />
      <path d="M9 13h6M9 16.5h6" {...S} />
    </>
  ),
  // 回形针（微信式附件）
  paperclip: (
    <path d="M20 12.2l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.2-8.2a3.5 3.5 0 0 1 5 5L10 18a2 2 0 0 1-2.8-2.8l7.2-7.2" {...S} />
  ),
  // 麦克风
  mic: (
    <>
      <rect x="9" y="3.5" width="6" height="11" rx="3" {...S} />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" {...S} />
      <path d="M12 18v2.5M8.5 20.5h7" {...S} />
    </>
  ),
  // 文件夹
  folder: (
    <path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" {...S} />
  ),
  // 停止
  stop: <rect x="7" y="7" width="10" height="10" rx="2" {...S} />,
  // 锁
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2.5" {...S} />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" {...S} />
      <circle cx="12" cy="15.2" r="1.2" {...S} />
    </>
  ),
  // 个人资料
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.5" {...S} />
      <path d="M5 20a7 7 0 0 1 14 0" {...S} />
    </>
  ),
  // 外观（调色板）
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.4 0 1.9-1.1 1.2-2-.7-1 .1-2.2 1.3-2.2H17a4.5 4.5 0 0 0 4.5-4.4C21.2 7 17.1 3.5 12 3.5z" {...S} />
      <circle cx="8" cy="10.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="11.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 齿轮
  gear: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" {...S} />
      <circle cx="12" cy="12" r="3.2" {...S} strokeWidth={1.7} />
    </>
  ),
  // 信息
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" {...S} />
      <path d="M12 11v5" {...S} />
      <circle cx="12" cy="8" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v10.5M7.5 10.5 12 15l4.5-4.5" {...S} />
      <path d="M5 19.5h14" {...S} />
    </>
  ),
  upload: (
    <>
      <path d="M12 20V9.5M7.5 13.5 12 9l4.5 4.5" {...S} />
      <path d="M5 4.5h14" {...S} />
    </>
  ),
  // 原子（物理引擎）
  atom: (
    <>
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <ellipse cx="12" cy="12" rx="9" ry="3.6" {...S} />
      <ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)" {...S} />
      <ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(-60 12 12)" {...S} />
    </>
  ),
  // 传输中心（双向交换箭头）
  transfer: (
    <>
      <path d="M4.5 8.5h10.5M12 5.5 15 8.5l-3 3" {...S} />
      <path d="M19.5 15.5H9M12 12.5 9 15.5l3 3" {...S} />
    </>
  ),
  // 表情（圆脸笑脸）
  emoji: (
    <>
      <circle cx="12" cy="12" r="8.5" {...S} />
      <circle cx="9" cy="10" r="1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="1" fill="currentColor" stroke="none" />
      <path d="M8.5 14.2c.9 1.2 2 1.8 3.5 1.8s2.6-.6 3.5-1.8" {...S} />
    </>
  ),
  // 断点续传：底部开口矩形（顶边裁掉）+ 中间向上箭头（箭头自开口伸出）
  resume: (    <>
      <path d="M6.2 8.6V15.6a1.2 1.2 0 0 0 1.2 1.2h9.2a1.2 1.2 0 0 0 1.2-1.2V8.6" {...S} />
      <path className="resume-arrow" d="M12 11.4V4.6M9.4 7 12 4.6l2.6 2.4" {...S} />
    </>
  ),
  // 播放（实心三角）
  play: <path d="M8.5 5.8v12.4c0 .8.9 1.3 1.6.9l9.2-6.2c.6-.4.6-1.4 0-1.8L10.1 4.9c-.7-.4-1.6.1-1.6.9z" fill="currentColor" stroke="none" />,
  bot: (
    <>
      <rect x="4" y="7.5" width="16" height="12" rx="3.5" {...S} />
      <path d="M12 4v3.5M8.8 13h.01M15.2 13h.01M9 16.5h6" {...S} />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" {...S} />
      <path d="m15.5 15.5 4.5 4.5" {...S} />
    </>
  ),
  pin: (
    <>
      <path d="m9 4 6 0 1 6 3 2v1.5H5V12l3-2z" {...S} />
      <path d="M12 13.5V20" {...S} />
    </>
  ),
  pushpin: (
    <g transform="rotate(45 12 12)">
      <path className="pushpin-head" d="m9 4 6 0 1 6 3 2v1.5H5V12l3-2z" {...S} />
      <path d="M12 13.5V20" {...S} />
    </g>
  ),
  'eye-off': (
    <>
      <path d="M3 4.5 21 19.5M10.5 6c-4.2.4-6.8 3.8-7.5 6 1 2.6 3.8 6 9 6 1.8 0 3.3-.4 4.6-1M13.5 6.2C17.8 6.5 20.5 10 21 12c-.4 1-1.1 2.3-2.2 3.4" {...S} />
    </>
  ),
  'eye': (
    <>
      <path d="M2.5 12C4.2 7.5 7.6 5 12 5s7.8 2.5 9.5 7c-1.7 4.5-5.1 7-9.5 7s-7.8-2.5-9.5-7Z" {...S} />
      <circle cx="12" cy="12" r="3.2" {...S} />
    </>
  ),
  external: (
    <>
      <path d="M13.5 4H20v6.5M20 4l-8 8" {...S} />
      <path d="M19 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4.5" {...S} />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  sparkles: (
    <>
      <path d="m12 3 1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7z" {...S} />
      <path d="M19 15v5M16.5 17.5h5" {...S} />
    </>
  ),
};

export const Icon: React.FC<{ name: IconName; size?: number }> = ({ name, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {PATHS[name]}
  </svg>
);
