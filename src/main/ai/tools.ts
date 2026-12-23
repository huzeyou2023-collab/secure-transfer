import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import type { AiSchedule } from './schedules';
import type { UpgradeState, UpgradeStep } from './upgrader';

export interface ToolContext {
  version: string;
  isPortable: boolean;
  simpleMode: boolean;
  contacts: () => any[];
  requests: () => Array<{ id: string; name: string; host?: string; keyRequired?: boolean }>;
  addFriend: (host: string, port: number, key?: string) => Promise<{ ok: boolean; pending?: boolean; error?: string }>;
  respondRequest: (id: string, accept: boolean, key?: string) => { success: boolean; error?: string };
  connect: (id: string) => Promise<{ success: boolean; pending?: boolean; error?: string }>;
  sendText: (id: string, text: string) => void;
  workspaceRoot: () => string;
  outputDir: () => string;
  schedule: {
    all(): AiSchedule[];
    create(input: any): AiSchedule;
    remove(id: string): boolean;
    runNow(id: string): Promise<{ ok: boolean; result?: string; error?: string }>;
  };
  quota: () => Promise<any>;
  notify: (title: string, body: string) => void;
  contactMeta: {
    getItem(id: string): { pinned?: boolean; hidden?: boolean; remark?: string };
    setItem(id: string, patch: { pinned?: boolean; hidden?: boolean; remark?: string }): any;
  };
  aiListControl: {
    setAiVisible(v: boolean): void;
    pinSeparator: (patch: { style?: string; label?: string; color?: string }) => void;
  };
  upgrade: {
    start(input: { steps: UpgradeStep[]; workspace: string; relaunchExe?: string; installCommand?: string }): { ok: boolean; error?: string; jobId?: string };
    pause(): { ok: boolean; error?: string };
    resume(): { ok: boolean; error?: string };
    cancel(): { ok: boolean; error?: string };
    getState(): UpgradeState | null;
  };
  openAiWindow: () => void;
}

const EDITABLE_EXT = new Set(['.ts', '.tsx', '.css', '.html', '.json', '.md', '.txt', '.svg']);
const SENSITIVE_READ = [/(^|[\\/])\.ssh($|[\\/])/i, /identity\.json$/i, /ai-config\.json$/i, /\.env(\.|$)/i, /id_rsa/i];

function fail(msg: string): { ok: false; error: string } {
  return { ok: false, error: msg };
}

function ensureWorkspace(ctx: ToolContext): string {
  const root = path.resolve(ctx.workspaceRoot() || '');
  if (!ctx.workspaceRoot()) throw new Error('尚未配置源码工作目录，请先在「设置 → AI」中填写或选择源码目录');
  if (!fs.existsSync(path.join(root, 'src', 'renderer'))) throw new Error('工作目录不是安全传输源码目录（缺少 src/renderer）');
  return root;
}

/**
 * 安全边界：
 * 1. 绝对禁止修改加密与传输引擎（src/main/secure/**）以及打包脚本链（防止引擎替换与协议不兼容）
 * 2. src/renderer、src/shared 可直接改（UI 与界面交互逻辑）
 * 3. 其余 src/main、src/preload 非核心文件允许改，但 AI 必须显式确认已告知用户需重新打包重启（confirmRisky=true）
 */
