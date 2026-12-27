import React, { useMemo } from 'react';

/** 胶囊/圆角 SDF 法线位移贴图：中心中性灰不偏移，外圈边缘向内透镜折射 */
function buildLensMapDataUrl(): string {
  const N = 220;
  const canvas = document.createElement('canvas');
  canvas.width = N;
  canvas.height = N;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(N, N);
  const d = img.data;
  const hw = 0.5, hh = 0.5, r = 0.5;
  const sd = (x: number, y: number) => {
    const qx = Math.max(Math.abs(x) - (hw - r), 0);
    const qy = Math.max(Math.abs(y) - (hh - r), 0);
    return Math.hypot(qx, qy) + Math.min(Math.max(Math.abs(x) - (hw - r), Math.abs(y) - (hh - r)), 0) - r;
  };
  const bezel = 0.2;
  const eps = 0.0012;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const px = (x + 0.5) / N - hw;
      const py = (y + 0.5) / N - hh;
      const depth = -sd(px, py);
      let mag = 0;
      if (depth < bezel) {
        const t = Math.max(0, depth) / bezel;
        // 平滑边缘衰减（erf 近似），消除硬等高线环
        const smooth = 0.5 * (1 + Math.tanh(2.2 * (t - 0.55)));
        mag = Math.sqrt(Math.max(0, 1 - t * t)) * (1 - smooth * 0.25);
      }
      const gx = sd(px + eps, py) - sd(px - eps, py);
      const gy = sd(px, py + eps) - sd(px, py - eps);
      const gl = Math.hypot(gx, gy) || 1;
      const nx = -gx / gl, ny = -gy / gl;
      const i = (y * N + x) * 4;
      d[i] = Math.round(128 + nx * mag * 126);
      d[i + 1] = Math.round(128 + ny * mag * 126);
      d[i + 2] = 128;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/** 隐藏 SVG 透镜折射滤镜（Electron/Chromium backdrop-filter url() 支持，CSS @supports 自动回退） */
export const LiquidLensDefs: React.FC = () => {
  const mapUrl = useMemo(() => buildLensMapDataUrl(), []);
  if (!mapUrl) return null;
  return (
    <svg width="0" height="0" aria-hidden="true" style={{ position: 'fixed', width: 0, height: 0, pointerEvents: 'none', opacity: 0 }}>
      <defs>
        <filter id="st-lg-lens" filterUnits="objectBoundingBox" x="-0.05" y="-0.08" width="1.1" height="1.16" colorInterpolationFilters="sRGB">
          <feImage href={mapUrl} x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="map" />
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.2" result="blurred" />
          <feColorMatrix in="blurred" type="saturate" values="1.75" result="sat" />
          <feDisplacementMap in="sat" in2="map" scale="-21" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
  );
};
