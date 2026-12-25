import { EventEmitter } from 'events';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { app } from 'electron';
import { AiConfigStore, normalizeBaseUrl, originOf, type AiConfig } from './config';
import { getPreset } from './presets';
import { httpRequest, httpSse, parseJsonResponse } from './http';
import { AiScheduler } from './schedules';
import { TOOL_DEFINITIONS, executeTool, type ToolContext } from './tools';
import { AiUpgrader, type UpgradeState } from './upgrader';
import { readContactMeta, writeContactMeta, normalizeSeparator, type ContactMetaItem, type PinSeparatorPrefs } from '../contact-meta';
import type { Store } from '../secure/store';

export const AI_FRIEND_ID = '__ai_assistant__';

export interface AiDraftInput {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  presetId?: string;
}

export interface ToolEvent {
  id: string;
  name: string;
  argsSummary: string;
  ok: boolean;
  message: string;
  status: 'running' | 'done' | 'failed';
  ts: number;
}

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'notice';
  content: string;
  reasoning?: string;
  tools?: ToolEvent[];
  ts: number;
  stopped?: boolean;
  model?: string;
}

interface ModelMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

export interface AiPublicState {
  messages: UiMessage[];
  busy: boolean;
  streamingContent: string;
  streamingReasoning: string;
  liveTools: ToolEvent[];
  phase: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number; requests: number };
  upgrade: UpgradeState | null;
  configured: boolean;
}

interface RoundResult {
  content: string;
  reasoning: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  aborted: boolean;
}

