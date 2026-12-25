import React, { useEffect, useState } from 'react';

interface Props {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  /** 倒计时秒数：必须等满才能确认 */
  seconds?: number;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  /** 只留一个「关闭」按钮（提示类弹窗） */
  single?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 倒计时确认弹窗：不可恢复操作必须等满 N 秒才能确认；single = 仅提示 */
export const CountdownDialog: React.FC<Props> = ({
  open,
  title,
  description,
  seconds = 5,
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
  single = false,
  onConfirm,
  onCancel,
}) => {
  const [left, setLeft] = useState(seconds);

  useEffect(() => {
    if (!open) return;
    setLeft(seconds);
    if (single || seconds <= 0) return;
    const t = window.setInterval(() => setLeft((n) => (n > 0 ? n - 1 : 0)), 1000);
    return () => window.clearInterval(t);
  }, [open, seconds, single]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      if (e.key === 'Enter' && (single || left <= 0)) { e.preventDefault(); onConfirm(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, left, single, onConfirm, onCancel]);

  if (!open) return null;
  const ready = single || left <= 0;
  return (
    <div className="cd-mask" onClick={onCancel} role="dialog" aria-modal="true">
      <div className="cd-card" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="cd-close" onClick={onCancel} aria-label="关闭" title="关闭（立即取消）">×</button>
        <div className="cd-title">{title}</div>
        {description && <div className="cd-desc">{description}</div>}
        <div className="cd-actions">
          {single ? (
            <button className="cd-btn" onClick={onCancel}>关闭</button>
          ) : (
            <>
              <button className="cd-btn" onClick={onCancel}>{cancelText}</button>
              <button className={`cd-btn ${danger ? 'danger' : 'primary'}`} disabled={!ready} onClick={onConfirm}>
                {ready ? confirmText : `${confirmText}（${left}）`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
