import React, { useEffect, useRef, useState } from 'react';
import './AvatarCropModal.css';

const BOX = 300;
const OUT = 512;

interface Props {
  src: string;
  onCancel: () => void;
  onConfirm: (png: string) => void;
}

/** 头像裁剪：固定方形取景框，拖动定位 + 滑动缩放，导出 512×512 PNG */
export const AvatarCropModal: React.FC<Props> = ({ src, onCancel, onConfirm }) => {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ pid: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const base = img ? Math.max(BOX / img.naturalWidth, BOX / img.naturalHeight) : 1;
  const scale = base * zoom;
  const dw = img ? img.naturalWidth * scale : 0;
  const dh = img ? img.naturalHeight * scale : 0;

  const clampOff = (x: number, y: number, w: number, h: number) => ({
    x: Math.min(0, Math.max(BOX - w, x)),
    y: Math.min(0, Math.max(BOX - h, y)),
  });

  useEffect(() => {
    const i = new Image();
    i.onload = () => {
      const s = Math.max(BOX / i.naturalWidth, BOX / i.naturalHeight);
      const w = i.naturalWidth * s;
      const h = i.naturalHeight * s;
      setImg(i);
      setZoom(1);
      setOff({ x: (BOX - w) / 2, y: (BOX - h) / 2 });
    };
    i.src = src;
    return () => { i.onload = null; };
  }, [src]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || d.pid !== e.pointerId || !img) return;
      e.preventDefault();
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      setOff(clampOff(d.ox + (e.clientX - d.sx), d.oy + (e.clientY - d.sy), w, h));
    };
    const up = () => { dragRef.current = null; setDragging(false); };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [img, scale]);

  const onDown = (e: React.PointerEvent) => {
    if (!img || e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { pid: e.pointerId, sx: e.clientX, sy: e.clientY, ox: off.x, oy: off.y };
    setDragging(true);
  };

  const changeZoom = (v: number) => {
    if (!img) return;
    const nz = Math.min(3, Math.max(1, v));
    const k = nz / zoom;
    const w = img.naturalWidth * base * nz;
    const h = img.naturalHeight * base * nz;
    const nx = BOX / 2 - (BOX / 2 - off.x) * k;
    const ny = BOX / 2 - (BOX / 2 - off.y) * k;
    setZoom(nz);
    setOff(clampOff(nx, ny, w, h));
  };

  const confirm = () => {
    if (!img) return;
    const c = document.createElement('canvas');
    c.width = OUT;
    c.height = OUT;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const sx = -off.x / scale;
    const sy = -off.y / scale;
    const sw = BOX / scale;
    const sh = BOX / scale;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, OUT, OUT);
    onConfirm(c.toDataURL('image/png'));
  };

  return (
    <div
      className="avatar-crop-mask"
      role="dialog"
      aria-modal="true"
      aria-label="裁剪头像"
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="avatar-crop-card" onClick={(e) => e.stopPropagation()}>
        <div className="avatar-crop-title">裁剪头像</div>
        <div
          className={`avatar-crop-box${dragging ? ' dragging' : ''}`}
          onPointerDown={onDown}
        >
          {img ? (
            <img
              src={src}
              alt=""
              draggable={false}
              style={{ left: off.x, top: off.y, width: dw, height: dh }}
            />
          ) : (
            <span className="avatar-crop-loading">正在加载图片…</span>
          )}
          <span className="avatar-crop-frame" />
        </div>
        <div className="avatar-crop-zoom">
          <span>缩放</span>
          <input
            type="range"
            min={1}
            max={3}
            step={0.01}
            value={zoom}
            disabled={!img}
            onChange={(e) => changeZoom(Number(e.target.value))}
          />
          <span className="avatar-crop-pct">{Math.round(zoom * 100)}%</span>
        </div>
        <div className="avatar-crop-hint">按住图片拖动调整位置，滑动缩放；框内为最终头像。</div>
        <div className="avatar-crop-actions">
          <button className="avatar-crop-btn" onClick={onCancel}>取消</button>
          <button className="avatar-crop-btn primary" disabled={!img} onClick={confirm}>使用此头像</button>
        </div>
      </div>
    </div>
  );
};