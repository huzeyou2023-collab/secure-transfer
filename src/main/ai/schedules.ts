import { randomUUID } from 'crypto';

export interface AiSchedule {
  id: string;
  name: string;
  kind: 'once' | 'daily' | 'interval';
  at?: string;
  daily?: string;
  intervalMinutes?: number;
  prompt: string;
  enabled: boolean;
  createdAt: number;
  nextRun: number;
  lastRun?: number;
  lastResult?: string;
}

function nextDaily(hhmm: string, from = Date.now()): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error('每日时间格式应为 HH:mm');
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) throw new Error('时间超出范围');
  const d = new Date(from);
  d.setHours(h, mi, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function computeNext(s: Pick<AiSchedule, 'kind' | 'at' | 'daily' | 'intervalMinutes'>, from = Date.now()): number {
  if (s.kind === 'interval') {
    const mins = Math.max(5, Math.round(Number(s.intervalMinutes) || 30));
    return from + mins * 60_000;
  }
  if (s.kind === 'daily') return nextDaily(String(s.daily || '08:00'), from);
  const t = new Date(String(s.at || '')).getTime();
  if (!Number.isFinite(t)) throw new Error('执行时间格式不正确');
  return t;
}

export class AiScheduler {
  private list: AiSchedule[];
  private timer: NodeJS.Timeout | null = null;
  private running = new Set<string>();
  private runner: ((prompt: string) => Promise<string>) | null = null;
  private notifier: ((title: string, body: string) => void) | null = null;

  constructor(private store: { readJson: <T>(n: string, f: T) => T; writeJson: (n: string, v: unknown) => void }) {
    const saved = this.store.readJson<AiSchedule[]>('ai-schedules.json', []);
    this.list = Array.isArray(saved) ? saved.filter((s) => s && s.id && s.prompt) : [];
  }

  start(runner: (prompt: string) => Promise<string>, notifier: (title: string, body: string) => void): void {
    this.runner = runner;
    this.notifier = notifier;
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 20_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  all(): AiSchedule[] {
    return this.list.map((s) => ({ ...s })).sort((a, b) => a.nextRun - b.nextRun);
  }

  private save(): void {
    this.store.writeJson('ai-schedules.json', this.list);
  }

  create(input: { name?: string; kind: string; at?: string; daily?: string; intervalMinutes?: number; prompt: string }): AiSchedule {
    const kind = input.kind === 'once' || input.kind === 'daily' || input.kind === 'interval' ? input.kind : '';
    if (!kind) throw new Error('kind 只能是 once / daily / interval');
    const prompt = String(input.prompt || '').trim();
    if (!prompt) throw new Error('任务内容不能为空');
    const now = Date.now();
    const item: AiSchedule = {
      id: 'sch_' + randomUUID().slice(0, 8),
      name: String(input.name || prompt.slice(0, 18)).trim().slice(0, 60) || '定时任务',
      kind,
      at: kind === 'once' ? String(input.at || '').trim() : undefined,
      daily: kind === 'daily' ? String(input.daily || '08:00').trim() : undefined,
      intervalMinutes: kind === 'interval' ? Math.max(5, Math.round(Number(input.intervalMinutes) || 30)) : undefined,
      prompt: prompt.slice(0, 4000),
      enabled: true,
      createdAt: now,
      nextRun: computeNext({ kind, at: input.at, daily: input.daily, intervalMinutes: input.intervalMinutes }, now),
    };
    if (kind === 'once' && item.nextRun <= now) throw new Error('一次性任务时间必须晚于当前时间');
    if (this.list.length >= 50) throw new Error('定时任务数量已达上限（50）');
    this.list.push(item);
    this.save();
    return { ...item };
  }

  remove(id: string): boolean {
    const i = this.list.findIndex((s) => s.id === id);
    if (i < 0) return false;
    this.list.splice(i, 1);
    this.save();
    return true;
  }

  async runNow(id: string): Promise<{ ok: boolean; result?: string; error?: string }> {
    const s = this.list.find((x) => x.id === id);
    if (!s) return { ok: false, error: '未找到该定时任务' };
    return this.execute(s);
  }

  private async execute(s: AiSchedule): Promise<{ ok: boolean; result?: string; error?: string }> {
    if (!this.runner) return { ok: false, error: 'AI 服务尚未就绪' };
    if (this.running.has(s.id)) return { ok: false, error: '任务正在执行中' };
    this.running.add(s.id);
    try {
      const result = await this.runner(`【定时任务：${s.name}】\n${s.prompt}`);
      s.lastRun = Date.now();
      s.lastResult = result.slice(0, 2000);
      this.notifier?.('定时任务完成', `${s.name}：${result.replace(/\s+/g, ' ').slice(0, 80)}`);
      this.save();
      return { ok: true, result };
    } catch (e: any) {
      s.lastRun = Date.now();
      s.lastResult = '执行失败：' + (e?.message || '未知错误');
      this.notifier?.('定时任务失败', `${s.name}：${e?.message || '未知错误'}`);
      this.save();
      return { ok: false, error: e?.message || '执行失败' };
    } finally {
      this.running.delete(s.id);
    }
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    for (const s of this.list) {
      if (!s.enabled || s.nextRun > now || this.running.has(s.id)) continue;
      if (s.kind === 'once') {
        s.enabled = false;
        s.nextRun = Number.MAX_SAFE_INTEGER;
      } else {
        s.nextRun = computeNext(s, now);
      }
      if (s.kind === 'daily' || s.kind === 'interval') {
        const next = this.list.find((x) => x.id === s.id);
        if (next) next.nextRun = s.nextRun;
      }
      this.save();
      await this.execute(s);
    }
  }
}