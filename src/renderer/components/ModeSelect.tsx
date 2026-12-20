import React from 'react';

interface Props {
  simple: boolean;
  fullReady: boolean;
  busy: boolean;
  progress: number | null;
  onPick: (simple: boolean) => void;
  onCancel: () => void;
}

/** 界面模式选择：两项卡片，单选圈在左，粗体标题 + 浅底说明；当前项不可重复点击 */
export const ModeSelect: React.FC<Props> = ({ simple, fullReady, busy, progress, onPick, onCancel }) => {
  const pick = (want: boolean) => {
    if (busy || want === simple) return;
    onPick(want);
  };
  const key = (want: boolean) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(want);
    }
  };
  return (
    <>
      <div className="mode-cards" role="radiogroup" aria-label="界面模式">
        <div
          className={`mode-card ${simple ? 'active' : ''}`}
          role="radio"
          aria-checked={simple}
          tabIndex={0}
          onClick={() => pick(true)}
          onKeyDown={key(true)}
        >
          <span className={`mode-radio ${simple ? 'on' : ''}`} />
          <div className="mode-body">
            <div className="mode-title">简易模式</div>
            <div className="mode-desc">
              Windows 原生风格界面，聊天、文件、语音、表情、好友申请等功能全部保留；去掉所有动效与主题外观，渲染开销最低、最省电。
            </div>
          </div>
        </div>
        <div className="mode-divider" />
        <div
          className={`mode-card ${!simple ? 'active' : ''}`}
          role="radio"
          aria-checked={!simple}
          tabIndex={0}
          onClick={() => pick(false)}
          onKeyDown={key(false)}
        >
          <span className={`mode-radio ${!simple ? 'on' : ''}`} />
          <div className="mode-body">
            <div className="mode-title">完整模式</div>
            <div className="mode-desc">
              玻璃质感、气泡动画、主题配色与深浅色模式。
              {fullReady ? '完整界面已下载，切换后立即生效。' : '需联网下载完整界面资源包，下载完成后自动切换。'}
            </div>
          </div>
        </div>
      </div>
      <div className="mode-warn">
        切换到简易模式会删除已下载的完整界面代码，且不可恢复；之后若要恢复，只能重新联网下载。请谨慎操作。
        {busy && (
          <div className="mode-progress-row">
            <div className="mode-progress">正在下载完整界面资源包… {progress ?? 0}%</div>
            <button type="button" className="btn btn-sm glass-btn" onClick={onCancel}>取消并清理缓存</button>
          </div>
        )}
      </div>
    </>
  );
};
