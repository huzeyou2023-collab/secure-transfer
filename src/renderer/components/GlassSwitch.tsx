import React, { useEffect, useRef, useState } from 'react';

export interface GlassSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
  title?: string;
  className?: string;
  disabled?: boolean;
}

const TRACK_W = 58;
const KNOB = 25;
const EDGE = 3;
const MIN_X = 0;
const TRAVEL = TRACK_W - EDGE * 2 - KNOB;

function isWinSkin() {
  return typeof document !== 'undefined' && document.documentElement.dataset.winControls === 'win';
}

export const GlassSwitch: React.FC<GlassSwitchProps> = ({ checked, onChange, ariaLabel, title, className = '', disabled }) => {
  const [active, setActive] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const knobRef = useRef<HTMLSpanElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const sRef = useRef({
    x: checked ? TRAVEL : MIN_X, v: 0, target: checked ? TRAVEL : MIN_X,
    sq: 0, sqV: 0, boost: 0, boostV: 0,
    raf: 0, lastT: 0, dragging: false, settling: false, pressed: false,
    startClientX: 0, startX: 0, moved: false, pointerId: -1,
    suppressClick: false, suppressTimer: 0 as unknown as ReturnType<typeof setTimeout>,
  });

  const applyStyle = () => {
    const s = sRef.current;
    const el = knobRef.current;
    if (!el) return;
    const boost = isWinSkin() ? 0 : s.boost;
    const sx = Math.max(0.76, Math.min(1.42, 1 + s.sq)) * (1 + boost);
    const sy = (1 / Math.sqrt(Math.max(0.76, 1 + s.sq))) * (1 + boost * 0.42);
    el.style.setProperty('--knob-tf', `translate3d(${s.x.toFixed(3)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`);
    el.setAttribute('data-knob-x', s.x.toFixed(2));
  };

  const step = (now: number) => {
    const s = sRef.current;
    const dtRaw = s.lastT ? (now - s.lastT) / 1000 : 1 / 60;
    s.lastT = now;
    const dt = Math.min(0.05, Math.max(0.004, dtRaw));
    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    const classic = isWinSkin();
    const k = classic ? 480 : (s.dragging ? 900 : 430);
    const c = classic ? 32 : (s.dragging ? 54 : 23);
    const wantBoost = classic || !s.pressed ? 0 : 0.3;
    for (let i = 0; i < steps; i++) {
      s.v += (k * (s.target - s.x) - c * s.v) * h;
      s.x += s.v * h;
      if (!classic) {
        if (s.x < MIN_X) {
          s.x = MIN_X;
          if (s.v < -18) { s.sqV -= Math.min(5.5, -s.v * 0.017); s.v = -s.v * 0.36; } else if (s.v < 0) s.v = 0;
        } else if (s.x > TRAVEL) {
          s.x = TRAVEL;
          if (s.v > 18) { s.sqV -= Math.min(5.5, s.v * 0.017); s.v = -s.v * 0.36; } else if (s.v > 0) s.v = 0;
        }
      }
      s.sqV += (560 * (0 - s.sq) - 17 * s.sqV) * h;
      s.sq += s.sqV * h;
      s.boostV += (640 * (wantBoost - s.boost) - 34 * s.boostV) * h;
      s.boost += s.boostV * h;
    }
    if (classic) { s.sq = 0; s.sqV = 0; s.boost = 0; s.boostV = 0; }
    applyStyle();

    const settled = !s.dragging && Math.abs(s.target - s.x) < 0.04 && Math.abs(s.v) < 2 && Math.abs(s.sq) < 0.004 && Math.abs(s.boost - wantBoost) < 0.003 && Math.abs(s.boostV) < 0.05;
    if (settled) {
      s.x = s.target; s.v = 0; s.sq = 0; s.sqV = 0; s.boost = wantBoost; s.boostV = 0;
      applyStyle();
      s.raf = 0; s.lastT = 0;
      if (s.settling) { s.settling = false; setActive(false); }
      return;
    }
    s.raf = requestAnimationFrame(step);
  };

  const startLoop = () => {
    const s = sRef.current;
    if (!s.raf) { s.lastT = 0; s.raf = requestAnimationFrame(step); }
  };

  useEffect(() => {
    applyStyle();
    return () => {
      const s = sRef.current;
      if (s.raf) cancelAnimationFrame(s.raf);
      clearTimeout(s.suppressTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const s = sRef.current;
    const nextTarget = checked ? TRAVEL : MIN_X;
    if (s.target !== nextTarget) {
      const dir = nextTarget > s.target ? 1 : -1;
      s.target = nextTarget;
      if (!s.dragging && !isWinSkin()) s.v += dir * 80;
      s.settling = true;
      startLoop();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checked]);

  const cleanupDrag = () => {
    window.removeEventListener('pointermove', onWinMove);
    window.removeEventListener('pointerup', onWinUp);
    window.removeEventListener('pointercancel', onWinCancel);
    window.removeEventListener('blur', onWinBlur);
  };

  const finishDrag = (cancelled: boolean) => {
    const s = sRef.current;
    s.pressed = false;
    if (!s.dragging && !s.moved) {
      cleanupDrag();
      startLoop();
      return;
    }
    cleanupDrag();
    if (s.moved) {
      s.suppressClick = true;
      clearTimeout(s.suppressTimer);
      s.suppressTimer = setTimeout(() => { s.suppressClick = false; }, 350);
    }
    const nextChecked = cancelled ? checked : (s.x + EDGE + KNOB / 2) > TRACK_W / 2;
    const finalTarget = nextChecked ? TRAVEL : MIN_X;
    s.dragging = false;
    s.target = finalTarget;
    if (Math.sign(finalTarget - s.x) !== 0) s.v += Math.sign(finalTarget - s.x) * 110;
    s.settling = true;
    s.moved = false;
    if (nextChecked !== checked) onChangeRef.current(nextChecked);
    startLoop();
  };

  const onWinMove = (e: PointerEvent) => {
    const s = sRef.current;
    if (e.pointerId !== s.pointerId) return;
    const dx = e.clientX - s.startClientX;
    if (!s.moved && Math.abs(dx) > 3) {
      s.moved = true; s.dragging = true; setActive(true); startLoop();
    }
    if (!s.moved) return;
    const raw = s.startX + dx;
    if (raw < MIN_X) s.target = MIN_X + (raw - MIN_X) * 0.22;
    else if (raw > TRAVEL) s.target = TRAVEL + (raw - TRAVEL) * 0.22;
    else s.target = raw;
    s.boost = Math.min(0.28, s.boost + Math.min(0.04, Math.abs(dx) * 0.0005));
    startLoop();
  };

  const onWinUp = (e: PointerEvent) => { if (e.pointerId === sRef.current.pointerId) finishDrag(false); };
  const onWinCancel = (e: PointerEvent) => { if (e.pointerId === sRef.current.pointerId) finishDrag(true); };
  const onWinBlur = () => finishDrag(true);

  return (
    <button
      ref={btnRef}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      className={`switch glass-switch${checked ? ' on' : ''}${active ? ' is-dragging' : ''}${className ? ' ' + className : ''}`}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0 || isWinSkin()) return;
        const s = sRef.current;
        s.startClientX = e.clientX; s.startX = s.x; s.moved = false; s.dragging = false;
        s.pointerId = e.pointerId; s.suppressClick = false; s.pressed = true;
        setActive(true);
        window.addEventListener('pointermove', onWinMove);
        window.addEventListener('pointerup', onWinUp);
        window.addEventListener('pointercancel', onWinCancel);
        window.addEventListener('blur', onWinBlur);
        startLoop();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (disabled) return;
        const s = sRef.current;
        if (s.suppressClick) { s.suppressClick = false; return; }
        onChangeRef.current(!checked);
      }}
    >
      <span ref={knobRef} className="switch-knob" />
    </button>
  );
};
