/** 选择头像图片：读取为 data URL，交由裁剪弹窗处理（不限制格式，浏览器可解码即可） */
export function pickAvatarImage(): Promise<string> {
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
      fr.onload = () => finish(String(fr.result || ''));
      fr.readAsDataURL(f);
    };
    inp.addEventListener('cancel', () => finish(''), { once: true });
    inp.click();
  });
}