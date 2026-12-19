import React, { useEffect, useState } from 'react';
import { toFileUrl } from '../services/media';

/** 视频封面：优先用代理图（主进程或上次取帧存下的），没有就取 0.1s 处的帧画到 canvas，转 PNG 存进缓存供下次复用 */
export const VideoThumb: React.FC<{ msgId: string; file: string; preview?: string; className: string }> = ({ msgId, file, preview, className }) => {
  const [src, setSrc] = useState<string>(preview || '');
  useEffect(() => {
    if (src || !file) return;
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    let timer = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
    };
    timer = window.setTimeout(finish, 9000);
    v.onloadeddata = () => {
      try { v.currentTime = Math.min(0.1, (v.duration || 0.3) / 2); } catch { finish(); }
    };
    v.onseeked = () => {
      try {
        const w = v.videoWidth || 320;
        const h = v.videoHeight || 240;
        const c = document.createElement('canvas');
        c.width = 320;
        c.height = Math.max(1, Math.round((320 * h) / w));
        c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
        const url = c.toDataURL('image/png');
        setSrc(url);
        void (window.api as any).savePreview?.(msgId, url);
      } catch { /* 忽略 */ }
      finish();
    };
    v.onerror = () => finish();
    v.src = toFileUrl(file);
    return finish;
  }, [file, msgId, src]);
  if (!src) return null;
  return <img className={className} src={src} alt="" draggable={false} />;
};
