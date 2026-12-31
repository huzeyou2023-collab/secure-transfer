import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface LiquidSegOption<T extends string | number = string> {
  value: T;
  label: React.ReactNode;
}

interface Props<T extends string | number = string> {
  options: LiquidSegOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  ariaLabel?: string;
}

type Box = { x: number; y: number; w: number; h: number };

function isWinSkin() {
  return typeof document !== 'undefined' && document.documentElement.dataset.winControls === 'win';
}

export function LiquidSeg<T extends string | number = string>({ options, value, onChange, className, ariaLabel }: Props<T>) {
  const activeIdx = Math.max(0, options.findIndex((o) => o.value === value));
  const wrapRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [boxes, setBoxes] = useState<Box[]>([]);
  const [nearIdx, setNearIdx] = useState(activeIdx);
  const [dragging, setDragging] = useState(false);
  const [pressing, setPressing] = useState(false);
  const [winClassic, setWinClassic] = useState(isWinSkin);

  useEffect(() => {
    const sync = () => setWinClassic(isWinSkin());
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-win-controls'] });
    return () => mo.disconnect();
  }, []);

  const pRef = useRef({
    x: 0, y: 0, w: 60, h: 28, vx: 0, vy: 0,
    sx: 0, sqV: 0,
    tx: 0, ty: 0, tw: 60, th: 28,
    raf: 0, lastT: 0, initialized: false,
    pointerId: -1, startX: 0, rawX: 0,
    moved: false, activeDrag: false, suppressClick: false,
    suppressTimer: 0 as unknown as ReturnType<typeof setTimeout>,
  });

  const applyThumb = () => {
    const p = pRef.current;
    const el = thumbRef.current;
    if (!el) return;
    const scaleX = Math.max(0.8, Math.min(1.26, 1 + p.sx));
    const scaleY = 1 / Math.sqrt(scaleX);
    el.style.width = `${p.w.toFixed(2)}px`;
    el.style.height = `${p.h.toFixed(2)}px`;
    el.style.transform = `translate3d(${p.x.toFixed(3)}px, ${p.y.toFixed(3)}px, 0) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;
    el.setAttribute('data-thumb-x', p.x.toFixed(2));
  };

  const bounds = useCallback((list: Box[]) => {
    if (!list.length) return { min: 0, max: 0 };
    const f = list[0], l = list[list.length - 1];
    return { min: f.x, max: l.x + l.w - f.w };
  }, []);

  const nearestFromX = useCallback((centerX: number, list: Box[]) => {
    let best = 0, bestD = Infinity;
    list.forEach((b, i) => {
      const d = Math.abs(b.x + b.w / 2 - centerX);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }, []);

  const cleanupWindow = () => {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('keydown', onKeyDown);
  };

  const step = (now: number) => {
    const p = pRef.current;
    const dtRaw = p.lastT ? (now - p.lastT) / 1000 : 1 / 60;
    p.lastT = now;
    const dt = Math.min(0.05, Math.max(0.004, dtRaw));
    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    const k = p.activeDrag ? 860 : 410;
    const c = p.activeDrag ? 52 : 21;
    const { min, max } = bounds(boxes.length ? boxes : [{ x: p.tx, y: 4, w: p.tw, h: p.th }]);
    for (let i = 0; i < steps; i++) {
      p.vx += (k * (p.tx - p.x) - c * p.vx) * h;
      p.x += p.vx * h;
      p.vy += (k * (p.ty - p.y) - c * p.vy) * h;
      p.y += p.vy * h;
      if (p.x < min) {
        p.x = min;
        if (p.vx < -20) { p.sqV -= Math.min(5, -p.vx * 0.016); p.vx = -p.vx * 0.34; } else if (p.vx < 0) p.vx = 0;
      } else if (p.x > max) {
        p.x = max;
        if (p.vx > 20) { p.sqV -= Math.min(5, p.vx * 0.016); p.vx = -p.vx * 0.34; } else if (p.vx > 0) p.vx = 0;
      }
      p.sqV += (540 * (0 - p.sx) - 16 * p.sqV) * h;
      p.sx += p.sqV * h;
    }
    const wRate = Math.min(1, dt * 20), hRate = Math.min(1, dt * 20);
    p.w += (p.tw - p.w) * wRate;
    p.h += (p.th - p.h) * hRate;
    applyThumb();

    const settled = !p.activeDrag && Math.abs(p.tx - p.x) < 0.05 && Math.abs(p.vx) < 2.5 && Math.abs(p.ty - p.y) < 0.05 && Math.abs(p.tw - p.w) < 0.05 && Math.abs(p.sx) < 0.004 && Math.abs(p.sqV) < 0.05;
    if (settled) {
      p.x = p.tx; p.y = p.ty; p.w = p.tw; p.h = p.th; p.vx = 0; p.vy = 0; p.sx = 0; p.sqV = 0;
      applyThumb();
      p.raf = 0; p.lastT = 0;
      return;
    }
    p.raf = requestAnimationFrame(step);
  };

  const startLoop = useCallback(() => {
    const p = pRef.current;
    if (!p.raf) { p.lastT = 0; p.raf = requestAnimationFrame(step); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes]);

  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return [] as Box[];
    const wr = wrap.getBoundingClientRect();
    const list = Array.from(wrap.querySelectorAll<HTMLElement>('.seg-item')).map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left - wr.left, y: r.top - wr.top, w: r.width, h: r.height };
    });
    setBoxes(list);
    return list;
  }, []);

  React.useLayoutEffect(() => {
    measure();
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [measure, options.length, winClassic]);

  useEffect(() => {
    if (winClassic) {
      const p = pRef.current;
      if (p.raf) { cancelAnimationFrame(p.raf); p.raf = 0; }
      p.activeDrag = false; p.moved = false; setDragging(false); setPressing(false);
      cleanupWindow();
      const g = boxes[activeIdx];
      const el = thumbRef.current;
      if (g && el) {
        el.style.width = `${g.w.toFixed(2)}px`;
        el.style.height = `${g.h.toFixed(2)}px`;
        el.style.transform = `translate3d(${g.x.toFixed(2)}px, ${g.y.toFixed(2)}px, 0)`;
        el.setAttribute('data-thumb-x', g.x.toFixed(2));
      }
      return;
    }
    if (!boxes[activeIdx]) return;
    const p = pRef.current;
    if (p.activeDrag) return;
    const g = boxes[activeIdx];
    p.tx = g.x; p.ty = g.y; p.tw = g.w; p.th = g.h;
    if (!p.initialized) {
      p.x = g.x; p.y = g.y; p.w = g.w; p.h = g.h;
      p.initialized = true;
      applyThumb();
      setNearIdx(activeIdx);
      return;
    }
    startLoop();
    setNearIdx(activeIdx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes, activeIdx, winClassic]);

  useEffect(() => {
    return () => {
      const p = pRef.current;
      if (p.raf) cancelAnimationFrame(p.raf);
      clearTimeout(p.suppressTimer);
      cleanupWindow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const endDrag = (commit: boolean) => {
    const p = pRef.current;
    if (p.raf) { cancelAnimationFrame(p.raf); p.raf = 0; }
    p.lastT = 0;
    cleanupWindow();
    if (commit && p.moved && boxes.length) {
      const ni = nearestFromX(p.x + p.w / 2, boxes);
      const g = boxes[ni];
      p.tx = g.x; p.ty = g.y; p.tw = g.w; p.th = g.h;
      p.vx += Math.max(-420, Math.min(420, (g.x - p.x) * 4.2));
      p.suppressClick = true;
      clearTimeout(p.suppressTimer);
      p.suppressTimer = setTimeout(() => { p.suppressClick = false; }, 350);
      if (options[ni] && options[ni].value !== value) onChangeRef.current(options[ni].value);
      setNearIdx(ni);
    } else if (boxes[activeIdx]) {
      const g = boxes[activeIdx];
      p.tx = g.x; p.ty = g.y; p.tw = g.w; p.th = g.h;
    }
    p.activeDrag = false; p.moved = false;
    setDragging(false); setPressing(false);
    startLoop();
  };

  const onPointerMove = (e: PointerEvent) => {
    const p = pRef.current;
    if (e.pointerId !== p.pointerId || !wrapRef.current || !boxes.length) return;
    const dx = e.clientX - p.startX;
    if (!p.moved && Math.abs(dx) > 7) {
      p.moved = true; p.activeDrag = true; setDragging(true);
      try { wrapRef.current.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    }
    if (!p.moved) return;
    p.tx = p.rawX + dx;
    const { min, max } = bounds(boxes);
    if (p.tx < min) p.tx = min + (p.tx - min) * 0.32;
    else if (p.tx > max) p.tx = max + (p.tx - max) * 0.32;
    const ni = nearestFromX(p.tx + p.w / 2, boxes);
    p.tw = boxes[ni].w; p.th = boxes[ni].h;
    setNearIdx(ni);
    startLoop();
  };

  const onPointerUp = (e: PointerEvent) => { if (e.pointerId === pRef.current.pointerId) endDrag(true); };
  const onPointerCancel = (e: PointerEvent) => { if (e.pointerId === pRef.current.pointerId) endDrag(false); };
  const onBlur = () => { if (pRef.current.moved) endDrag(false); else { pRef.current.pointerId = -1; setPressing(false); cleanupWindow(); } };
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') endDrag(false); };

  const showIndex = dragging ? nearIdx : activeIdx;

  return (
    <div
      ref={wrapRef}
      className={`segmented liquid-seg${winClassic ? ' win-click-seg' : ''}${dragging ? ' dragging' : ''}${className ? ` ${className}` : ''}`}
      role="radiogroup"
      aria-label={ariaLabel}
      onPointerDown={winClassic ? undefined : (e) => {
        if (e.button !== 0 || !wrapRef.current) return;
        const p = pRef.current;
        p.pointerId = e.pointerId;
        p.startX = e.clientX;
        p.moved = false; p.suppressClick = false;
        if (boxes[activeIdx]) p.rawX = boxes[activeIdx].x;
        setPressing(true);
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerCancel);
        window.addEventListener('blur', onBlur);
        window.addEventListener('keydown', onKeyDown);
      }}
    >
      {boxes.length > 0 && (
        <div
          ref={thumbRef}
          className={`liquid-seg-thumb${!winClassic && (pressing || dragging) ? ' is-lens' : ''}`}
          aria-hidden="true"
        />
      )}
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          data-value={o.value}
          className={`seg-item${o.value === value ? ' active' : ''}${!winClassic && dragging && i === showIndex ? ' drag-near' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            if (pRef.current.suppressClick) { pRef.current.suppressClick = false; return; }
            if (o.value !== value) onChangeRef.current(o.value);
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default LiquidSeg;
