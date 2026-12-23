import React, { useEffect, useState } from 'react';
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
  onClose: () => void;
  onSave: (patch: Partial<ContactMetaItem>) => void;
}> = ({ open, x, y, name, meta, variant, onClose, onSave }) => {
  const [editRemark, setEditRemark] = useState(false);
  const [remark, setRemark] = useState('');
  useEffect(() => { if (open) { setEditRemark(false); setRemark(meta?.remark || ''); } }, [open, meta?.remark]);
  if (!open) return null;
  const w = 232;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  const top = Math.max(8, Math.min(window.innerHeight - (editRemark ? 230 : 150), y));
  return (
    <>
      <div className="ai-menu-backdrop" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div
        className={`contact-pop ${variant === 'lite' ? 'lite-pop' : 'glass-pop'}`}
        style={{ left, top, width: w }}
        onContextMenu={(e) => e.preventDefault()}
        role="menu"
      >
        <div className="cp-title">{name}</div>
        <button className="cp-item" onClick={() => { onSave({ pinned: !meta?.pinned }); onClose(); }}>
          {meta?.pinned ? '取消置顶' : '置顶到列表顶部'}
        </button>
        <button className="cp-item" onClick={() => { onSave({ hidden: !meta?.hidden }); onClose(); }}>
          {meta?.hidden ? '取消隐藏（重新显示在列表）' : '不显示（隐藏，可搜索找到）'}
        </button>
        {!editRemark ? (
          <button className="cp-item" onClick={() => setEditRemark(true)}>{meta?.remark ? '修改备注' : '添加备注'}</button>
        ) : (
          <div className="cp-remark-box">
            <input
              autoFocus value={remark} maxLength={40}
              placeholder="输入备注（留空清除备注）"
              onChange={(e) => setRemark(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { onSave({ remark }); onClose(); } }}
            />
            <div className="cp-remark-actions">
              <button className="ai-btn small" onClick={() => setEditRemark(false)}>返回</button>
              <button className="ai-btn small primary" onClick={() => { onSave({ remark }); onClose(); }}>保存</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
};
