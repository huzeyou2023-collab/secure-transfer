/**
 * 联网模块：GitHub 更新检测 / 下载 / 安装，以及「完整界面」资源包下载解压。
 * 更新源 1：huzeyou2023-collab/secure-transfer（Releases）
 * 更新源 2：huzeyou2023-collab/secure-transfer-resources（manifest.json，含完整界面包与备用更新清单）
 */
import { app } from 'electron';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { spawn } from 'child_process';
import { pipeline } from 'stream/promises';

export const REPO_APP = 'huzeyou2023-collab/secure-transfer';
export const REPO_RES = 'huzeyou2023-collab/secure-transfer-resources';
const UA = 'secure-transfer-updater';

export interface Progress { received: number; total: number; percent: number }

export type UpdateChannel = 'dev' | 'stable';

export interface UpdateInfo {
  current: string;
  latest: string;
  hasUpdate: boolean;
  notes: string;
  url: string;
  /** 下载失败时的备用地址（GitHub 网页下载地址） */
  fallbackUrl?: string;
  size: number;
  assetName: string;
  source: string;
  channel?: UpdateChannel;
  error?: string;
}

export function parseVer(v: string): number[] {
  const nums = String(v || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  while (nums.length < 4) nums.push(0);
  return nums.slice(0, 4);
}

/** a > b 返回 1，a < b 返回 -1，相等 0 */
export function cmpVer(a: string, b: string): number {
  const x = parseVer(a);
  const y = parseVer(b);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

function openUrl(url: string, headers: Record<string, string> = {}, redirects = 5, timeoutMs = 20000, signal?: AbortSignal): Promise<import('http').IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': UA, ...headers }, timeout: timeoutMs, signal }, (res) => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume();
        if (redirects <= 0) { reject(new Error('重定向过多')); return; }
        const next = new URL(res.headers.location, url).toString();
        openUrl(next, headers, redirects - 1, timeoutMs, signal).then(resolve, reject);
        return;
      }
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error('HTTP ' + code));
        return;
      }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

export async function getJson(url: string): Promise<any> {
  const res = await openUrl(url, { Accept: 'application/vnd.github+json' });
  const chunks: Buffer[] = [];
  for await (const c of res) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
}

export function downloadFile(url: string, dest: string, onProgress?: (p: Progress) => void, headers?: Record<string, string>, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let out: fs.WriteStream | null = null;
    openUrl(url, headers || {}, 5, 120000, signal).then(async (res) => {
      const total = Number(res.headers['content-length'] || 0);
      let received = 0;
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        out = fs.createWriteStream(dest);
        res.on('data', (c: Buffer) => {
          received += c.length;
          if (onProgress) onProgress({ received, total, percent: total ? Math.round((received / total) * 100) : 0 });
        });
        await pipeline(res, out);
        resolve();
      } catch (e) {
        res.destroy();
        out?.destroy();
        try { fs.unlinkSync(dest); } catch { /* 忽略 */ }
        reject(signal?.aborted ? new Error('已取消下载') : e);
      }
    }, (e) => {
      try { out?.destroy(); fs.unlinkSync(dest); } catch { /* 忽略 */ }
      reject(signal?.aborted ? new Error('已取消下载') : e);
    });
  });
}

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_') || 'update.exe';
}

function decodeName(url: string): string {
  try { return decodeURIComponent(url.split('/').pop() || ''); } catch { return url.split('/').pop() || ''; }
}

/** api.github.com 的发布资产要带二进制 Accept 头；其余地址不带 */
function apiHeaders(url: string): Record<string, string> {
  return /^https:\/\/api\.github\.com\//.test(url) ? { Accept: 'application/octet-stream' } : {};
}

