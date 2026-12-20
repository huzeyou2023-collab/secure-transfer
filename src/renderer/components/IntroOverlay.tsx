import React, { useEffect, useState } from 'react';
import { ShieldGlyph } from './Icons';
import { drawAppIcon, normalizeAppearance } from '../appearance';

interface Props {
  onDone: () => void;
}

export const IntroOverlay: React.FC<Props> = ({ onDone }) => {
  const [brand, setBrand] = useState(() => drawAppIcon('#007aff', 256));

  useEffect(() => {
    (window.api as any).getRuntimeInfo?.().then((r: any) => {
      setBrand(drawAppIcon(normalizeAppearance(r.settings?.appearance).accent, 256));
    }).catch(() => { /* 使用默认品牌色 */ });
  }, []);

  return (
    <div className="intro-overlay">
      <div className="intro-card glass-panel">
        <div className="intro-hero intro-brand-wrap">
          <img className="intro-brand" src={brand} alt="" draggable={false} />
        </div>
        <div className="intro-body">
          <div className="intro-head">
            <div className="intro-logo"><ShieldGlyph size={30} /></div>
            <div>
              <h1 className="intro-title">安全传输</h1>
              <p className="intro-sub">局域网里的加密聊天与文件传输，不经过任何服务器。</p>
            </div>
          </div>
          <ul className="intro-list">
            <li><b>端到端加密</b>——文字和文件全程加密，密钥只在两端手里。</li>
            <li><b>点对点直连</b>——同一网络自动发现设备，跨网段填 ID 和端口就能连。</li>
            <li><b>离线也能发</b>——对方不在线时消息先存本机，上线后自动补发。</li>
          </ul>
          <p className="intro-foot">加密强度、自定义密钥，之后都能在「设置」里改。</p>
          <button className="btn btn-primary intro-start" onClick={onDone}>开始使用</button>
        </div>
      </div>
    </div>
  );
};
