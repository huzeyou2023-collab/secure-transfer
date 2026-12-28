import React, { useLayoutEffect, useRef, useState, useEffect } from 'react';

export interface LiquidSegOption<T extends string | number = string> {
  value: T;
  label: React.ReactNode;
}

interface Props<T extends string | number = string> {
  value: T;
  options: LiquidSegOption<T>[];
  onChange: (v: T) => void;
  className?: string;
  ariaLabel?: string;
}

/** Liquid Glass 滑动分段选择器：共享玻璃选中泡、弹性滑动动画、长按/拖动后松手吸附，兼容单击与键盘 click */
export const LiquidSeg: React.FC<Props<any>> = ({ value, options, onChange, className, ariaLabel }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [box, setBox] = useState({ x: 0, y: 4, w: 0, h: 30 });
  const boxRef = useRef(box);
  boxRef.current = box;
  const [drag, setDrag] = useState<{ x: number; hoverIdx: number } | null>(null);
  const [pressing, setPressing] = useState(false);
  const gestureRef = useRef<{ pointerId: number; x0: number; startX: number; moved: boolean } | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  const suppressClickRef = useRef(false);

  const activeIdx = Math.max(0, options.findIndex((o) => o.value === value));

  const measure = () => {
    const btn = btnRefs.current[activeIdx];
    if (!btn) return;
    const next = { x: btn.offsetLeft, y: btn.offsetTop, w: btn.offsetWidth, h: btn.offsetHeight };
    if (Math.abs(next.x - boxRef.current.x) > 0.5 || Math.abs(next.w - boxRef.current.w) > 0.5 || Math.abs(next.h - boxRef.current.h) > 0.5) {
      boxRef.current = next;
      setBox(next);
    }
  };

  useLayoutEffect(() => {
    measure();
    const raf = requestAnimationFrame(measure);
    const ro = typeof ResizeObserver !== 'undefined' && wrapRef.current ? new ResizeObserver(() => measure()) : null;
    if (ro && wrapRef.current) ro.observe(wrapRef.current);
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, options.length, className]);

  useEffect(() => () => { window.clearTimeout(pressTimer.current); }, []);

  const nearestIndexAt = (clientX: number) => {
    let best = 0, bestD = Infinity;
    options.forEach((_, i) => {
      const b = btnRefs.current[i];
      if (!b) return;
      const r = b.getBoundingClientRect();
      const d = Math.abs(clientX - (r.left + r.width / 2));
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  };

  const clearPressTimer = () => { window.clearTimeout(pressTimer.current); pressTimer.current = undefined; };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    suppressClickRef.current = false;
    clearPressTimer();
    gestureRef.current = { pointerId: e.pointerId, x0: e.clientX, startX: boxRef.current.x, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略合成事件 */ }
    pressTimer.current = window.setTimeout(() => { if (gestureRef.current && !gestureRef.current.moved) setPressing(true); }, 170);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    const dx = e.clientX - g.x0;
    if (!g.moved && (Math.abs(dx) >= 7 || (pressing && Math.abs(dx) >= 2))) {
      g.moved = true;
      clearPressTimer();
      setPressing(false);
    }
    if (g.moved) {
      const first = btnRefs.current[0];
      const last = btnRefs.current[btnRefs.current.length - 1];
      const minX = first ? first.offsetLeft : 4;
      const maxX = last ? last.offsetLeft + last.offsetWidth - boxRef.current.w : boxRef.current.x;
      const x = Math.min(maxX, Math.max(minX, g.startX + dx));
      setDrag({ x, hoverIdx: nearestIndexAt(e.clientX) });
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    clearPressTimer();
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
    setPressing(false);
    if (g.moved && !cancelled) {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 150);
      const idx = nearestIndexAt(e.clientX);
      const target = options[idx];
      setDrag(null);
      if (target && target.value !== value) onChange(target.value);
      return;
    }
    setDrag(null);
  };

  const scaleVal = drag ? '1.07 1.12' : pressing ? '1.05 1.1' : '1 1';

  return (
    <div
      ref={wrapRef}
      className={`segmented liquid-seg ${className || ''} ${drag ? 'is-dragging' : ''}`}
      role="group"
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
    >
      <span
        className={`liquid-seg-thumb ${drag || pressing ? 'is-lens' : ''}`}
        aria-hidden="true"
        style={{
          width: `${box.w}px`,
          height: `${box.h}px`,
          transform: `translate3d(${(drag ? drag.x : box.x).toFixed(2)}px, ${box.y}px, 0)`,
          scale: scaleVal,
          transitionProperty: drag ? 'scale' : 'transform, width, scale',
          transitionDuration: drag ? '0.18s' : '0.42s, 0.42s, 0.22s',
        }}
      />
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          ref={(b) => { btnRefs.current[i] = b; }}
          type="button"
          data-seg-idx={i}
          className={`seg-item${value === o.value ? ' active' : ''}${drag && drag.hoverIdx === i ? ' drag-near' : ''}`}
          onClick={(e) => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            onChange(o.value);
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
};