/** 只比前三段 Major.Minor.Build（正式版渠道忽略第 4 位构建号差异） */
export function cmpTriple(a: string, b: string): number {
  const x = parseVer(a), y = parseVer(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

function findExeAsset(rel: any, want: string, wantAscii: string): any {
  return (rel?.assets || []).find((a: any) => {
    const n = String(a.name || '');
    return /\.exe$/i.test(n) && (n.includes(want) || n.toLowerCase().includes(wantAscii));
  });
}

/**
 * 检测更新：channel='dev' 跟随第 4 位构建号更新（默认）；channel='stable' 仅在 Major.Minor.Build 前三位升级时推送。
 * targetVersion 指定时取该版本发布（同版本修复用，不做渠道过滤）。
 */
export async function checkUpdate(isPortable: boolean, targetVersion?: string, channel: UpdateChannel = 'stable'): Promise<UpdateInfo> {
  const current = app.getVersion();
  const want = isPortable ? '便携版' : '安装程序';
  // GitHub 会把资产名里的非 ASCII 字符替换成点，故同时接受 ASCII 名称
  const wantAscii = isPortable ? 'portable' : 'setup';
  const mode: UpdateChannel = channel === 'stable' ? 'stable' : 'dev';
  const base: UpdateInfo = { current, latest: current, hasUpdate: false, notes: '', url: '', size: 0, assetName: '', source: 'none', channel: mode };
  const tag = targetVersion ? String(targetVersion).replace(/^v/i, '') : '';
  const manifestUrl = `https://raw.githubusercontent.com/${REPO_RES}/main/manifest.json?t=${Date.now()}`;

  const buildFromRelease = (rel: any, effectiveChannel: UpdateChannel): UpdateInfo | null => {
    const latest = String(rel?.tag_name || '').replace(/^v/i, '');
    const asset = findExeAsset(rel, want, wantAscii);
    if (!latest || !asset) return null;
    const apiUrl = Number(asset.id) ? `https://api.github.com/repos/${REPO_APP}/releases/assets/${asset.id}` : '';
    const newer = effectiveChannel === 'stable' ? cmpTriple(latest, current) > 0 : cmpVer(latest, current) > 0;
    return {
      current,
      latest,
      hasUpdate: targetVersion ? cmpVer(latest, current) > 0 : newer,
      notes: String(rel.body || '').slice(0, 600),
      url: apiUrl || String(asset.browser_download_url),
      fallbackUrl: apiUrl ? String(asset.browser_download_url) : '',
      size: Number(asset.size) || 0,
      assetName: String(asset.name),
      source: 'github',
      channel: effectiveChannel,
    };
  };

  const buildFromManifest = (entry: any, effectiveChannel: UpdateChannel, fallbackNotes?: string): UpdateInfo | null => {
    if (!entry?.version) return null;
    const url = isPortable ? entry.portable : entry.installer;
    const latest = String(entry.version).replace(/^v/i, '');
    if (!url) return null;
    const urlName = decodeName(String(url));
    const newer = effectiveChannel === 'stable' ? cmpTriple(latest, current) > 0 : cmpVer(latest, current) > 0;
    return {
      current,
      latest,
      hasUpdate: targetVersion ? cmpVer(latest, current) > 0 : newer,
      notes: String(entry.notes || fallbackNotes || '').slice(0, 600),
      url: String(url),
      size: Number(isPortable ? entry.portableSize : entry.installerSize) || 0,
      assetName: /\.exe$/i.test(urlName) ? urlName : `secure-transfer-${isPortable ? 'portable' : 'setup'}-v${latest}.exe`,
      source: 'mirror',
      channel: effectiveChannel,
    };
  };

  if (mode === 'stable' && !tag) {
    // 正式版渠道：优先按资源清单的 stable 指针锁定正式版 Release，保证不会下载到更新的构建号开发版
    let m: any = null;
    try { m = await getJson(manifestUrl); } catch { /* 下面回退 GitHub 最新正式标签 */ }
    const stableEntry = m?.stable && typeof m.stable === 'object' ? m.stable : (m?.stableVersion ? { version: m.stableVersion } : null);
    if (stableEntry?.version) {
      const sv = String(stableEntry.version).replace(/^v/i, '');
      try {
        const rel = await getJson(`https://api.github.com/repos/${REPO_APP}/releases/tags/v${sv}`);
        const fromRel = buildFromRelease(rel, 'stable');
        if (fromRel && fromRel.latest === sv) return fromRel;
      } catch { /* 回落清单内地址 */ }
      const fromMirror = buildFromManifest(stableEntry, 'stable');
      if (fromMirror && fromMirror.latest === sv) return fromMirror;
    }
    // 清单无 stable 字段时的兼容回退：仍只按前三位判断是否提示更新，下载地址也只在前三位确实有新版时才可用
    try {
      const rel = await getJson(`https://api.github.com/repos/${REPO_APP}/releases/latest`);
      const fromRel = buildFromRelease(rel, 'stable');
      if (fromRel) return fromRel;
    } catch { /* 继续尝试清单 latest */ }
    try {
      const m2 = m || await getJson(manifestUrl);
      const fromMirror = buildFromManifest(m2?.latest, 'stable');
      if (fromMirror) return fromMirror;
    } catch { /* 忽略 */ }
    return { ...base, error: '正式版更新源暂时不可用' };
  }

  try {
    const relUrl = tag
      ? `https://api.github.com/repos/${REPO_APP}/releases/tags/v${tag}`
      : `https://api.github.com/repos/${REPO_APP}/releases/latest`;
    const rel = await getJson(relUrl);
    const out = buildFromRelease(rel, 'dev');
    if (!out) throw new Error('发布包缺少' + want + '文件');
    return out;
  } catch (e: any) {
    try {
      const m = await getJson(manifestUrl);
      const out = buildFromManifest(m?.latest, 'dev');
      if (!out) throw new Error('备用更新源不可用');
      return out;
    } catch {
      return { ...base, error: e?.message || '检测失败' };
    }
  }
}

/** 提权启动安装器：PowerShell Start-Process -Verb RunAs 触发 UAC，返回是否成功启动 */
function runElevated(exe: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const q = (s: string) => "'" + s.replace(/'/g, "''") + "'";
    const list = args.length ? ' -ArgumentList @(' + args.map(q).join(',') + ')' : '';
    const cmd = `try { Start-Process -FilePath ${q(exe)}${list} -Verb RunAs -ErrorAction Stop } catch { exit 2 }`;
    const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => resolve(false));
    p.on('exit', (code) => resolve(code === 0));
  });
}

