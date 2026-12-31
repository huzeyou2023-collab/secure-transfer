import { safeStorage } from 'electron';
import * as path from 'path';
import { AI_PRESETS, getPreset, type AiPreset } from './presets';
import type { Store } from '../secure/store';

export interface AiConfig {
  presetId: string;
  baseUrl: string;
  model: string;
  models: string[];
  workspaceRoot: string;
  temperature: number;
  /** 是否在好友列表中显示 AI（未接入 API 时始终不显示） */
  showInList: boolean;
}

interface StoredAiConfig extends AiConfig {
  apiKeyEnc?: string;
  apiKeyOrigin?: string;
}

export interface PublicAiConfig extends AiConfig {
  hasKey: boolean;
  keyOrigin: string;
  keyMasked: string;
  presets: Array<Pick<AiPreset, 'id' | 'name' | 'note' | 'baseUrl' | 'models' | 'balance' | 'local'>>;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** 规范化并校验接口地址：只允许 HTTPS，或本机回环 HTTP；禁止内嵌账号与路径穿越 */
export function normalizeBaseUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) throw new Error('请填写 API 接口地址');
  let u: URL;
  try { u = new URL(s); } catch { throw new Error('API 接口地址格式不正确'); }
  if (u.username || u.password) throw new Error('接口地址中不能包含账号密码');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) {
    throw new Error('接口地址必须使用 HTTPS；仅本机回环地址（127.0.0.1 / localhost）允许 HTTP');
  }
  if (u.search || u.hash) throw new Error('接口地址不能带查询参数或锚点');
  const path = u.pathname.replace(/\/+$/, '');
  return u.origin + path;
}

export function originOf(baseUrl: string): string {
  try { return new URL(baseUrl).origin; } catch { return ''; }
}

export function normModelId(m: unknown): string {
  if (m && typeof m === 'object') {
    const o = m as Record<string, unknown>;
    const v = o.id ?? o.model ?? o.name ?? o.value;
    return typeof v === 'string' ? v.trim() : '';
  }
  return typeof m === 'string' ? m.trim() : '';
}