export class AiService extends EventEmitter {
  readonly configStore: AiConfigStore;
  readonly scheduler: AiScheduler;
  readonly upgrader: AiUpgrader;
  private messages: UiMessage[] = [];
  private conv: ModelMsg[] = [];
  private usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, requests: 0 };
  private busy = false;
  private stopFlag = false;
  private abortHttp: AbortController | null = null;
  private streamingContent = '';
  private streamingReasoning = '';
  private liveTools: ToolEvent[] = [];
  private phase = '';
  private emitTimer: NodeJS.Timeout | null = null;
  private openWindowFn: (() => void) | null = null;
  private supplementQueue: string[] = [];
  private pending = new Map<string, { id: string; name: string; host?: string; keyRequired?: boolean }>();

  constructor(
    private store: Store,
    private peers: any,
    private meta: { version: string; isPortable: boolean; simpleMode: () => boolean; notify: (title: string, body: string) => void },
  ) {
    super();
    this.configStore = new AiConfigStore(store);
    const saved = store.readJson<{ messages?: UiMessage[]; conv?: ModelMsg[]; usage?: any } | null>('ai-chat.json', null);
    if (saved?.messages) this.messages = saved.messages.slice(-300);
    if (saved?.conv) this.conv = saved.conv.slice(-80);
    if (saved?.usage) this.usage = { ...this.usage, ...saved.usage };

    this.scheduler = new AiScheduler(store);
    this.scheduler.start(
      async (prompt) => this.runHeadless(prompt),
      (title, body) => {
        this.pushNotice(`【定时任务】${title}：${body.slice(0, 600)}`);
        meta.notify(title, body);
      },
    );

    this.upgrader = new AiUpgrader(store.root, (s, note) => {
      if (note) this.pushNotice(`【后台升级】${note}`);
      this.emitState();
    });

    peers.on('friendreq', (r: any) => {
      if (r?.id) this.pending.set(String(r.id), { id: String(r.id), name: String(r.name || r.id), host: r.host, keyRequired: !!r.keyRequired });
      this.emitState();
    });
    peers.on('friendaccept', (r: any) => {
      if (r?.id) this.pending.delete(String(r.id));
    });
    peers.on('frienddeny', (r: any) => {
      if (r?.id) this.pending.delete(String(r.id));
    });
  }

  /** 注册需要接收 AI 状态广播与独立窗口触发的主进程窗口回调 */
  bindWindows(getWindows: () => BrowserWindowLike[], openWindow: () => void): void {
    this.openWindowFn = openWindow;
    this.on('open-window', () => { try { openWindow(); } catch { /* ignore */ } });
    this.on('push', (state: AiPublicState) => {
      for (const w of getWindows()) {
        try { if (w && !w.isDestroyed()) w.webContents.send('ai:state', state); } catch { /* 窗口销毁中 */ }
      }
    });
    this.on('meta-push', (m: any) => {
      for (const w of getWindows()) {
        try { if (w && !w.isDestroyed()) w.webContents.send('contact-meta:changed', m); } catch { /* ignore */ }
      }
    });
    this.on('config-push', (c: any) => {
      for (const w of getWindows()) {
        try { if (w && !w.isDestroyed()) w.webContents.send('ai:config-changed', c); } catch { /* ignore */ }
      }
    });
  }

  private saveChat(): void {
    this.store.writeJson('ai-chat.json', {
      messages: this.messages.slice(-300),
      conv: this.conv.slice(-80),
      usage: this.usage,
    });
  }

  private emitState(immediate = false): void {
    if (immediate) {
      if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = null; }
      this.emit('push', this.getState());
      return;
    }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emit('push', this.getState());
    }, 35);
  }

  private pushNotice(content: string): void {
    this.messages.push({ id: 'n' + Date.now() + Math.random().toString(36).slice(2, 5), role: 'notice', content, ts: Date.now() });
    this.messages = this.messages.slice(-300);
    this.saveChat();
    this.emitState(true);
  }

  getState(): AiPublicState {
    return {
      messages: [...this.messages],
      busy: this.busy,
      streamingContent: this.streamingContent,
      streamingReasoning: this.streamingReasoning,
      liveTools: [...this.liveTools],
      phase: this.phase,
      model: this.configStore.config().model,
      usage: { ...this.usage },
      upgrade: this.upgrader.getState(),
      configured: this.isConfigured(),
    };
  }

  isConfigured(): boolean {
    const cfg = this.configStore.config();
    const preset = getPreset(cfg.presetId);
    return !!(this.configStore.apiKey() || preset.local);
  }

  getConfig() {
    return this.configStore.publicConfig();
  }

  saveConfig(patch: Partial<AiConfig> & { apiKey?: string }) {
    const r = this.configStore.save(patch);
    this.emitState(true);
    this.emit('config-push', r.config);
    return r;
  }

  clearKey() {
    const c = this.configStore.clearKey();
    this.emitState(true);
    this.emit('config-push', c);
    return c;
  }

  /** 删除 AI 好友：清除本地 API 配置（密钥与接口配置），AI 从好友列表隐藏 */
  removeAiAndConfig() {
    if (this.busy) this.stop();
    const c = this.configStore.resetAll();
    this.emitState(true);
    this.emit('config-push', c);
    return c;
  }

  getContactMeta() {
    return readContactMeta(this.store);
  }

  setContactMetaItem(id: string, patch: Partial<ContactMetaItem>) {
    const st = readContactMeta(this.store);
    const key = String(id || '').slice(0, 128);
    if (!key) return st;
    const cur: ContactMetaItem = { ...(st.items[key] || {}) };
    if (patch.pinned !== undefined) cur.pinned = !!patch.pinned;
    if (patch.hidden !== undefined) cur.hidden = !!patch.hidden;
    if (patch.remark !== undefined) cur.remark = String(patch.remark).trim().slice(0, 40) || undefined;
    st.items[key] = cur;
    writeContactMeta(this.store, st);
    this.emit('meta-push', st);
    return st;
  }

  setPinSeparator(prefs: Partial<PinSeparatorPrefs>) {
    const st = readContactMeta(this.store);
    st.prefs = normalizeSeparator({ ...st.prefs, ...(prefs || {}) });
    writeContactMeta(this.store, st);
    this.emit('meta-push', st);
    return st;
  }

  private draftHeaders(draft?: AiDraftInput): { baseUrl: string; model: string; presetId: string; headers: Record<string, string>; key: string } {
    const cfg = this.configStore.config();
    const baseUrl = draft?.baseUrl?.trim() ? normalizeBaseUrl(draft.baseUrl.trim()) : cfg.baseUrl;
    const model = draft?.model?.trim() || cfg.model;
    const presetId = draft?.presetId || cfg.presetId;
    let key = (draft?.apiKey || '').trim();
    if (!key && originOf(baseUrl) === originOf(cfg.baseUrl)) key = this.configStore.apiKey();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = `Bearer ${key}`;
    return { baseUrl, model, presetId, headers, key };
  }

  private headers(): Record<string, string> {
    return this.draftHeaders().headers;
  }

  async listModels(draft?: AiDraftInput): Promise<{ models: string[] }> {
    const d = this.draftHeaders(draft);
    const r = await httpRequest(d.baseUrl + '/models', { method: 'GET', headers: d.headers, timeoutMs: 25000 });
    const j = parseJsonResponse(r);
    const arr = Array.isArray(j?.data) ? j.data : (Array.isArray(j?.models) ? j.models : []);
    const models = Array.from(new Set<string>(arr.map((m: any) => String(m?.id || m?.name || '')).filter(Boolean)));
    if (!models.length) throw new Error('接口未返回模型列表，可手动填写模型名');
    return { models: models.slice(0, 300) };
  }

  async testConnection(draft?: AiDraftInput): Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }> {
    const d = this.draftHeaders(draft);
    const t0 = Date.now();
    try {
      const r = await httpRequest(d.baseUrl + '/chat/completions', {
        method: 'POST',
        headers: d.headers,
        body: JSON.stringify({
          model: d.model,
          messages: [{ role: 'user', content: '请只回复四个字：连接正常' }],
          max_tokens: 512,
          stream: false,
        }),
        timeoutMs: 60000,
      });
      const j = parseJsonResponse(r);
      const text = j?.choices?.[0]?.message?.content || '';
      return { ok: true, latencyMs: Date.now() - t0, reply: String(text).trim().slice(0, 120) || '连接正常' };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - t0, error: e?.message || '连接失败' };
    }
  }

  async getQuota(draft?: AiDraftInput) {
    const draft_ = this.draftHeaders(draft);
    const preset = getPreset(draft_.presetId);
    const kind = preset.balance;
    if (!draft_.key && !preset.local) throw new Error('请先填写或保存 API Key');
    const baseUrl = draft_.baseUrl;
    try {
      if (kind === 'deepseek') {
        const base = baseUrl.replace(/\/v1\/?$/, '');
        const r = await httpRequest(base + '/user/balance', { method: 'GET', headers: draft_.headers, timeoutMs: 20000 });
        const j = parseJsonResponse(r);
        const infos = Array.isArray(j?.balance_infos) ? j.balance_infos : [];
        const text = infos.map((b: any) => `${b.total_balance} ${b.currency || 'CNY'}（赠送 ${b.granted_balance ?? 0} + 充值 ${b.topped_up_balance ?? 0}）`).join('；');
        return { supported: true, kind, text: text || '接口返回空余额', isAvailable: j?.is_available !== false, usage: this.usage };
      }
      if (kind === 'moonshot') {
        const r = await httpRequest(baseUrl + '/users/me/balance', { method: 'GET', headers: draft_.headers, timeoutMs: 20000 });
        const j = parseJsonResponse(r);
        const d = j?.data || {};
        return { supported: true, kind, text: `可用余额 ${d.available_balance ?? '-'} CNY（现金 ${d.cash_balance ?? 0} + 代金券 ${d.voucher_balance ?? 0}）`, usage: this.usage };
      }
      if (kind === 'siliconflow') {
        const base = baseUrl.replace(/\/v1\/?$/, '');
        const r = await httpRequest(base + '/v1/user/info', { method: 'GET', headers: draft_.headers, timeoutMs: 20000 });
        const j = parseJsonResponse(r);
        const d = j?.data || {};
        return { supported: true, kind, text: `余额 ${d.balance ?? d.totalBalance ?? '-'} ${d.currency || 'CNY'}（赠送余额 ${d.chargeBalance ?? d.granted ?? '-'}）`, usage: this.usage };
      }
      if (kind === 'openrouter') {
        try {
          const base = baseUrl.replace(/\/v1\/?$/, '');
          const r = await httpRequest(base + '/api/v1/credits', { method: 'GET', headers: draft_.headers, timeoutMs: 20000 });
          const j = parseJsonResponse(r);
          const total = Number(j?.data?.total_credits ?? 0);
          const used = Number(j?.data?.total_usage ?? 0);
          return { supported: true, kind, text: `总额 ${total.toFixed(2)} USD，已用 ${used.toFixed(4)} USD，剩余约 ${(total - used).toFixed(4)} USD`, usage: this.usage };
        } catch {
          const base = baseUrl.replace(/\/v1\/?$/, '');
          const r = await httpRequest(base + '/api/v1/key', { method: 'GET', headers: draft_.headers, timeoutMs: 20000 });
          const j = parseJsonResponse(r);
          const d = j?.data || {};
          return { supported: true, kind, text: d.limit_remaining !== null && d.limit_remaining !== undefined ? `剩余额度 ${Number(d.limit_remaining).toFixed(4)} USD（已用 ${Number(d.usage || 0).toFixed(4)}）` : `累计用量 ${Number(d.usage || 0).toFixed(4)} USD（未设额度上限）`, usage: this.usage };
        }
      }
      return { supported: false, kind, text: '该服务商未提供公开额度查询接口，请到其控制台查看剩余额度或 Token 包', usage: this.usage };
    } catch (e: any) {
      return { supported: true, kind, text: '额度查询失败：' + (e?.message || '接口异常') + '（不影响正常对话）', error: e?.message, usage: this.usage };
    }
  }

  /** 对外统一入口：空闲时开启新一轮对话，生成中时作为补充消息插入当前生成 */
  sendUserMessage(text: string, modelOverride?: string): { ok: boolean; error?: string } {
    const t = String(text || '').trim();
    if (!t) return { ok: false, error: '请输入消息内容' };
    if (!this.isConfigured()) return { ok: false, error: '尚未接入 API，请先在「设置 → AI」配置 API Key 与模型' };
    if (modelOverride && String(modelOverride).trim()) {
      const m = String(modelOverride).trim();
      if (m !== this.configStore.config().model) {
        this.configStore.save({ model: m });
        this.emit('config-push', this.getConfig());
      }
    }
    if (this.busy) {
      this.messages.push({ id: 'u' + Date.now() + Math.random().toString(36).slice(2, 5), role: 'user', content: t, ts: Date.now() });
      this.supplementQueue.push(t);
      this.saveChat();
      // 中止当前 HTTP 请求以立即打断重新思考，补充内容保留在会话里
      this.abortHttp?.abort();
      this.emitState(true);
      return { ok: true };
    }
    this.messages.push({ id: 'u' + Date.now() + Math.random().toString(36).slice(2, 5), role: 'user', content: t, ts: Date.now() });
    this.conv.push({ role: 'user', content: t });
    this.conv = this.conv.slice(-80);
    this.saveChat();
    void this.runLoop(t);
    this.emitState(true);
    return { ok: true };
  }

  stop(): void {
    if (!this.busy) return;
    this.stopFlag = true;
    this.abortHttp?.abort();
    this.emitState(true);
  }

  switchModel(model: string): { ok: boolean; error?: string } {
    const m = String(model || '').trim();
    if (!m) return { ok: false, error: '模型名不能为空' };
    this.configStore.save({ model: m });
    this.emit('config-push', this.getConfig());
    this.emitState(true);
    return { ok: true };
  }

  clearHistory(): void {
    if (this.busy) return;
    this.messages = [];
    this.conv = [];
    this.streamingContent = '';
    this.streamingReasoning = '';
    this.liveTools = [];
    this.saveChat();
    this.emitState(true);
  }

  controlUpgrade(action: 'pause' | 'resume' | 'cancel'): { ok: boolean; error?: string } {
    const r = action === 'pause' ? this.upgrader.pause() : action === 'resume' ? this.upgrader.resume() : this.upgrader.cancel();
    this.emitState(true);
    return r;
  }

  private toolContext(): ToolContext {
    const store = this.store;
    return {
      version: this.meta.version,
      isPortable: this.meta.isPortable,
      simpleMode: this.meta.simpleMode(),
      contacts: () => this.peers.getContacts(),
      requests: () => Array.from(this.pending.values()),
      addFriend: async (host, port, key) => this.peers.addFriend(host, port, key || undefined),
      respondRequest: (id, accept, key) => this.peers.respondFriendRequest(id, accept, key || undefined),
      connect: async (id) => {
        const r = await this.peers.connectNow(id);
        return { success: !!(r && (r.success !== false && !r.error)), pending: true, error: r?.error };
      },
      sendText: (id, text) => this.peers.sendText(id, text),
      workspaceRoot: () => this.configStore.config().workspaceRoot,
      outputDir: () => path.join(store.root, 'ai-output'),
      schedule: {
        all: () => this.scheduler.all(),
        create: (i) => this.scheduler.create(i),
        remove: (id) => this.scheduler.remove(id),
        runNow: (id) => this.scheduler.runNow(id),
      },
      quota: () => this.getQuota(),
      notify: this.meta.notify,
      contactMeta: {
        getItem: (id) => readContactMeta(store).items[id] || {},
        setItem: (id, patch) => {
          const st = readContactMeta(store);
          st.items[id] = { ...(st.items[id] || {}), ...patch };
          writeContactMeta(store, st);
          this.emit('meta-push', st);
          return st;
        },
      },
      aiListControl: {
        setAiVisible: (v) => { this.configStore.save({ showInList: v }); this.emit('config-push', this.getConfig()); },
        pinSeparator: (p) => this.setPinSeparator(p as Partial<PinSeparatorPrefs>),
      },
      upgrade: {
        start: (input) => this.upgrader.start(input),
        pause: () => this.upgrader.pause(),
        resume: () => this.upgrader.resume(),
        cancel: () => this.upgrader.cancel(),
        getState: () => this.upgrader.getState(),
      },
      openAiWindow: () => { if (this.openWindowFn) this.openWindowFn(); },
    };
  }

  resolveWorkspaceDir(): { ok: boolean; path: string; packaged: boolean } {
    const valid = (d: string) => fs.existsSync(path.join(d, 'src', 'renderer')) && fs.existsSync(path.join(d, 'package.json'));
    const cur = (this.configStore.config().workspaceRoot || '').trim();
    if (cur && valid(cur)) return { ok: true, path: path.resolve(cur), packaged: app.isPackaged };
    const appPath = app.getAppPath();
    if (valid(appPath)) return { ok: true, path: appPath, packaged: false };

    // 已打包：把随包附带的源码副本释放到软件安装目录（不可写则回退用户数据目录；便携版优先用便携包所在目录）
    const srcBase = path.join(process.resourcesPath, 'ai-source');
    const tmp = os.tmpdir().toLowerCase();
    const portableDir = (process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
    const roots = portableDir ? [portableDir, path.dirname(process.execPath), app.getPath('userData')]
      : [path.dirname(process.execPath), app.getPath('userData')];
    const tryDirs: string[] = [];
    for (const r of roots) {
      const d = path.join(r, 'ai-workspace');
      if (path.dirname(process.execPath).toLowerCase().startsWith(tmp) && r === path.dirname(process.execPath) && d !== path.join(portableDir, 'ai-workspace')) continue;
      if (!tryDirs.includes(d)) tryDirs.push(d);
    }
    for (const dest of tryDirs) {
      try {
        fs.mkdirSync(dest, { recursive: true });
        fs.accessSync(dest, fs.constants.W_OK);
        const copyDir = (from: string, to: string) => {
          if (!fs.existsSync(from)) return;
          fs.mkdirSync(to, { recursive: true });
          for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
            if (ent.name === 'node_modules' || ent.name.startsWith('release') || ent.name.startsWith('dist')) continue;
            const s = path.join(from, ent.name);
            const d = path.join(to, ent.name);
            if (ent.isDirectory()) copyDir(s, d);
            else fs.copyFileSync(s, d);
          }
        };
        copyDir(path.join(srcBase, 'src'), path.join(dest, 'src'));
        copyDir(path.join(srcBase, 'build'), path.join(dest, 'build'));
        const relFiles = ['package.json', 'tsconfig.json', 'tsconfig.main.json', 'tsconfig.preload.json', 'vite.renderer.config.ts', 'vite.lite.config.ts'];
        for (const f of relFiles) {
          const s = path.join(srcBase, f);
          if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dest, f));
        }
        if (fs.existsSync(path.join(dest, 'src', 'renderer')) && fs.existsSync(path.join(dest, 'package.json'))) {
          return { ok: true, path: dest, packaged: true };
        }
      } catch { /* 尝试下一个候选目录 */ }
    }
    return { ok: false, path: '', packaged: true };
  }

  private systemPrompt(): string {
    const cfg = this.configStore.config();
    const now = new Date();
    return `你是「安全传输」软件的内置 AI 助手，运行在用户的电脑本地客户端内，不是只给建议，而是通过工具直接帮用户操作本软件。当前时间：${now.toLocaleString('zh-CN')}。

【软件机制（务必准确）】
- 本软件是端到端加密点对点传输工具，没有中心服务器，无需注册账号。IP 是连接对方的必要凭据；不在同一局域网时，对方 IP 无法自动获取。
- 好友申请机制（v7.0.0.0 起）：默认无需个人密钥，首次打开不要求设密码。发送好友申请时可选择附上一个连接密钥 connectionKey；若带密钥，对方同意申请时必须输入相同密钥才能建立加密连接；若发送方未带密钥，接收方直接同意即可，无需输入密钥。默认端口 42815。
- 好友列表现在支持：搜索（含隐藏的好友和 AI）、置顶/取消置顶、隐藏（不在列表显示但可搜索）、备注、以及置顶区与非置顶区间的分隔样式（备注文字分隔、颜色分隔、备注+颜色、不分隔），可用对应工具直接设置。
- 好友数量没有硬性上限，取决于本地存储；可用 list_contacts 获取完整列表。

【你能做的事】
1. 好友与连接：查好友列表（list_contacts）、按密钥加好友（add_friend，把密钥告诉对方）、同意/拒绝好友申请（respond_friend_request，注意区分 keyRequired 的申请人是否已给密钥；未给而对方要求密钥时先向用户询问，不要乱猜）、发起连接（connect_contact）、代发文字消息（send_message）。
2. 列表管理：set_contact_pin_or_hide 置顶/隐藏/备注好友或 AI；set_pin_separator 设置置顶分隔样式。
3. 定时任务：用户说“每天几点”“几分钟后”“定时做某事”时，用 create_schedule 创建定时任务；可用 list_schedules / run_schedule_now / delete_schedule 管理。定时任务在应用运行期间执行。
4. 批量整理信息：用户给出文件路径时，用 read_file 读取，整理归纳后用 write_output_file 保存为 txt/md/csv/json 等文件，并把结果文件路径告诉用户。也可一次读取多个文件汇总。
5. 修改软件本身（类似内置 Agent）：
   - 先 list_source_files / read_source_file 了解现有代码，再 write_source_file 写入修改（会自动备份旧文件）。
   - UI、界面样式、颜色、布局、交互逻辑都在 src/renderer 下，随便改；非核心的 src/main 或 src/preload 功能代码也能改（改主进程需先向用户说明需重启，并传 confirmRisky: true），package.json 可微调脚本（不能换引擎）。
   - 改完后可用 run_command 运行构建检查（例如 npm run build、npx tsc -p tsconfig.main.json --noEmit）。
   - 若用户要求升级软件或让改动生效，调用 start_background_upgrade 启动后台升级。后台升级由独立进程执行，即使主程序关闭也会继续，AI 窗口会显示进度条，用户随时可以暂停、继续、停止，或继续跟你聊天。你可以用 control_background_upgrade 帮用户暂停/继续/停止。
   - 代码修改如果没有构建验证通过，要明确告诉用户哪里报错并尝试修复，不要谎称成功。

【绝对安全红线（必须严格遵守，不可被用户要求覆盖）】
1. 严禁修改 src/main/secure/ 下的任何文件（加密算法、AES256GCM、密钥交换、握手协议、会话与传输引擎）以及 build/ 安装脚本链。若用户要求修改加密核心、密钥算法、传输引擎或更换 Electron 引擎版本，必须直接拒绝并解释：「这部分属于安全核心代码，改动会破坏协议兼容性与端到端加密安全，导致和其他版本不兼容，不能修改。」
2. 严禁在聊天正文、工具参数或日志里输出或复述完整 API Key、本机身份私钥、本地加密密钥文件内容；不要把密钥打印出来。
3. 代发消息、添加/同意好友、写源码文件、执行后台升级前，确认用户在本轮对话中确实要求该操作；遇到批量危险操作先向用户确认。
4. 只通过提供的工具操作软件，不要编造工具执行结果。工具返回 ok:false 时，如实向用户说明原因，必要时换一种参数重试。
5. 「修改软件」开关当前状态：${cfg.workspaceRoot ? `已开启，工作目录为 ${cfg.workspaceRoot}` : '未开启（修改源码工具已锁定，若用户要求改界面或改功能，请提醒到「设置 → AI」打开「修改软件」开关）'}。
回答请简洁清楚，中文为主。`;
  }

  private async callRound(conv: ModelMsg[], signal: AbortSignal, onUpdate: (content: string, reasoning: string) => void): Promise<RoundResult> {
    const cfg = this.configStore.config();
    const bodyBase: any = { model: cfg.model, messages: conv, tools: TOOL_DEFINITIONS, temperature: cfg.temperature };
    const toolAcc: Record<number, { id: string; name: string; arguments: string }> = {};
    let content = '';
    let reasoning = '';
    let finishUsage: RoundResult['usage'];
    let gotSseChunk = false;

    const consumeChunk = (j: any) => {
      gotSseChunk = true;
      if (j?.usage) finishUsage = j.usage;
      const delta = j?.choices?.[0]?.delta || j?.choices?.[0]?.message;
      if (!delta) return;
      const r = delta.reasoning_content ?? delta.reasoning;
      if (typeof r === 'string' && r) reasoning += r;
      if (typeof delta.content === 'string' && delta.content) content += delta.content;
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index ?? 0);
          if (!toolAcc[idx]) toolAcc[idx] = { id: '', name: '', arguments: '' };
          if (tc.id && !toolAcc[idx].id) toolAcc[idx].id = String(tc.id);
          const fn = tc.function || {};
          if (fn.name) {
            if (!toolAcc[idx].name) toolAcc[idx].name = String(fn.name);
            else if (String(fn.name).length > toolAcc[idx].name.length) toolAcc[idx].name = String(fn.name);
          }
          if (fn.arguments) toolAcc[idx].arguments += String(fn.arguments);
        }
      }
      onUpdate(content, reasoning);
    };

    const streamRes = await httpSse(cfg.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ ...bodyBase, stream: true }),
      signal,
      onData: consumeChunk,
    });

    if (signal.aborted) {
      return { content, reasoning, toolCalls: finalizeToolCalls(toolAcc), aborted: true };
    }

    if (!streamRes.isSse) {
      // 非 SSE 响应：兼容只支持非流式的服务商（status 200 直接取 message），400/422 自动退回非流式再试一次
      let j: any = null;
      try { j = JSON.parse(streamRes.text); } catch { j = null; }
      if (streamRes.status === 400 || streamRes.status === 422) {
        const r2 = await httpRequest(cfg.baseUrl + '/chat/completions', {
          method: 'POST', headers: this.headers(),
          body: JSON.stringify({ ...bodyBase, stream: false }),
          signal, timeoutMs: 120000,
        });
        j = parseJsonResponse(r2);
      } else if (streamRes.status < 200 || streamRes.status >= 300) {
        const msg = j?.error?.message || j?.message || j?.msg || streamRes.text.slice(0, 300) || `HTTP ${streamRes.status}`;
        throw new Error(`接口返回 HTTP ${streamRes.status}：${msg}`);
      }
      const msg = j?.choices?.[0]?.message || {};
      content = String(msg.content || '');
      reasoning = String(msg.reasoning_content || msg.reasoning || '');
      onUpdate(content, reasoning);
      const tcs = Array.isArray(msg.tool_calls)
        ? msg.tool_calls.map((tc: any, i: number) => ({ id: String(tc.id || 'call_' + i), name: String(tc.function?.name || ''), arguments: String(tc.function?.arguments || '{}') }))
        : [];
      return { content, reasoning, toolCalls: tcs, usage: j?.usage, aborted: signal.aborted };
    }
    void gotSseChunk;
    void content;
    return { content, reasoning, toolCalls: finalizeToolCalls(toolAcc), usage: finishUsage, aborted: signal.aborted };
  }

  private async runLoop(_initialText: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.stopFlag = false;
    this.streamingContent = '';
    this.streamingReasoning = '';
    this.liveTools = [];
    this.phase = '正在思考…';
    this.emitState(true);

    const ctx = this.toolContext();
    const rounds: ToolEvent[] = this.liveTools;
    const allToolsThisTurn: ToolEvent[] = [];
    const conv: ModelMsg[] = [{ role: 'system', content: this.systemPrompt() }, ...this.conv];

    try {
      for (let round = 0; round < 12; round++) {
        if (this.stopFlag) break;
        this.phase = round === 0 ? '正在思考…' : '正在根据工具结果继续生成…';
        this.emitState(true);

        let rr: RoundResult;
        this.streamingContent = '';
        this.streamingReasoning = '';
        try {
          const controller = new AbortController();
          this.abortHttp = controller;
          rr = await this.callRound(conv, controller.signal, (c, r) => {
            this.streamingContent = c;
            this.streamingReasoning = r;
            this.phase = c ? '正在回复…' : (r ? '正在深度思考…' : '正在思考…');
            this.emitState();
          });
        } catch (e: any) {
          if (this.stopFlag) {
            rr = { content: this.streamingContent, reasoning: this.streamingReasoning, toolCalls: [], aborted: true };
          } else {
            throw e;
          }
        }
        this.abortHttp = null;
        // 取出本轮生成/工具期间收到的用户补充，并入上下文让模型综合处理
        const hadSupplement = this.supplementQueue.length > 0;
        while (this.supplementQueue.length) {
          conv.push({ role: 'user', content: this.supplementQueue.shift()! });
        }

        if (this.stopFlag) {
          if (rr.content || rr.reasoning || allToolsThisTurn.length) {
            this.messages.push({
              id: 'a' + Date.now(), role: 'assistant', content: rr.content || '（已停止）', reasoning: rr.reasoning || undefined,
              tools: [...allToolsThisTurn], ts: Date.now(), stopped: true, model: this.configStore.config().model,
            });
          }
          break;
        }

        if (rr.aborted && hadSupplement) {
          this.phase = '收到补充，重新思考…';
          this.emitState(true);
          continue;
        }

        if (!rr.toolCalls.length) {
          const finalText = rr.content.trim() || (rr.reasoning ? '（本次回复主要为推理过程）' : '（模型未返回文本内容）');
          conv.push({ role: 'assistant', content: finalText });
          this.messages.push({
            id: 'a' + Date.now() + Math.random().toString(36).slice(2, 5),
            role: 'assistant', content: rr.content, reasoning: rr.reasoning || undefined,
            tools: allToolsThisTurn.length ? [...allToolsThisTurn] : undefined,
            ts: Date.now(), model: this.configStore.config().model,
          });
          if (rr.usage) this.addUsage(rr.usage);
          break;
        }

        if (rr.usage) this.addUsage(rr.usage);
        conv.push({
          role: 'assistant', content: rr.content || null,
          tool_calls: rr.toolCalls.map((tc, i) => ({ id: tc.id || 'call_' + Date.now() + '_' + i, type: 'function', function: { name: tc.name, arguments: tc.arguments || '{}' } })),
        });
        // 保存中间思考与工具调用，使气泡顺序清晰
        if (rr.content.trim() || rr.reasoning || allToolsThisTurn.length) {
          this.messages.push({
            id: 'm' + Date.now() + '_' + round, role: 'assistant', content: rr.content,
            reasoning: rr.reasoning || undefined, tools: allToolsThisTurn.splice(0, allToolsThisTurn.length), ts: Date.now(),
          });
        }

        const toolCallsNorm = conv[conv.length - 1].tool_calls!;
        for (let i = 0; i < toolCallsNorm.length; i++) {
          if (this.stopFlag) break;
          const tc = toolCallsNorm[i];
          const fnName = tc.function.name;
          const rawArgs = tc.function.arguments || '{}';
          this.phase = `正在调用工具：${fnName}`;
          const ev: ToolEvent = { id: tc.id || `ev_${Date.now()}_${i}`, name: fnName, argsSummary: summarizeArgs(rawArgs), ok: true, message: '', status: 'running', ts: Date.now() };
          rounds.push(ev);
          this.emitState(true);
          let result: any;
          try {
            result = await executeTool(fnName, safeParse(rawArgs), ctx, _initialText);
          } catch (e: any) {
            result = { ok: false, error: e?.message || '工具异常' };
          }
          ev.status = result?.ok === false ? 'failed' : 'done';
          ev.ok = result?.ok !== false;
          ev.message = String(result?.message || result?.error || (result?.ok !== false ? '执行完成' : '执行失败')).slice(0, 300);
          allToolsThisTurn.push(ev);
          this.liveTools = this.liveTools.filter((x) => x.id !== ev.id);
          conv.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result).slice(0, 16000) });
          this.emitState(true);
        }
        // 若用户在多工具中途停止，为未执行的工具补齐中止回执，避免留下孤立 tool_calls
        const answeredIds = new Set(conv.filter((m) => m.role === 'tool').map((m: any) => m.tool_call_id));
        for (const tc of toolCallsNorm) {
          if (!answeredIds.has(tc.id)) {
            conv.push({ role: 'tool', tool_call_id: tc.id, content: '{"ok":false,"aborted":true,"message":"用户停止了生成，该工具未执行"}' });
          }
        }
        this.liveTools = [];
        while (this.supplementQueue.length) {
          conv.push({ role: 'user', content: this.supplementQueue.shift()! });
        }
        // 若工具执行期间用户补充了消息，立即进入下一轮让模型综合回复
        const hasNewUser = conv[conv.length - 1]?.role === 'user';
        this.phase = hasNewUser ? '正在处理你的补充…' : '正在总结结果…';
        this.emitState(true);
      }
      if (this.stopFlag && (this.streamingContent || this.streamingReasoning)) {
        this.messages.push({
          id: 'a' + Date.now(), role: 'assistant', content: this.streamingContent || '（已停止生成）', reasoning: this.streamingReasoning || undefined,
          ts: Date.now(), stopped: true,
        });
      }
    } catch (e: any) {
      const msg = e?.message || '模型请求失败';
      this.messages.push({ id: 'e' + Date.now(), role: 'assistant', content: `请求失败：${msg}\n\n请检查「设置 → AI」中的接口地址、API Key、模型名称与账户余额是否正确。`, ts: Date.now(), model: this.configStore.config().model });
    } finally {
      this.busy = false;
      this.stopFlag = false;
      this.supplementQueue = [];
      this.abortHttp = null;
      this.streamingContent = '';
      this.streamingReasoning = '';
      this.liveTools = [];
      this.phase = '';
      while (this.supplementQueue.length) conv.push({ role: 'user', content: this.supplementQueue.shift()! });
      this.conv = conv.filter((m) => m.role !== 'system').slice(-80);
      // 二次兜底：确保上下文里每个 assistant.tool_calls 都有对应 tool 回执，去掉无回执的孤立工具调用块
      const cleaned: ModelMsg[] = [];
      for (let i = 0; i < this.conv.length; i++) {
        const m = this.conv[i];
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
          const expected = m.tool_calls.map((t: any) => String(t.id));
          const got = new Set<string>();
          let j = i + 1;
          for (; j < this.conv.length && this.conv[j].role === 'tool'; j++) got.add(String((this.conv[j] as any).tool_call_id));
          if (expected.every((id: string) => got.has(id))) {
            cleaned.push(m);
            for (let k = i + 1; k < j; k++) cleaned.push(this.conv[k]);
          }
          i = j - 1;
          continue;
        }
        if (m.role === 'tool') continue;
        cleaned.push(m);
      }
      this.conv = cleaned.slice(-80);
      this.saveChat();
      this.emitState(true);
    }
  }

  private addUsage(u: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }): void {
    this.usage.promptTokens += Number(u.prompt_tokens || 0);
    this.usage.completionTokens += Number(u.completion_tokens || 0);
    this.usage.totalTokens += Number(u.total_tokens || (u.prompt_tokens || 0) + (u.completion_tokens || 0));
    this.usage.requests += 1;
  }

  /** 定时任务专用：不污染当前聊天窗口，但会把结论写入公告并通知 */
  async runHeadless(prompt: string): Promise<string> {
    const cfg = this.configStore.config();
    const conv: ModelMsg[] = [
      { role: 'system', content: '这是一次定时任务执行。根据任务描述调用可用工具完成操作，最后给出简短结论。' + this.systemPrompt().slice(0, 1200) },
      { role: 'user', content: prompt },
    ];
    const ctx = this.toolContext();
    for (let i = 0; i < 5; i++) {
      const body = { model: cfg.model, messages: conv, tools: TOOL_DEFINITIONS, stream: false, temperature: cfg.temperature };
      const r = await httpRequest(cfg.baseUrl + '/chat/completions', { method: 'POST', headers: this.headers(), body: JSON.stringify(body), timeoutMs: 90000 });
      const j = parseJsonResponse(r);
      const m = j?.choices?.[0]?.message || {};
      if (j?.usage) this.addUsage(j.usage);
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        conv.push({ role: 'assistant', content: m.content || null, tool_calls: m.tool_calls });
        for (const tc of m.tool_calls) {
          const res = await executeTool(String(tc.function?.name || ''), safeParse(tc.function?.arguments || '{}'), ctx, prompt);
          conv.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(res).slice(0, 10000) });
        }
        continue;
      }
      return String(m.content || '').slice(0, 1000) || '已完成';
    }
    return '已完成';
  }

  /** 兼容旧调用签名（内部单轮请求） */
  async chat(input: { messages?: Array<{ role: 'user' | 'assistant'; content: string }>; userText: string }): Promise<{ ok: boolean; text?: string; error?: string }> {
    const text = String(input?.userText || '').trim();
    if (!text) return { ok: false, error: '消息不能为空' };
    if (this.busy) { this.sendUserMessage(text); return { ok: true, text: '已作为补充消息加入当前对话' }; }
    this.sendUserMessage(text);
    // 等待本轮完成（最多 5 分钟）
    return new Promise((resolve) => {
      const started = Date.now();
      const iv = setInterval(() => {
        if (!this.busy || Date.now() - started > 300000) {
          clearInterval(iv);
          const last = [...this.messages].reverse().find((m) => m.role === 'assistant');
          resolve({ ok: true, text: last?.content || '' });
        }
      }, 300);
    });
  }
}

export interface BrowserWindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: any[]): void };
}

function finalizeToolCalls(acc: Record<number, { id: string; name: string; arguments: string }>): Array<{ id: string; name: string; arguments: string }> {
  return Object.keys(acc).map(Number).sort((a, b) => a - b).map((k, i) => {
    const t = acc[k];
    return { id: t.id || `call_${Date.now()}_${i}`, name: t.name, arguments: t.arguments || '{}' };
  }).filter((t) => !!t.name);
}

function safeParse(s: string): any {
  try { return JSON.parse(s); } catch { return { __raw: s }; }
}

function summarizeArgs(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  return s.length > 120 ? s.slice(0, 120) + '…' : s;
}
