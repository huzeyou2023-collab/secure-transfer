/** 媒体文件分类与本地文件 URL 工具：按扩展名识别图片/视频/音频，与内置语音消息（kind='voice'）区分 */
export function extOf(name: string): string {
  const p = (name || '').split(/[\\/]/).pop() || '';
  const i = p.lastIndexOf('.');
  return i >= 0 ? p.slice(i + 1).toLowerCase() : '';
}

export function toFileUrl(p: string): string {
  const parts = p.split(/[\\/]/);
  const head = parts.shift() || '';
  return 'file:///' + head + '/' + parts.map(encodeURIComponent).join('/');
}

const IMG = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif', 'ico', 'svg']);
const VID = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'ts', 'flv', 'wmv', 'mpg', 'mpeg', '3gp']);
const AUD = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'wma', 'opus', 'amr', 'mid', 'midi', 'aiff', 'aif', 'weba']);

export const isImage = (n: string) => IMG.has(extOf(n));
export const isVideo = (n: string) => VID.has(extOf(n));
export const isAudioFile = (n: string) => AUD.has(extOf(n));
