export type PinSeparatorStyle = 'none' | 'color' | 'note' | 'both';

export interface ContactMetaItem {
  pinned?: boolean;
  hidden?: boolean;
  remark?: string;
}

export interface PinSeparatorPrefs {
  style: PinSeparatorStyle;
  label: string;
  color: string;
}

export interface ContactMetaState {
  items: Record<string, ContactMetaItem>;
  prefs: PinSeparatorPrefs;
}

const DEFAULT_PREFS: PinSeparatorPrefs = { style: 'note', label: '好友', color: '#007aff' };

export function normalizeSeparator(raw: Partial<PinSeparatorPrefs> | undefined): PinSeparatorPrefs {
  const s = raw || {};
  const style: PinSeparatorStyle = s.style === 'none' || s.style === 'color' || s.style === 'note' || s.style === 'both' ? s.style : 'note';
  const color = /^#[0-9a-fA-F]{6}$/.test(String(s.color || '')) ? String(s.color) : DEFAULT_PREFS.color;
  const label = (String(s.label ?? DEFAULT_PREFS.label).trim() || DEFAULT_PREFS.label).slice(0, 40);
  return { style, label, color };
}

export function readContactMeta(store: { readJson<T>(n: string, f: T): T }): ContactMetaState {
  const raw = store.readJson<Partial<ContactMetaState> | null>('contact-meta.json', null);
  const items: Record<string, ContactMetaItem> = {};
  if (raw && raw.items && typeof raw.items === 'object') {
    for (const [k, v] of Object.entries(raw.items)) {
      if (!v || typeof v !== 'object') continue;
      items[k] = {
        pinned: !!v.pinned,
        hidden: !!v.hidden,
        remark: String(v.remark || '').slice(0, 40) || undefined,
      };
    }
  }
  return { items, prefs: normalizeSeparator(raw?.prefs) };
}

export function writeContactMeta(store: { writeJson(n: string, v: unknown): void }, state: ContactMetaState): void {
  store.writeJson('contact-meta.json', state);
}
