import { useEffect, useState } from 'react';

export type HintLevel = 'off' | 'brief' | 'detailed' | 'full';

export function normalizeHintLevel(v: any): HintLevel {
  return v === 'off' || v === 'brief' || v === 'detailed' || v === 'full' ? v : 'detailed';
}

export function applyHintLevel(level: HintLevel): void {
  document.documentElement.dataset.hintLevel = level;
  window.dispatchEvent(new CustomEvent('st-hint-level', { detail: level }));
}

export async function initHintLevel(): Promise<void> {
  try {
    const api = (window as any).api;
    const s = await api?.getSettings?.();
    applyHintLevel(normalizeHintLevel(s?.hintLevel));
  } catch {
    applyHintLevel('detailed');
  }
}

export function useHintLevel(): HintLevel {
  const [lv, setLv] = useState<HintLevel>(() => normalizeHintLevel(document.documentElement.dataset.hintLevel));
  useEffect(() => {
    const h = (e: Event) => setLv(normalizeHintLevel((e as CustomEvent).detail));
    window.addEventListener('st-hint-level', h);
    return () => window.removeEventListener('st-hint-level', h);
  }, []);
  return lv;
}