/** 下载并启动安装：安装版经 UAC 提权后静默安装，便携版把新版放到 exe 旁边并启动 */
export async function installUpdate(info: UpdateInfo, isPortable: boolean, onProgress?: (p: Progress) => void, signal?: AbortSignal): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }> {
  const name = safeName(info.assetName);
  const dest = path.join(os.tmpdir(), 'secure-transfer-update', name);
  try {
    try {
      await downloadFile(info.url, dest, onProgress, apiHeaders(info.url), signal);
    } catch (e) {
      if (signal?.aborted) return { ok: false, canceled: true, error: '已取消下载' };
      if (!info.fallbackUrl) throw e;
      await downloadFile(info.fallbackUrl, dest, onProgress, undefined, signal);
    }
    if (isPortable) {
      const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
      const target = path.join(portableDir, name);
      fs.copyFileSync(dest, target);
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, path: target };
    }
    if (!(await runElevated(dest, ['/S']))) return { ok: false, error: '需要管理员权限，安装已取消' };
    return { ok: true, path: dest };
  } catch (e: any) {
    if (signal?.aborted) return { ok: false, canceled: true, error: '已取消下载' };
    return { ok: false, error: e?.message || '下载失败' };
  }
}

export interface FullUiInfo { version: string; url: string; sha256: string; size: number }

function normUiVersion(v: unknown): string {
  return String(v || '').replace(/^v/i, '');
}

function fullUiFromEntry(want: string, f: any): FullUiInfo | null {
  if (!f?.url) return null;
  const version = normUiVersion(f.version || want);
  if (version !== want) return null;
  return { version, url: String(f.url), sha256: String(f.sha256 || ''), size: Number(f.size) || 0 };
}

