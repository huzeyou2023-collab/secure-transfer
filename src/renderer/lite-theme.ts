export type LiteTheme = 'light' | 'dark';

const PLANE = 'M19.8 6.1 4.2 11l3.65 1.3.35 3.8 2.4-2.2 3.5 1.9Z';

export function drawLiteIcon(theme: LiteTheme, size = 256): string {
  const dark = theme === 'dark';
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const r = size * 0.225;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, r);
  ctx.fillStyle = dark ? '#000' : '#fff';
  ctx.fill();
  ctx.lineWidth = Math.max(2, size * 0.012);
  ctx.strokeStyle = dark ? '#3a3a3a' : '#c8c8c8';
  ctx.stroke();
  ctx.save();
  ctx.translate(size * 0.5, size * 0.5);
  ctx.scale(size / 24.6, size / 24.6);
  ctx.translate(-12, -11.4);
  ctx.fillStyle = dark ? '#fff' : '#000';
  ctx.fill(new Path2D(PLANE));
  ctx.restore();
  return c.toDataURL('image/png');
}

export function applyLiteTheme(theme: LiteTheme): void {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.liteTheme = t;
  const api = (window as any).api;
  api?.setTitlebarTheme?.(t);
  api?.setAppIcon?.(drawLiteIcon(t));
}
