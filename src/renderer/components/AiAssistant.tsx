import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ContactMetaItem, PinSeparatorPrefs } from '../contact-list-utils';
import './AiAssistant.css';

export { AiChatPane } from './AiChatPane';
export { AiSettingsPanel, PinSeparatorSettings } from './AiSettingsPanel';

export const PinSeparator: React.FC<{ prefs: PinSeparatorPrefs; variant: 'full' | 'lite' }> = ({ prefs }) => {
  if (!prefs || prefs.style === 'none') return null;
  if (prefs.style === 'color') {
    return <div className="pin-sep pin-sep-color" role="separator"><i style={{ background: prefs.color }} /></div>;
  }
  if (prefs.style === 'both') {
    return (
      <div className="pin-sep pin-sep-both" role="separator">
        <i style={{ background: prefs.color }} /><span>{prefs.label || '好友'}</span><i style={{ background: prefs.color }} />
      </div>
    );
  }
  return <div className="pin-sep pin-sep-note" role="separator"><span>{prefs.label || '好友'}</span></div>;
};

export const ContactActionPopover: React.FC<{
  open: boolean;
  x: number;
  y: number;
  name: string;
  meta?: ContactMetaItem;
  variant: 'full' | 'lite';
  isAi?: boolean;
  onClose: () => void;
  onSave: (patch: Partial<ContactMetaItem>) => void;
  onDelete?: () => void;
}> = ({ open, x, y, name, meta, variant, isAi, onClose, onSave, onDelete }) => {
  const [editRemark, setEditRemark] = useState(false);
  const [remark, setRemark] = useState('');
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setEditRemark(false);
      setRemark(meta?.remark || '');
    }
  }, [open, meta?.remark]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) onClose();
    };
    const onCtx = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const t = window.setTimeout(() => {
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('contextmenu', onCtx, true);
    }, 0);
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('contextmenu', onCtx, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const w = 236;
  const estH = editRemark ? 265 : (onDelete ? 196 : 164);
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, x + 4));
  const top = Math.max(8, Math.min(Math.max(8, window.innerHeight - estH - 10), y));

  const node = (
    <div
      ref={popRef}
      className={`contact-pop ${variant === 'lite' ? 'lite-pop' : 'glass-pop cp-lg-pop'}`}
      style={{
        position: 'fixed', left, top, width: w, minWidth: w,
        boxSizing: 'border-box', zIndex: 99999,
      }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => e.stopPropagation()}
      role="menu"
    >
      <div className="cp-title" title={name}>{name}</div>
      <button type="button" className="cp-item" onClick={() => { onSave({ pinned: !meta?.pinned }); onClose(); }}>
        {meta?.pinned ? '取消置顶' : '置顶'}
      </button>
      <button type="button" className="cp-item" onClick={() => { onSave({ hidden: !meta?.hidden }); onClose(); }}>
        {meta?.hidden ? '取消隐藏' : '隐藏（仍可被搜索找到）'}
      </button>
      {!editRemark ? (
        <button type="button" className="cp-item" onClick={() => setEditRemark(true)}>
          {meta?.remark ? '修改备注' : '添加备注'}
        </button>
      ) : (
        <div className="cp-remark-box" onClick={(e) => e.stopPropagation()}>
          <input
            autoFocus value={remark} maxLength={40}
            placeholder="备注内容（留空则清除）"
            onChange={(e) => setRemark(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { onSave({ remark }); onClose(); } }}
          />
          <div className="cp-remark-actions">
            <button type="button" className="ai-btn small" onClick={() => setEditRemark(false)}>取消</button>
            <button type="button" className="ai-btn small primary" onClick={() => { onSave({ remark }); onClose(); }}>保存</button>
          </div>
        </div>
      )}
      {onDelete && (
        <button type="button" className="cp-item cp-item-danger" onClick={() => { onClose(); onDelete(); }}>
          {isAi ? '删除 AI 好友…' : '删除好友'}
        </button>
      )}
    </div>
  );

  return createPortal(node, document.body);
};