export function checkEditable(rel: string, confirmRisky?: boolean): { ok: boolean; needsRestart?: boolean; error?: string } {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm || norm.startsWith('/') || norm.includes('..') || /^[A-Za-z]:/.test(norm)) {
    return { ok: false, error: '路径必须是工作目录内的相对路径，且不能包含 ..' };
  }
  if (!EDITABLE_EXT.has(path.extname(norm).toLowerCase())) {
    return { ok: false, error: '不支持写入该类型文件' };
  }
  const forbiddenCore = /^src\/main\/secure\/|^build\/|^\.github\/|package-lock\.json$|^tsconfig/;
  if (forbiddenCore.test(norm)) {
    return {
      ok: false,
      error: '这是加密核心、密钥协商、传输引擎或安装安全链代码，修改后会导致协议不兼容或破坏端到端加密，禁止 AI 改动。功能与界面修改请在其他非核心模块进行。',
    };
  }
  const allowedRoot = /^(src\/renderer\/|src\/shared\/|src\/main\/|src\/preload\/)/.test(norm) || norm === 'package.json';
  if (!allowedRoot) return { ok: false, error: '只能修改 src/renderer、src/shared、src/main（非 secure 目录）、src/preload 或 package.json 下的代码文件' };
  if (norm === 'package.json') {
    return { ok: true, needsRestart: true };
  }
  if (/^src\/(main|preload)\//.test(norm) && !confirmRisky) {
    return {
      ok: false,
      needsRestart: true,
      error: '修改主进程/预加载逻辑需要重新构建并重启应用才会生效。请先向用户说明影响并征得同意后，再次调用本工具并传入 confirmRisky: true。',
    };
  }
  return { ok: true, needsRestart: /^src\/(main|preload)\//.test(norm) };
}

function resolveSource(ctx: ToolContext, rel: string): { root: string; abs: string; rel: string } {
  const root = ensureWorkspace(ctx);
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm || norm.startsWith('/') || norm.includes('..') || /^[A-Za-z]:/.test(norm)) throw new Error('路径必须位于工作目录内');
  const abs = path.resolve(root, norm);
  if (!abs.startsWith(root + path.sep) && abs !== root) throw new Error('路径越界');
  return { root, abs, rel: norm };
}

function listFiles(dir: string, base: string, out: string[], limit = 600): void {
  for (const name of fs.readdirSync(dir)) {
    if (out.length >= limit) return;
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = path.join(dir, name);
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) listFiles(p, base, out, limit);
    else out.push(path.relative(base, p).replace(/\\/g, '/'));
  }
}

function runShell(cmd: string, cwd: string, timeoutMs = 240000): Promise<{ ok: boolean; code: number | null; output: string }> {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmd], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn('/bin/sh', ['-c', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const push = (b: Buffer) => { out = (out + b.toString('utf8')).slice(-20000); };
    child.stdout && child.stdout.on('data', push);
    child.stderr && child.stderr.on('data', push);
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code, output: out.slice(-7000) }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, code: null, output: e.message }); });
  });
}

const SAFE_CMD_RE = /^(npm\s+(run|exec|install|ci|test|ls|view)\b|npx\s+(tsc|vite|electron-builder|tsx|node)\b|node\s+[\w./\\-]+\.c?js\b|git\s+(status|diff|log)\b)/i;
const UNSAFE_CMD_RE = /(rm\s+-rf|del\s+\/|rd\s+\/s|format\s|shutdown|taskkill|reg\s+(delete|add)|takeown|icacls|\|\s*sh\b|curl\b.*\|\s*(sh|bash))/i;

export function checkCommand(cmd: string): { ok: boolean; error?: string } {
  const c = cmd.trim();
  if (!c || c.length > 400) return { ok: false, error: '命令为空或过长' };
  if (UNSAFE_CMD_RE.test(c) || /[;&]\s*(del|rd|rm|format|shutdown|reg)\b/i.test(c)) return { ok: false, error: '包含高危或破坏性命令，已拒绝执行' };
  const parts = c.split(/\s*&&\s*/);
  for (const p of parts) {
    if (!SAFE_CMD_RE.test(p.trim())) return { ok: false, error: '命令不在允许范围（仅允许 npm run / npx tsc|vite|electron-builder、node 脚本等构建开发命令）：' + p };
  }
  return { ok: true };
}

