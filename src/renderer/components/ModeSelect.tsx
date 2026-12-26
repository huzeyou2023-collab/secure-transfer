import React from 'react';
import { Hint } from './Hint';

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
            <Hint className="mode-desc" brief="原生简洁界面，功能全保留，最省电流畅。" detailed="Windows 原生风格界面：聊天、文件、语音、表情、好友申请等功能全部保留，去掉动效和玻璃材质，运行最轻快。" full="采用 Windows 原生窗口控件与平面配色，聊天、文件传输、语音、表情、好友申请、AI 助手等功能全部保留；关闭玻璃模糊、超椭圆、粒子与过渡动画，降低显卡与内存占用，适合配置较低的电脑或追求原生流畅的用户。" />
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
            <Hint className="mode-desc" brief={fullReady ? '玻璃质感与丰富动效，已就绪可立即切换。' : '玻璃质感与丰富动效，切换需联网下载界面资源。'} detailed={<>{`玻璃质感、超椭圆圆角、气泡动画、主题配色与深浅色切换。`}{fullReady ? '完整界面已下载到本机，点击后确认即可立即切换。' : '首次切换需联网下载完整界面资源包，下载完成后自动切换。'}</>} full={<>{`完整模式提供 Liquid Glass 玻璃材质、同心超椭圆圆角、弹性按压反馈、背景色与主题色自定义、深浅色与时间调度主题、圆角滑块与四档提示文案。`}{fullReady ? '当前版本的完整界面资源已就绪，确认切换后立即生效，无需重新下载。' : '当前本机还没有对应版本的完整界面资源包，确认后会从 GitHub Releases 下载并校验，下载完成后自动切换。'}</>} />
          </div>
        </div>
      </div>
      <Hint className="mode-warn" brief="切到简易模式会清掉已下载的完整界面资源，切回需重新下载。" detailed="切换到简易模式后，已下载到本机的完整界面资源包会被清除以释放空间；之后想切回完整模式需要重新联网下载，但聊天记录和好友设置不会丢失。" full="注意：确认切换到简易模式时，程序会删除本机缓存的完整界面代码（释放磁盘空间且不可本地恢复）；之后若要切回完整模式，必须重新联网下载完整界面资源包。该操作只清理界面资源文件，不会删除你的好友列表、聊天记录、密钥或接收的文件。" />
      {busy && (
        <div className="mode-progress-row">
          <div className="mode-progress">正在下载完整界面资源包… {progress ?? 0}%</div>
          <button type="button" className="btn btn-sm glass-btn" onClick={onCancel}>取消并清理缓存</button>
        </div>
      )}
    </>
  );
};
