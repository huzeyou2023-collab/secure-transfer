import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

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

interface Box { x: number; y: number; w: number; h: number }

/**
 * Liquid Glass 分段选择器：单击走原生 button onClick；按住位移超过 7px 才进入拖动。
 * pointerdown 时不捕获指针（父容器捕获会让 pointerup 与 click 落到父容器上，导致按钮 onClick 不触发）；
 * 每次抬起/取消/失焦/丢失捕获都把 gestureRef 清空，防止鼠标 pointerId 复用导致后续悬停误拖动。
 */
export function LiquidSeg<T extends string | number = string>({ options, value, onChange, className = '', ariaLabel }: Props<T>): React.ReactElement {
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIdx = Math.max(0, options.findIndex((o) => o.value === value));
  const [box, setBox] = useState<Box>({ x: 0, y: 4, w: 0, h: 30 });
  const [instant, setInstant] = useState(true);
  const [drag, setDrag] = useState<{ x: number; over: number; target: number } | null>(null);
  const [pressing, setPressing] = useState(false);

  const gestureRef = useRef<{
    pointerId: number;
    x0: number;
    y0: number;
    startX: number;
    startW: number;
    startCenterVp: number;
    minX: number;
    maxX: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onChangeRef = useRef(onChange);
  const valueRef = useRef(value);
  const optionsRef = useRef(options);
  onChangeRef.current = onChange;
  valueRef.current = value;
  optionsRef.current = options;

  const measure = useCallback((): Box | null => {
    const btn = btnRefs.current[activeIdx];
    const wrap = wrapRef.current;
    if (!btn || !wrap) return null;
    const b = btn.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    if (!b.width || !w.width) return null;
    return { x: b.left - w.left, y: b.top - w.top, w: b.width, h: b.height };
  }, [activeIdx]);

  useLayoutEffect(() => {
    const b = measure();
    if (b) {
      setBox(b);
      setInstant(true);
    }
    const raf = window.requestAnimationFrame(() => {
      const next = measure();
      if (next) setBox(next);
      setInstant(false);
    });
    const ro = typeof ResizeObserver !== 'undefined' && wrapRef.current ? new ResizeObserver(() => {
      const next = measure();
      if (next) setBox(next);
    }) : null;
    if (ro && wrapRef.current) ro.observe(wrapRef.current);
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [measure, options.length]);

  useEffect(() => () => { cleanupRef.current?.(); }, []);

  const targetForDx = (g: { startCenterVp: number }, dx: number): number => {
    const center = g.startCenterVp + dx;
    let best = 0;
    let bestDist = Infinity;
    btnRefs.current.forEach((el, i) => {
      if (!el) return;
      const b = el.getBoundingClientRect();
      const c = b.left + b.width / 2;
      const d = Math.abs(c - center);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  };

  const beginPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const btn = btnRefs.current[activeIdx];
    if (!btn) return;
    cleanupRef.current?.();
    const bb = btn.getBoundingClientRect();
    const wrapLeft = wrapRef.current?.getBoundingClientRect().left || 0;
    const firstBtn = btnRefs.current[0];
    const lastBtn = btnRefs.current[optionsRef.current.length - 1];
    const minX = firstBtn ? firstBtn.getBoundingClientRect().left - wrapLeft : bb.left - wrapLeft;
    const maxX = lastBtn ? Math.max(minX, lastBtn.getBoundingClientRect().right - wrapLeft - bb.width) : bb.left - wrapLeft;
    const g = {
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      startX: bb.left - wrapLeft,
      startW: bb.width,
      startCenterVp: bb.left + bb.width / 2,
      minX,
      maxX,
      moved: false,
    };
    gestureRef.current = g;
    setPressing(true);

    const releaseCap = (pid?: number) => {
      try {
        if (wrapRef.current && pid !== undefined && wrapRef.current.hasPointerCapture(pid)) {
          wrapRef.current.releasePointerCapture(pid);
        }
      } catch { /* 忽略 */ }
    };
    const resetSuppress = () => window.setTimeout(() => { suppressClickRef.current = false; }, 60);

    const onMove = (ev: PointerEvent) => {
      const cur = gestureRef.current;
      if (!cur || ev.pointerId !== cur.pointerId) return;
      const dx = ev.clientX - cur.x0;
      const dy = ev.clientY - cur.y0;
      if (!cur.moved) {
        if (Math.abs(dx) < 7 || Math.abs(dx) <= Math.abs(dy)) return;
        cur.moved = true;
        suppressClickRef.current = true;
        try { wrapRef.current?.setPointerCapture(ev.pointerId); } catch { /* 忽略 */ }
      }
      if (cur.moved) {
        ev.preventDefault();
        const rawX = cur.startX + dx;
        const cx = Math.max(cur.minX, Math.min(cur.maxX, rawX));
        setDrag({ x: cx, over: rawX - cx, target: targetForDx(cur, dx) });
      }
    };
    const finish = (ev?: PointerEvent, commit = true) => {
      const cur = gestureRef.current;
      if (!cur) return;
      if (ev && ev.pointerId !== undefined && ev.pointerId !== cur.pointerId) return;
      cleanupRef.current?.();
      gestureRef.current = null;
      setPressing(false);
      setDrag(null);
      releaseCap(ev ? ev.pointerId : cur.pointerId);
      if (cur.moved && commit && ev) {
        const targetIdx = targetForDx(cur, ev.clientX - cur.x0);
        const opt = optionsRef.current[targetIdx];
        if (opt && opt.value !== valueRef.current) onChangeRef.current(opt.value);
      }
      if (cur.moved) resetSuppress();
    };
    const onUp = (ev: PointerEvent) => finish(ev, true);
    const onMouseUp = (ev: MouseEvent) => {
      if (gestureRef.current?.moved) finish(undefined, false);
      void ev;
    };
    const onCancel = (ev: PointerEvent) => finish(ev, false);
    const onBlur = () => finish(undefined, false);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') finish(undefined, false); };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey);
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKey);
      cleanupRef.current = null;
    };
    void onMouseUp;
  };

  const thumbX = drag ? drag.x : box.x;
  const highlightIdx = drag ? drag.target : activeIdx;
  const rubberOver = drag ? drag.over : 0;
  const rubberScale = 1 + Math.min(0.1, Math.abs(rubberOver) / 260);
  const thumbTransform = `translate3d(${thumbX.toFixed(2)}px, ${box.y}px, 0) scaleX(${rubberScale.toFixed(3)})`;

  return (
    <div
      ref={wrapRef}
      className={`segmented liquid-seg ${className}`.trim()}
      role="radiogroup"
      aria-label={ariaLabel}
      onPointerDown={beginPointer}
      onLostPointerCapture={() => {}}
      onClickCapture={(e) => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      style={{ touchAction: 'pan-y' }}
    >
      <div
        className={`liquid-seg-thumb ${pressing ? 'is-lens' : ''}`}
        style={{
          width: box.w,
          height: box.h,
          transform: thumbTransform,
          transformOrigin: rubberOver < 0 ? 'left center' : 'right center',
          transition: instant || (drag && !rubberOver) ? 'none' : (drag ? 'transform 0.14s ease-out' : 'transform 0.36s cubic-bezier(0.22, 1.32, 0.36, 1), width 0.32s cubic-bezier(0.22, 1, 0.36, 1), height 0.25s ease'),
          opacity: box.w > 0 ? 1 : 0,
        }}
        aria-hidden="true"
      />
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          ref={(el) => { btnRefs.current[i] = el; }}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={`seg-item glass-btn${value === o.value ? ' active' : ''}${i === highlightIdx && drag ? ' drag-near' : ''}`}
          onClick={(e) => {
            if (suppressClickRef.current) {
              e.preventDefault();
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
}