export const TOOL_DEFINITIONS = [
  { type: 'function', function: { name: 'app_info', description: '获取当前应用状态：版本、界面模式、好友数量、待处理申请数量、源码目录配置状态、定时任务与后台升级状态。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'list_contacts', description: '列出全部联系人与局域网设备（ID、名称、IP、端口、是否在线、是否好友、是否设置连接密钥、置顶/隐藏状态）。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'list_friend_requests', description: '列出当前待处理的好友申请，区分是否需要输入连接密钥。', parameters: { type: 'object', properties: {} } } },
  {
    type: 'function', function: {
      name: 'add_friend', description: '向指定 IP 发送好友申请。connectionKey 可选：对方要求密钥时必须填相同密钥；不填即默认加密。默认端口 42815。',
      parameters: { type: 'object', properties: { host: { type: 'string' }, port: { type: 'integer' }, connectionKey: { type: 'string' } }, required: ['host'] },
    },
  },
  {
    type: 'function', function: {
      name: 'respond_friend_request', description: '同意或拒绝好友申请。申请要求密钥时，同意必须提供相同 connectionKey。',
      parameters: { type: 'object', properties: { requestId: { type: 'string' }, accept: { type: 'boolean' }, connectionKey: { type: 'string' } }, required: ['requestId', 'accept'] },
    },
  },
  {
    type: 'function', function: {
      name: 'connect_contact', description: '立即向联系人发起连接握手。',
      parameters: { type: 'object', properties: { contact: { type: 'string' } }, required: ['contact'] },
    },
  },
  {
    type: 'function', function: {
      name: 'send_message', description: '以用户身份向已建立好友发送一条文字消息。仅在用户明确要求发送时使用。',
      parameters: { type: 'object', properties: { contact: { type: 'string' }, text: { type: 'string' } }, required: ['contact', 'text'] },
    },
  },
  {
    type: 'function', function: {
      name: 'set_contact_pin_or_hide', description: '设置某个好友、局域网设备或 AI 的置顶、隐藏（不显示在列表但仍可搜索）或备注。target 传好友名、ID 或 ai（代表 AI 助手）。',
      parameters: {
        type: 'object',
        properties: { target: { type: 'string' }, pinned: { type: 'boolean' }, hidden: { type: 'boolean' }, remark: { type: 'string' } },
        required: ['target'],
      },
    },
  },
  {
    type: 'function', function: {
      name: 'set_pin_separator', description: '设置置顶与非置顶好友之间的分隔方式：none 不分隔 / color 颜色分隔 / note 备注文字分隔 / both 备注+颜色，可改分隔文字 label 与颜色 color（#RRGGBB）。',
      parameters: { type: 'object', properties: { style: { type: 'string', enum: ['none', 'color', 'note', 'both'] }, label: { type: 'string' }, color: { type: 'string' } } },
    },
  },
  {
    type: 'function', function: {
      name: 'open_ai_window', description: '打开独立的 AI 聊天窗口，方便边升级边对话。', parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function', function: {
      name: 'create_schedule',
      description: '创建定时任务，到期自动调用 AI 执行 prompt。kind=once 需 at（YYYY-MM-DD HH:mm 或 ISO，晚于当前时间）；kind=daily 需 daily（HH:mm）；kind=interval 需 intervalMinutes（≥5）。应用需运行。',
      parameters: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['once', 'daily', 'interval'] }, at: { type: 'string' }, daily: { type: 'string' }, intervalMinutes: { type: 'integer' }, prompt: { type: 'string' } }, required: ['kind', 'prompt'] },
    },
  },
  { type: 'function', function: { name: 'list_schedules', description: '列出全部定时任务、下次执行时间与最近结果。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'delete_schedule', description: '删除指定定时任务。', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
  { type: 'function', function: { name: 'run_schedule_now', description: '立即执行一次指定定时任务。', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
  {
    type: 'function', function: {
      name: 'read_file', description: '读取用户在本轮明确给出路径的文件或源码工作目录内文件，用于批量整理信息（禁读密钥文件）。',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function', function: {
      name: 'write_output_file', description: '把整理结果写入输出目录（工作目录下 ai-output，未配置工作目录时在应用数据目录 ai-output），filename 为纯文件名。',
      parameters: { type: 'object', properties: { filename: { type: 'string' }, content: { type: 'string' } }, required: ['filename', 'content'] },
    },
  },
  { type: 'function', function: { name: 'list_source_files', description: '列出源码工作目录 src 下（renderer/main/preload/shared）的代码文件。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'read_source_file', description: '读取源码目录中的代码或配置，用于了解当前实现后再修改。', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  {
    type: 'function', function: {
      name: 'write_source_file',
      description: '修改或创建源码文件（提交完整文件内容）。支持 src/renderer、src/shared、非 secure 的 src/main 与 src/preload、package.json。加密核心与传输引擎 src/main/secure 禁止修改。主进程文件修改需先告知用户并传 confirmRisky: true。写入前自动备份旧文件。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' }, reason: { type: 'string' }, confirmRisky: { type: 'boolean' } },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function', function: {
      name: 'run_command', description: '在源码工作目录运行开发构建命令（如 npm run build、npm run build:renderer、npx tsc -p tsconfig.main.json --noEmit）。禁止删除/格式化等危险命令。',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
  },
  {
    type: 'function', function: {
      name: 'start_background_upgrade',
      description: '启动后台自升级任务（独立进程执行，即使主程序关闭或重启也会继续，并在 AI 窗口显示进度条）。用户可在窗口中随时暂停、继续、停止。默认步骤：npm run build 与 npx electron-builder --win --x64。',
      parameters: {
        type: 'object',
        properties: {
          steps: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, command: { type: 'string' } }, required: ['name', 'command'] }, description: '自定义升级步骤列表，不传则用默认构建打包步骤' },
          relaunchExe: { type: 'string', description: '升级完成后自动启动的 exe 路径（可选，不传则仅构建打包）' },
          installCommand: { type: 'string', description: '打包完成后的安装/替换命令（可选，谨慎使用）' },
        },
      },
    },
  },
  { type: 'function', function: { name: 'control_background_upgrade', description: '控制后台升级任务：pause 暂停 / resume 继续 / cancel 停止 / status 查询状态。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['pause', 'resume', 'cancel', 'status'] } }, required: ['action'] } } },
  { type: 'function', function: { name: 'get_api_quota', description: '查询当前已配置 AI 服务商的账户余额或剩余额度。', parameters: { type: 'object', properties: {} } } },
];

function findContact(ctx: ToolContext, query: string): any {
  const q = String(query || '').trim().toLowerCase();
  if (!q) throw new Error('请提供联系人名称或 ID');
  if (q === 'ai' || q === 'ai助手' || q === 'ai 助手' || q === '__ai_assistant__') return { id: '__ai_assistant__', name: 'AI 助手', isAi: true };
  const list = ctx.contacts();
  const exact = list.find((c) => c.id === query || String(c.name || '').toLowerCase() === q);
  if (exact) return exact;
  const part = list.filter((c) => String(c.name || '').toLowerCase().includes(q));
  if (part.length === 1) return part[0];
  if (part.length > 1) throw new Error('匹配到多个联系人：' + part.map((c) => c.name).join('、') + '，请用更准确的名称或 ID');
  throw new Error('未找到联系人：' + query);
}

export async function executeTool(name: string, rawArgs: any, ctx: ToolContext, latestUserText: string): Promise<any> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  try {
    switch (name) {
      case 'app_info': {
        const contacts = ctx.contacts();
        const upg = ctx.upgrade.getState();
        return {
          ok: true, version: ctx.version, portable: ctx.isPortable,
          mode: ctx.simpleMode ? '简易模式' : '完整界面',
          defaultPort: 42815, contacts: contacts.length,
          online: contacts.filter((c) => c.online).length,
          friendRequests: ctx.requests().length,
          workspaceConfigured: !!ctx.workspaceRoot() && fs.existsSync(path.join(ctx.workspaceRoot(), 'src', 'renderer')),
          schedules: ctx.schedule.all().length,
          upgrade: upg ? { status: upg.status, percent: upg.percent, message: upg.message } : null,
        };
      }
      case 'list_contacts':
        return {
          ok: true,
          contacts: ctx.contacts().map((c) => {
            const m = ctx.contactMeta.getItem(c.id);
            return { id: c.id, name: c.name, host: c.host, port: c.port, online: !!c.online, friend: c.friend !== false, lan: !!c.lan, hasCustomKey: !!c.hasCustomKey, pinned: !!m.pinned, hidden: !!m.hidden, remark: m.remark || '' };
          }),
        };
      case 'list_friend_requests':
        return { ok: true, requests: ctx.requests().map((r) => ({ id: r.id, name: r.name, host: r.host, keyRequired: !!r.keyRequired })) };
      case 'add_friend': {
        const host = String(args.host || '').trim();
        if (!host) return fail('缺少 host');
        const port = Math.max(1, Math.min(65535, Number(args.port) || 42815));
        const key = args.connectionKey ? String(args.connectionKey) : undefined;
        const r = await ctx.addFriend(host, port, key);
        return r.ok ? { ok: true, pending: !!r.pending, message: r.pending ? '好友申请已发送，等待对方同意' : '已添加' } : fail(r.error || '添加失败');
      }
      case 'respond_friend_request': {
        const q = String(args.requestId || '').trim();
        const reqs = ctx.requests();
        const req = reqs.find((r) => r.id === q) || reqs.find((r) => r.name === q);
        if (!req) return fail('未找到待处理的好友申请：' + q);
        const r = ctx.respondRequest(req.id, !!args.accept, args.connectionKey ? String(args.connectionKey) : undefined);
        return r.success ? { ok: true, message: args.accept ? '已同意好友申请' : '已拒绝好友申请' } : fail(r.error || '处理失败');
      }
      case 'connect_contact': {
        const c = findContact(ctx, String(args.contact || ''));
        if (c.isAi) return fail('AI 助手无需网络连接');
        const r = await ctx.connect(c.id);
        return r.success ? { ok: true, message: r.pending ? '正在连接' : '已连接' } : fail(r.error || '连接失败');
      }
      case 'send_message': {
        const c = findContact(ctx, String(args.contact || ''));
        if (c.isAi) return fail('给 AI 发消息请直接在 AI 对话中进行，本工具用于给好友发消息');
        const text = String(args.text || '').trim();
        if (!text) return fail('消息内容不能为空');
        ctx.sendText(c.id, text.slice(0, 5000));
        return { ok: true, message: `已发送给 ${c.name}` };
      }
      case 'set_contact_pin_or_hide': {
        const c = findContact(ctx, String(args.target || ''));
        const patch: any = {};
        if (args.pinned !== undefined) patch.pinned = !!args.pinned;
        if (args.hidden !== undefined) patch.hidden = !!args.hidden;
        if (args.remark !== undefined) patch.remark = String(args.remark);
        ctx.contactMeta.setItem(c.id, patch);
        return { ok: true, message: `已更新「${c.name}」的显示设置` };
      }
      case 'set_pin_separator': {
        const style = ['none', 'color', 'note', 'both'].includes(args.style) ? args.style : undefined;
        const color = /^#[0-9a-fA-F]{6}$/.test(String(args.color || '')) ? args.color : undefined;
        ctx.aiListControl.pinSeparator({ style, label: args.label !== undefined ? String(args.label) : undefined, color });
        return { ok: true, message: '置顶分隔样式已更新' };
      }
      case 'open_ai_window':
        ctx.openAiWindow();
        return { ok: true, message: '已打开独立 AI 聊天窗口' };
      case 'create_schedule': {
        const s = ctx.schedule.create(args);
        return { ok: true, schedule: s, message: `已创建定时任务，下次执行时间 ${new Date(s.nextRun).toLocaleString('zh-CN')}` };
      }
      case 'list_schedules': return { ok: true, schedules: ctx.schedule.all() };
      case 'delete_schedule': return ctx.schedule.remove(String(args.id || '')) ? { ok: true, message: '已删除定时任务' } : fail('未找到该定时任务');
      case 'run_schedule_now': {
        const r = await ctx.schedule.runNow(String(args.id || ''));
        return r.ok ? { ok: true, result: r.result } : fail(r.error || '执行失败');
      }
      case 'read_file': {
        const raw = String(args.path || '').trim();
        if (!raw) return fail('缺少路径');
        const ws = ctx.workspaceRoot() ? path.resolve(ctx.workspaceRoot()) : '';
        const p = path.isAbsolute(raw) ? path.resolve(raw) : (ws ? path.resolve(ws, raw) : '');
        if (!p) return fail('相对路径需要先配置源码工作目录');
        const inWs = ws && (p === ws || p.startsWith(ws + path.sep));
        const mentioned = latestUserText.includes(raw) || latestUserText.includes(p);
        if (!inWs && !mentioned) return fail('出于安全考虑，只能读取源码目录内的文件，或你在本轮消息中明确给出路径的文件');
        if (SENSITIVE_READ.some((re) => re.test(p))) return fail('该文件可能包含密钥或隐私凭据，禁止读取');
        const st = fs.statSync(p);
        if (!st.isFile()) return fail('不是文件');
        if (st.size > 300 * 1024) return fail('文件超过 300 KB，请分段提供');
        const buf = fs.readFileSync(p);
        if (buf.includes(0)) return fail('检测到二进制文件，暂不支持读取');
        return { ok: true, path: p, text: buf.toString('utf8') };
      }
      case 'write_output_file': {
        const base = path.resolve(ctx.workspaceRoot() ? path.join(ctx.workspaceRoot(), 'ai-output') : ctx.outputDir());
        fs.mkdirSync(base, { recursive: true });
        const name = path.basename(String(args.filename || 'output.txt')).replace(/[<>:"|?*]/g, '_').slice(0, 100) || 'output.txt';
        const content = String(args.content ?? '');
        if (Buffer.byteLength(content, 'utf8') > 3 * 1024 * 1024) return fail('内容超过 3 MB 限制');
        const p = path.join(base, name);
        fs.writeFileSync(p, content, 'utf8');
        return { ok: true, path: p, bytes: Buffer.byteLength(content, 'utf8'), message: '已保存到 ' + p };
      }
      case 'list_source_files': {
        const root = ensureWorkspace(ctx);
        const out: string[] = [];
        for (const sub of ['src/renderer', 'src/main', 'src/preload', 'src/shared']) {
          const p = path.join(root, sub);
          if (fs.existsSync(p)) listFiles(p, root, out);
        }
        return { ok: true, files: out };
      }
      case 'read_source_file': {
        const { abs, rel } = resolveSource(ctx, String(args.path || ''));
        const allowedRead = /^(src\/(renderer|main|preload|shared)\/|package\.json$|README\.md$|tsconfig)/.test(rel);
        if (!allowedRead) return fail('该路径不在可读取源码范围内');
        if (!fs.existsSync(abs)) return fail('文件不存在：' + rel);
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 400 * 1024) return fail('文件不存在或超过 400 KB');
        return { ok: true, path: rel, text: fs.readFileSync(abs, 'utf8') };
      }
      case 'write_source_file': {
        const rel = String(args.path || '');
        const check = checkEditable(rel, !!args.confirmRisky);
        if (!check.ok) return fail(check.error || '路径不允许修改');
        const { abs, rel: norm } = resolveSource(ctx, rel);
        let content = String(args.content ?? '');
        if (!content.length) return fail('文件内容为空');
        if (norm === 'package.json') {
          try {
            const nextPkg = JSON.parse(content);
            const curPkg = JSON.parse(fs.readFileSync(abs, 'utf8'));
            const lockDeps = ['electron', 'electron-builder'];
            for (const dep of lockDeps) {
              if (nextPkg.devDependencies?.[dep] && curPkg.devDependencies?.[dep] && nextPkg.devDependencies[dep] !== curPkg.devDependencies[dep]) {
                return fail(`禁止更换 ${dep} 引擎版本（${curPkg.devDependencies[dep]} → ${nextPkg.devDependencies[dep]}），会导致原生模块与打包不兼容`);
              }
            }
          } catch (e: any) { return fail('package.json 格式错误：' + e.message); }
        }
        if (Buffer.byteLength(content, 'utf8') > 512 * 1024) return fail('文件内容超过 512 KB 限制');
        let backup = '';
        if (fs.existsSync(abs)) {
          const bdir = path.join(ensureWorkspace(ctx), 'ai-output', 'backups', String(Date.now()));
          backup = path.join(bdir, norm.replace(/[\\/]/g, '__'));
          fs.mkdirSync(bdir, { recursive: true });
          fs.copyFileSync(abs, backup);
        } else {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
        }
        fs.writeFileSync(abs, content, 'utf8');
        return {
          ok: true, path: norm, bytes: Buffer.byteLength(content, 'utf8'), backup: backup || '新建文件',
          needsRestart: !!check.needsRestart,
          message: check.needsRestart
            ? '已写入主进程/预加载文件。必须重新构建并重启应用后才会生效，建议调用 start_background_upgrade 进行后台升级。'
            : '已写入界面/逻辑代码。可运行 npm run build 或调用 start_background_upgrade 使其生效。',
        };
      }
      case 'run_command': {
        const root = ensureWorkspace(ctx);
        const cmd = String(args.command || '').trim();
        const chk = checkCommand(cmd);
        if (!chk.ok) return fail(chk.error || '命令被拒绝');
        const r = await runShell(cmd, root);
        return r.ok ? { ok: true, output: r.output, message: '命令执行成功' } : fail(`命令退出码 ${r.code}：\n${r.output}`);
      }
      case 'start_background_upgrade': {
        const root = ensureWorkspace(ctx);
        const steps: UpgradeStep[] = Array.isArray(args.steps) && args.steps.length
          ? args.steps.map((s: any) => ({ name: String(s?.name || '执行步骤').slice(0, 60), command: String(s?.command || '').trim() }))
          : [
              { name: '构建代码', command: 'npm run build' },
              { name: '打包安装程序与便携版', command: 'npx electron-builder --win --x64' },
            ];
        for (const st of steps) {
          const chk = checkCommand(st.command);
          if (!chk.ok) return fail(chk.error || '命令被拒绝');
        }
        const r = ctx.upgrade.start({ steps, workspace: root, relaunchExe: String(args.relaunchExe || ''), installCommand: String(args.installCommand || '') });
        return r.ok
          ? { ok: true, jobId: r.jobId, message: '后台升级已启动。进度条已显示在 AI 聊天窗口中，你可以随时告诉用户可暂停或继续，甚至关闭主窗口也会继续。' }
          : fail(r.error || '启动后台升级失败');
      }
      case 'control_background_upgrade': {
        const a = String(args.action || '');
        if (a === 'pause') { const r = ctx.upgrade.pause(); return r.ok ? { ok: true, message: '已请求暂停，将在当前步骤结束后暂停' } : fail(r.error || '暂停失败'); }
        if (a === 'resume') { const r = ctx.upgrade.resume(); return r.ok ? { ok: true, message: '已继续升级' } : fail(r.error || '继续失败'); }
        if (a === 'cancel') { const r = ctx.upgrade.cancel(); return r.ok ? { ok: true, message: '已停止升级' } : fail(r.error || '停止失败'); }
        return { ok: true, state: ctx.upgrade.getState() || '当前无升级任务' };
      }
      case 'get_api_quota': return await ctx.quota();
      default: return fail('未知工具：' + name);
    }
  } catch (e: any) {
    return fail(e?.message || '工具执行失败');
  }
}