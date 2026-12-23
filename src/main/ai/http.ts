import * as http from 'http';
import * as https from 'https';

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

/** 受控的 JSON/文本请求：拒绝重定向、限制体积与耗时，避免 API Key 被转发或响应撑爆内存 */
export function httpRequest(urlStr: string, opts: HttpOptions = {}): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try { u = new URL(urlStr); } catch { reject(new Error('接口地址格式不正确')); return; }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname))) {
      reject(new Error('仅允许 HTTPS 接口；HTTP 仅限本机回环地址'));
      return;
    }
    if (opts.signal?.aborted) { reject(new Error('已取消')); return; }
    const body = opts.body !== undefined ? Buffer.from(opts.body, 'utf8') : null;
    const headers: Record<string, string | number> = {
      Accept: 'application/json',
      'User-Agent': 'SecureTransfer-AI/1.0',
      ...(opts.headers || {}),
    };
    if (body) headers['Content-Length'] = body.length;
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: opts.method || 'GET', headers }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        res.destroy();
        reject(new Error(`接口返回重定向（HTTP ${status}），已拒绝以防止密钥被转发到其他地址`));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const max = opts.maxBytes || 4 * 1024 * 1024;
      res.on('data', (c: Buffer) => {
        total += c.length;
        if (total > max) {
          req.destroy();
          reject(new Error(`接口响应超过 ${Math.round(max / 1024)} KB 限制`));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', (e) => reject(new Error('读取响应失败：' + e.message)));
    });
    const onAbort = () => { req.destroy(); reject(new Error('已取消')); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    req.setTimeout(opts.timeoutMs || 45000, () => {
      req.destroy();
      reject(new Error('请求超时，请检查网络或接口地址'));
    });
    req.on('error', (e) => reject(new Error('网络请求失败：' + e.message)));
    req.on('close', () => opts.signal?.removeEventListener('abort', onAbort));
    if (body) req.write(body);
    req.end();
  });
}

export function parseJsonResponse(res: HttpResponse): any {
  let data: any = null;
  try { data = JSON.parse(res.text); } catch { data = null; }
  if (res.status < 200 || res.status >= 300) {
    const msg = data?.error?.message || data?.message || data?.msg || res.text.slice(0, 300) || `HTTP ${res.status}`;
    const err: any = new Error(`接口返回 HTTP ${res.status}：${msg}`);
    err.status = res.status;
    throw err;
  }
  if (data === null) throw new Error('接口返回的不是有效 JSON');
  return data;
}

export interface SseResult {
  status: number;
  /** 未走 SSE（例如错误 JSON 或非流式响应）时返回完整文本 */
  text: string;
  isSse: boolean;
  streamError?: string;
}

/** SSE 流式请求：每收到一个 data 载荷回调一次，可立即中断读取；网络断开前已收到的内容会保留 */
export function httpSse(
  urlStr: string,
  opts: HttpOptions & { onData: (json: any) => void },
): Promise<SseResult> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try { u = new URL(urlStr); } catch { reject(new Error('接口地址格式不正确')); return; }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname))) {
      reject(new Error('仅允许 HTTPS 接口；HTTP 仅限本机回环地址'));
      return;
    }
    if (opts.signal?.aborted) { reject(new Error('aborted')); return; }
    const body = opts.body !== undefined ? Buffer.from(opts.body, 'utf8') : null;
    const headers: Record<string, string | number> = {
      Accept: 'text/event-stream, application/json',
      'User-Agent': 'SecureTransfer-AI/1.0',
      ...(opts.headers || {}),
    };
    if (body) headers['Content-Length'] = body.length;
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: opts.method || 'POST', headers }, (res) => {
      const status = res.statusCode || 0;
      const ct = String(res.headers['content-type'] || '');
      const isSse = ct.includes('text/event-stream');
      if (status < 200 || status >= 300 || !isSse) {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total <= 2 * 1024 * 1024) chunks.push(c);
        });
        res.on('end', () => resolve({ status, text: Buffer.concat(chunks).toString('utf8'), isSse: false }));
        res.on('error', (e) => reject(new Error('读取响应失败：' + e.message)));
        return;
      }
      let buf = '';
      let settled = false;
      let gotBytes = 0;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve({ status, text: '', isSse: true });
      };
      const handleLine = (line: string) => {
        const s = line.trim();
        if (!s.startsWith('data:')) return;
        const payload = s.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        try {
          const j = JSON.parse(payload);
          if (j?.error?.message) {
            req.destroy();
            finish(new Error(String(j.error.message)));
            return;
          }
          opts.onData(j);
        } catch { /* 忽略不完整的分片 */ }
      };
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        gotBytes += chunk.length;
        if (gotBytes > 16 * 1024 * 1024) { req.destroy(); finish(new Error('流式响应体积超限')); return; }
        buf += chunk;
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          handleLine(line);
        }
      });
      res.on('end', () => { if (buf.trim()) handleLine(buf); finish(); });
      res.on('error', (e) => finish(new Error('流式连接中断：' + e.message)));
      // 空闲超时（思考型模型首字可能较慢，给足 120 秒）
      var timer = setTimeout(() => { req.destroy(); finish(new Error('模型响应超时（120 秒无数据）')); }, 120000);
      const onAbort = () => { req.destroy(); finish(); };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      res.on('close', () => { opts.signal?.removeEventListener('abort', onAbort); clearTimeout(timer); });
    });
    req.setTimeout(opts.timeoutMs || 90000, () => { req.destroy(); reject(new Error('连接模型接口超时')); });
    req.on('error', (e: any) => { if (e?.message !== 'aborted' && !opts.signal?.aborted) reject(new Error('网络请求失败：' + e.message)); });
    if (body) req.write(body);
    req.end();
  });
}