function normModelList(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  const out: string[] = [];
  for (const raw of arr) {
    for (const part of normModelId(raw).split(/[,，]+/)) {
      const t = part.trim();
      if (t && !t.includes('[object Object]') && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

function defaultConfig(): AiConfig {
  const p = getPreset('deepseek');
  return {
    presetId: p.id,
    baseUrl: p.baseUrl,
    model: p.models[0] || '',
    models: [...p.models],
    workspaceRoot: '',
    temperature: 0.3,
    showInList: true,
  };
}

function encryptKey(key: string): string {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'ss:' + safeStorage.encryptString(key).toString('base64');
    }
  } catch { /* 回退到本机编码存储 */ }
  return 'b64:' + Buffer.from(key, 'utf8').toString('base64');
}

function decryptKey(enc?: string): string {
  if (!enc) return '';
  try {
    if (enc.startsWith('ss:')) return safeStorage.decryptString(Buffer.from(enc.slice(3), 'base64'));
    if (enc.startsWith('b64:')) return Buffer.from(enc.slice(4), 'base64').toString('utf8');
  } catch { /* 解密失败视为未配置 */ }
  return '';
}

export class AiConfigStore {
  private raw: StoredAiConfig;

  constructor(private store: Store) {
    const saved = store.readJson<Partial<StoredAiConfig> | null>('ai-config.json', null);
    const d = defaultConfig();
    this.raw = {
      ...d,
      ...(saved || {}),
      models: (() => { const clean = normModelList(saved?.models); return clean.length ? clean : d.models; })(),
    };
    // 旧配置的地址若已不合规，退回默认值，避免启动后被异常地址卡死
    try { this.raw.baseUrl = normalizeBaseUrl(this.raw.baseUrl); } catch { this.raw.baseUrl = d.baseUrl; }
    this.raw.model = normModelId(this.raw.model) || this.raw.models[0];
    if (!this.raw.models.includes(this.raw.model)) this.raw.models = [this.raw.model, ...this.raw.models];
    this.raw.temperature = Math.min(1.5, Math.max(0, Number(this.raw.temperature) || 0.3));
    this.raw.showInList = saved?.showInList !== false;
    // DeepSeek 旧模型 deepseek-chat / deepseek-reasoner 已弃用，迁移到当前 deepseek-flash / deepseek-v4-pro
    if (this.raw.presetId === 'deepseek') {
      const mapModel = (m: string) => (m === 'deepseek-chat' || m === 'deepseek-reasoner') ? 'deepseek-flash' : m;
      const nextModel = mapModel(this.raw.model || 'deepseek-flash');
      const nextModels = Array.from(new Set([nextModel, ...this.raw.models.map(mapModel), ...d.models]));
      if (nextModel !== this.raw.model || nextModels.join(',') !== this.raw.models.join(',')) {
        this.raw.model = nextModel;
        this.raw.models = nextModels;
        this.store.writeJson('ai-config.json', this.raw);
      }
    }
  }

  publicConfig(): PublicAiConfig {
    const key = this.apiKey();
    const masked = key ? (key.length <= 8 ? '••••' : `${key.slice(0, 3)}••••${key.slice(-4)}`) : '';
    return {
      presetId: this.raw.presetId,
      baseUrl: this.raw.baseUrl,
      model: this.raw.model,
      models: this.raw.models,
      workspaceRoot: this.raw.workspaceRoot,
      temperature: this.raw.temperature,
      showInList: this.raw.showInList,
      hasKey: !!key,
      keyOrigin: this.raw.apiKeyOrigin || '',
      keyMasked: masked,
      presets: AI_PRESETS.map(({ id, name, note, baseUrl, models, balance, local }) => ({
        id, name, note, baseUrl, models: [...models], balance, local: !!local,
      })),
    };
  }

  config(): AiConfig {
    const { presetId, baseUrl, model, models, workspaceRoot, temperature, showInList } = this.raw;
    return { presetId, baseUrl, model, models, workspaceRoot, temperature, showInList };
  }

  apiKey(): string {
    const key = decryptKey(this.raw.apiKeyEnc);
    if (!key) return '';
    // 密钥始终绑定保存时的接口源；源不一致时直接视为无效，杜绝改地址外带密钥
    if (originOf(this.raw.baseUrl) !== this.raw.apiKeyOrigin) return '';
    return key;
  }

  save(patch: Partial<AiConfig> & { apiKey?: string }): { config: PublicAiConfig; keyCleared: boolean; note?: string } {
    const next: StoredAiConfig = { ...this.raw };
    if (patch.presetId !== undefined) {
      const p = getPreset(String(patch.presetId));
      next.presetId = p.id;
      // 切换预设时若未显式给出地址与模型，自动套用该预设
      if (patch.baseUrl === undefined) next.baseUrl = p.baseUrl || next.baseUrl;
      if (patch.models === undefined) next.models = [...p.models];
      if (patch.model === undefined) next.model = p.models[0] || '';
      if (p.id !== 'custom' && patch.apiKey === undefined) {
        // 不同服务商的密钥不通用，切换时清空旧密钥
        if (originOf(p.baseUrl) !== next.apiKeyOrigin) {
          next.apiKeyEnc = undefined;
          next.apiKeyOrigin = undefined;
        }
      }
    }
    if (patch.baseUrl !== undefined) next.baseUrl = normalizeBaseUrl(String(patch.baseUrl));
    if (patch.model !== undefined) {
      const pm = normModelId(patch.model);
      if (pm && !pm.includes('[object Object]')) next.model = pm;
    }
    if (patch.models !== undefined && Array.isArray(patch.models)) {
      const clean = normModelList(patch.models as unknown[]);
      if (clean.length) next.models = clean.slice(0, 200);
      if (!next.models.includes(next.model)) next.model = next.models[0];
    }
    if (patch.workspaceRoot !== undefined) {
      const w = String(patch.workspaceRoot).trim();
      if (w && !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(w)) throw new Error('工作目录必须是绝对路径');
      next.workspaceRoot = w;
    }
    if (patch.temperature !== undefined) {
      const t = Number(patch.temperature);
      next.temperature = Number.isFinite(t) ? Math.min(1.5, Math.max(0, t)) : 0.3;
    }
    if (patch.showInList !== undefined) next.showInList = !!patch.showInList;
    if (!next.model) throw new Error('请填写模型名称');
    if (!next.models.includes(next.model)) next.models = [next.model, ...next.models];
    if (next.presetId !== 'custom' && !next.baseUrl) {
      next.baseUrl = getPreset(next.presetId).baseUrl;
    }

    let keyCleared = false;
    let note = '';
    const origin = originOf(next.baseUrl);
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      const k = patch.apiKey.trim();
      if (k.length < 6 || k.length > 512) throw new Error('API Key 长度异常');
      next.apiKeyEnc = encryptKey(k);
      next.apiKeyOrigin = origin;
    } else if (next.apiKeyEnc && next.apiKeyOrigin !== origin) {
      next.apiKeyEnc = undefined;
      next.apiKeyOrigin = undefined;
      keyCleared = true;
      note = '接口域名已变更，原 API Key 已清除，请重新输入';
    }
    this.raw = next;
    this.store.writeJson('ai-config.json', this.raw);
    return { config: this.publicConfig(), keyCleared, note };
  }

  clearKey(): PublicAiConfig {
    this.raw.apiKeyEnc = undefined;
    this.raw.apiKeyOrigin = undefined;
    this.store.writeJson('ai-config.json', this.raw);
    return this.publicConfig();
  }

  /** 删除 AI 好友：清除本地 API 配置（含加密存储的密钥）并关闭好友列表显示 */
  resetAll(): PublicAiConfig {
    this.raw = defaultConfig();
    this.raw.showInList = false;
    this.store.writeJson('ai-config.json', this.raw);
    return this.publicConfig();
  }
}

/** 判断路径是否位于目录内（含盘符大小写归一化） */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}