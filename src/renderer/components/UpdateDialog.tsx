import React from 'react';

export interface UpdateInfoLike {
  current?: string;
  latest?: string;
  hasUpdate?: boolean;
  notes?: string;
  size?: number;
  error?: string;
  channel?: 'dev' | 'stable';
}

interface Props {
  open: boolean;
  info: UpdateInfoLike | null;
  busy: boolean;
  progress: number | null;
  error: string;
  onUpdate: () => void;
  onCancel: () => void;
  onClose: () => void;
}

function fmtSize(n?: number): string {
  if (!n || n <= 0) return '';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

/** 更新弹窗：发现新版本时自动弹出，点「立即更新」直接下载并安装 */
export const UpdateDialog: React.FC<Props> = ({ open, info, busy, progress, error, onUpdate, onCancel, onClose }) => {
  if (!open || !info) return null;
  const has = !!info.hasUpdate;
  const stable = info.channel === 'stable';
  return (
    <div className="cd-mask" onClick={busy ? undefined : onClose} role="dialog" aria-modal="true">
      <div className="cd-card" onClick={(e) => e.stopPropagation()}>
        <div className="cd-title">{has ? `发现新版本 v${info.latest}` : '检查更新'}</div>
        <div className="cd-desc">
          {error
            ? `检测失败：${error}`
            : has
              ? `当前 v${info.current}（${stable ? '正式版' : '开发版'}渠道），可更新到 v${info.latest}${fmtSize(info.size) ? `（${fmtSize(info.size)}）` : ''}。`
              : `当前 v${info.current} 已是最新${stable ? '正式版（仅前三位版本号升级时推送）' : '开发版'}。`}
          {has && info.notes && <div className="cd-notes">{info.notes}</div>}
          {has && !error && (
            <div className="cd-notes">
              下载过程中可取消；下载完成并启动安装器后，需按系统提示完成安装，不能再从应用内取消。
            </div>
          )}
          {busy && <div className="cd-progress">{(progress ?? 0) >= 100 ? '下载完成，正在启动安装程序…' : `正在下载… ${progress ?? 0}%`}</div>}
        </div>
        <div className="cd-actions">
          {busy ? (
            <button className="cd-btn" onClick={onCancel} disabled={(progress ?? 0) >= 100}>
              {(progress ?? 0) >= 100 ? '安装已启动' : '取消下载'}
            </button>
          ) : (
            <button className="cd-btn" onClick={onClose}>{has ? '稍后' : '关闭'}</button>
          )}
          {has && <button className="cd-btn primary" onClick={onUpdate} disabled={busy}>{busy ? '下载中…' : '立即更新'}</button>}
        </div>
      </div>
    </div>
  );
};
