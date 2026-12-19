/** 头像选择：不限制格式，浏览器可解码的图片统一缩放并转为 PNG data URL（含 svg/ico/avif/bmp/gif/webp） */
export function pickAvatarPng(): Promise<string> {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*,.svg,.ico,.avif,.tif,.tiff,.heic,.heif,.bmp,.gif,.webp,.png,.jpg,.jpeg';
    inp.style.position = 'fixed';
    inp.style.left = '-9999px';
    document.body.appendChild(inp);
    let done = false;
    const finish = (v: string) => {
      if (done) return;
      done = true;
      inp.remove();
      resolve(v);
    };
    inp.onchange = () => {
      const f = inp.files?.[0];
      if (!f) { finish(''); return; }
      const fr = new FileReader();
      fr.onerror = () => finish('');
      fr.onload = () => {
        const img = new Image();
        img.onerror = () => finish('');
        img.onload = () => {
          try {
            const w = img.naturalWidth || img.width || 1;
            const h = img.naturalHeight || img.height || 1;
            const k = Math.min(1, 512 / Math.max(w, h));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(w * k));
            c.height = Math.max(1, Math.round(h * k));
            const ctx = c.getContext('2d');
            if (!ctx) { finish(''); return; }
            ctx.drawImage(img, 0, 0, c.width, c.height);
            finish(c.toDataURL('image/png'));
          } catch { finish(''); }
        };
        img.src = String(fr.result || '');
      };
      fr.readAsDataURL(f);
    };
    inp.addEventListener('cancel', () => finish(''), { once: true });
    inp.click();
  });
}