import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface GlassSelectOption {
  value: string | number;
  label: React.ReactNode;
}

interface Props {
  value: string | number;
  options: GlassSelectOption[];
  onChange: (value: string | number) => void;
  ariaLabel?: string;
  title?: string;
  className?: string;
  id?: string;
  disabled?: boolean;
}

/** 完整版统一 Liquid Glass 下拉框：自绘玻璃弹层替代系统蓝色高亮原生下拉，Portal 到 body 防裁切 */
export const GlassSelect: React.FC<Props> = ({ value, options, onChange, ariaLabel, title, className = '', id, disabled }) => {
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number }>({ left: 0, width: 180, maxH: 280 });

  const curIdx = Math.max(0, options.findIndex((o) => String(o.value) === String(value)));
  const cur = options[curIdx];

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const estH = Math.min(296, options.length * 35 + 12);
    const spaceBelow = window.innerHeight - r.bottom - 10;
    const spaceAbove = r.top - 10;
    const up = spaceBelow < Math.min(estH, 160) && spaceAbove > spaceBelow;
    const maxH = Math.max(96, Math.min(296, up ? spaceAbove : spaceBelow));
    const width = Math.round(r.width);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    if (up) setPos({ left, bottom: window.innerHeight - r.top + 5, width, maxH });
    else setPos({ left, top: r.bottom + 5, width, maxH });
    setHi(curIdx);
  }, [open, options.length, curIdx]);

  const openedAtRef = useRef(0);
  useEffect(() => {
    if (!open) return;
    openedAtRef.current = performance.now();
    const onDown = (e: Event) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); btnRef.current?.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(options.length - 1, i + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(0, i - 1)); }
      else if (e.key === 'Enter' && open) {
        e.preventDefault();
        e.stopPropagation();
        const o = options[hi];
        if (o) { onChange(o.value); setOpen(false); btnRef.current?.focus(); }
      }
    };
    const onScroll = (e: Event) => {
      if (performance.now() - openedAtRef.current < 250) return;
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open, options, hi, onChange]);

  useEffect(() => {
    if (!open || !menuRef.current) return;
    const menu = menuRef.current;
    const el = menu.children[hi] as HTMLElement | undefined;
    if (!el) return;
    if (el.offsetTop < menu.scrollTop) menu.scrollTop = el.offsetTop;
    else if (el.offsetTop + el.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = el.offsetTop + el.offsetHeight - menu.clientHeight;
    }
  }, [hi, open]);

  return (
    <div className={`glass-select ${className}`.trim()} onClick={(e) => e.stopPropagation()}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`glass-select-trigger glass-btn${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={() => { if (!disabled) setOpen((v) => !v); }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="glass-select-label">{cur ? cur.label : value}</span>
        <span className="glass-select-caret" aria-hidden="true">▾</span>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="plus-menu glass-select-menu"
          role="listbox"
          style={{ position: 'fixed', boxSizing: 'border-box', left: pos.left, top: pos.top ?? 'auto', bottom: pos.bottom ?? 'auto', width: pos.width, minWidth: 0, maxHeight: pos.maxH }}
          onClick={(e) => e.stopPropagation()}
        >
          {options.map((o, i) => {
            const sel = String(o.value) === String(value);
            return (
              <button
                key={String(o.value)}
                type="button"
                role="option"
                aria-selected={sel}
                className={`plus-item glass-select-option${sel ? ' selected active-model' : ''}${i === hi ? ' highlighted' : ''}`}
                onMouseEnter={() => setHi(i)}
                onClick={() => { onChange(o.value); setOpen(false); btnRef.current?.focus(); }}
              >
                <span>{o.label}</span>
                {sel && <span className="glass-select-check">✓</span>}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
};