async function fetchFullUiFromRelease(want: string): Promise<FullUiInfo> {
  let lastError: unknown;
  for (const tag of [`full-ui-v${want}`, `full-ui-${want}`]) {
    try {
      const rel = await getJson(`https://api.github.com/repos/${REPO_RES}/releases/tags/${tag}`);
      const asset = (rel.assets || []).find((a: any) => /^full-ui-.*\.zip$/i.test(String(a.name || '')));
      if (asset?.url) {
        return { version: want, url: String(asset.url), sha256: '', size: Number(asset.size) || 0 };
      }
    } catch (e) { lastError = e; }
  }
  throw lastError instanceof Error ? lastError : new Error(`未找到 full-ui ${want} 资源`);
}

export async function fetchFullUiInfo(appVersion?: string): Promise<FullUiInfo> {
  const want = normUiVersion(appVersion || app.getVersion());
  let manifest: any = null;
  let manifestError = '';
  try {
    manifest = await getJson(`https://raw.githubusercontent.com/${REPO_RES}/main/manifest.json?t=${Date.now()}`);
  } catch (e: any) {
    manifestError = e?.message || 'manifest 获取失败';
  }

  const versions = manifest?.fullUi?.versions || manifest?.fullUiVersions || manifest?.fullUiHistory;
  const mapped = versions?.[want] || (Array.isArray(versions) ? versions.find((v: any) => normUiVersion(v.version) === want) : null);
  const fromMap = fullUiFromEntry(want, mapped);
  if (fromMap) return fromMap;

  const latest = fullUiFromEntry(want, manifest?.fullUi);
  if (latest) return latest;

  try {
    return await fetchFullUiFromRelease(want);
  } catch (releaseError: any) {
    const available = manifest?.fullUi?.version ? `，当前清单版本为 v${normUiVersion(manifest.fullUi.version)}` : '';
    throw new Error(`找不到与程序 v${want} 精确匹配的完整界面包${available}。${manifestError || releaseError?.message || ''}`);
  }
}

function expandZip(zip: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const q = (s: string) => "'" + s.replace(/'/g, "''") + "'";
    const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath ${q(zip)} -DestinationPath ${q(dest)} -Force`], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('解压失败：' + (err.trim() || code)))));
  });
}

/** 逐项递归复制：不用 fs.cpSync——Node 22 的 C++ 快速路径遇到非 ASCII 路径会静默漏拷 */
function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/** 从资源仓库下载指定版本完整界面包并解压到 destDir；取消时清理临时文件，不覆盖已安装目录 */
export async function installFullUi(
  destDir: string,
  appVersion: string,
  onProgress?: (p: Progress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const want = appVersion.replace(/^v/i, '');
  const info = await fetchFullUiInfo(want);
  if (info.version !== want) throw new Error(`完整界面包为 v${info.version}，与当前程序 v${want} 不匹配`);
  const zip = path.join(os.tmpdir(), `secure-transfer-full-ui-${Date.now()}.zip`);
  const tmp = zip.replace(/\.zip$/, '');
  try {
    await downloadFile(info.url, zip, onProgress, apiHeaders(info.url), signal);
    if (signal?.aborted) throw new Error('已取消下载');
    if (info.sha256) {
      const h = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
      if (h.toLowerCase() !== info.sha256.toLowerCase()) throw new Error('完整界面包校验失败');
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    await expandZip(zip, tmp);
    if (!fs.existsSync(path.join(tmp, 'index.html'))) throw new Error('完整界面包内容不完整');
    if (signal?.aborted) throw new Error('已取消下载');
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    copyDir(tmp, destDir);
    if (!fs.existsSync(path.join(destDir, 'index.html'))) throw new Error('完整界面复制失败');
    fs.writeFileSync(path.join(destDir, 'version.json'), JSON.stringify({ version: want }));
  } finally {
    try { fs.rmSync(zip, { force: true }); } catch { /* 忽略 */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}
