import React from 'react';

export interface UpdateInfoLike {
  current?: string;
  latest?: string;
  hasUpdate?: boolean;
  notes?: string;
  size?: number;
  error?: string;
}

interface Props {
  open: boolean;
  info: UpdateInfoLike | null;
  busy: boolean;
  progress: number | null;
  error: string;
  onUpdate: () => void;
  onClose: () => void;
}

function fmtSize(n?: number): string {
  if (!n || n <= 0) return '';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

/** 更新弹窗：发现新版本时自动弹出，点「立即更新」直接下载并安装 */
export const UpdateDialog: React.FC<Props> = ({ open, info, busy, progress, error, onUpdate, onClose }) => {
  if (!open || !info) return null;
  const has = !!info.hasUpdate;
  return (
    <div className="cd-mask" onClick={busy ? undefined : onClose} role="dialog" aria-modal="true">
      <div className="cd-card" onClick={(e) => e.stopPropagation()}>
        <div className="cd-title">{has ? `发现新版本 v${info.latest}` : '检查更新'}</div>
        <div className="cd-desc">
          {error
            ? `检测失败：${error}`
            : has
              ? `当前 v${info.current}，可更新到 v${info.latest}${fmtSize(info.size) ? `（${fmtSize(info.size)}）` : ''}。`
              : `当前 v${info.current} 已是最新版本。`}
          {has && info.notes && <div className="cd-notes">{info.notes}</div>}
          {has && !error && (
            <div className="cd-notes">
              点击「立即更新」后自动下载并安装：安装版会静默安装（系统会弹一次权限确认），便携版会把新版放到当前目录并启动。
            </div>
          )}
          {!has && !error && <div className="cd-notes">自动检测：每次启动后检测一次，之后每 6 小时检测一次。</div>}
          {busy && <div className="cd-progress">正在下载… {progress ?? 0}%</div>}
        </div>
        <div className="cd-actions">
          <button className="cd-btn" onClick={onClose} disabled={busy}>{has ? '稍后' : '关闭'}</button>
          {has && <button className="cd-btn primary" onClick={onUpdate} disabled={busy}>{busy ? '下载中…' : '立即更新'}</button>}
        </div>
      </div>
    </div>
  );
};
