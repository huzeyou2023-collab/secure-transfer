import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface UpgradeStep { name: string; command: string }
export type UpgradeStatus = 'queued' | 'running' | 'pausing' | 'paused' | 'done' | 'error' | 'cancelled';

export interface UpgradeState {
  jobId: string;
  status: UpgradeStatus;
  stepIndex: number;
  percent: number;
  message: string;
  startedAt: number;
  updatedAt: number;
  steps: { name: string; command: string; status: 'pending' | 'running' | 'done' | 'error' | 'skipped' }[];
  log: string[];
  workspace: string;
  resultPath?: string;
}

export interface UpgradeJobInput {
  workspace: string;
  steps: UpgradeStep[];
  relaunchExe?: string;
  relaunchArgs?: string[];
  installCommand?: string;
}

/** 生成独立运行的后台升级脚本：不依赖 Electron 主进程存活，支持暂停/继续/停止与状态落盘 */
function runnerSource(): string {
  return `
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const dir = __dirname;
const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
const stateFile = path.join(dir, 'state.json');
const controlFile = path.join(dir, 'control.json');

function writeControlAction() {
  try {
    const c = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
    return c && c.action ? String(c.action) : '';
  } catch { return ''; }
}

let state = {
  jobId: job.jobId, status: 'running', stepIndex: 0, percent: 0,
  message: '准备升级', startedAt: Date.now(), updatedAt: Date.now(),
  steps: job.steps.map(s => ({ name: s.name, command: s.command, status: 'pending' })),
  log: [], workspace: job.workspace,
};

function save() {
  state.updatedAt = Date.now();
  const tmp = stateFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  try { fs.renameSync(tmp, stateFile); } catch { fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8'); }
}
function log(line) {
  const s = String(line || '').replace(/[\\r\\u0000]/g, '').trimEnd();
  if (!s) return;
  state.log.push(s.slice(0, 600));
  if (state.log.length > 200) state.log = state.log.slice(-200);
  save();
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitIfPaused() {
  while (true) {
    const act = writeControlAction();
    if (act === 'stop') {
      state.status = 'cancelled'; state.message = '升级已停止'; save(); process.exit(0);
    }
    if (act !== 'pause' && state.status !== 'pausing' && state.status !== 'paused') return true;
    state.status = 'paused';
    state.message = '升级已暂停（后台保留，点击继续即可恢复）';
    save();
    log('[控制] 已进入暂停状态');
    while (true) {
      const a2 = writeControlAction();
      if (a2 === 'stop') {
        state.status = 'cancelled'; state.message = '升级已停止'; save(); process.exit(0);
      }
      if (a2 === 'resume') {
        try { fs.unlinkSync(controlFile); } catch {}
        state.status = 'running'; state.message = '继续执行升级'; save();
        log('[控制] 继续升级');
        return true;
      }
      await sleep(500);
    }
  }
}

function killTree(child) {
  if (!child || !child.pid) return;
  try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); }
  catch { try { child.kill('SIGKILL'); } catch {} }
}

function runCommand(cmd) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmd], { cwd: job.workspace, windowsHide: true })
      : spawn('/bin/sh', ['-c', cmd], { cwd: job.workspace });
    let stopping = false;
    const iv = setInterval(() => {
      const act = writeControlAction();
      if (act === 'stop' && !stopping) { stopping = true; killTree(child); }
    }, 500);
    let lastOut = Date.now();
    const onData = (b) => {
      lastOut = Date.now();
      String(b.toString('utf8')).split(/\\r?\\n/).forEach(l => { if (l.trim()) log(l); });
      if (state.steps[state.stepIndex] && state.steps[state.stepIndex].status === 'running') {
        // 按当前步骤推进细腻进度：单步上限占总体 92%
        const base = Math.floor((state.stepIndex / job.steps.length) * 92);
        const span = Math.floor(92 / job.steps.length);
        const pct = Math.min(92, base + Math.min(span, Math.floor((Date.now() - (state._stepAt || Date.now())) / 4000) * 2));
        state.percent = Math.max(state.percent, pct);
        save();
      }
    };
    child.stdout && child.stdout.on('data', onData);
    child.stderr && child.stderr.on('data', onData);
    child.on('close', (code) => { clearInterval(iv); resolve(stopping ? -999 : (code == null ? -1 : code)); });
    child.on('error', (e) => { clearInterval(iv); log('启动命令失败：' + e.message); resolve(-1); });
  });
}

(async () => {
  try {
    try { fs.unlinkSync(controlFile); } catch {}
    save();
    state.pid = process.pid;
    log('[开始] 后台升级任务启动，PID=' + process.pid + '，主程序关闭后仍会继续');
    const total = job.steps.length;
    const startAt = Number(job.startStep || 0);
    for (let i = startAt; i < total; i++) {
      await waitIfPaused();
      const okResume = await (async () => { if (state.status !== 'running') state.status = 'running'; return true; })();
      if (!okResume) return;
      state.stepIndex = i;
      state._stepAt = Date.now();
      state.steps[i].status = 'running';
      state.percent = Math.floor((i / total) * 92);
      state.message = state.steps[i].name;
      log('[' + (i + 1) + '/' + total + '] 执行：' + state.steps[i].command);
      save();
      const code = await runCommand(state.steps[i].command);
      if (code !== 0) {
        state.steps[i].status = 'error';
        state.status = code === -999 ? 'cancelled' : 'error';
        state.percent = Math.floor((i / total) * 92);
        state.message = state.steps[i].name + (code === -999 ? ' 已终止' : ' 失败（退出码 ' + code + '）');
        save();
        process.exit(code === -999 ? 0 : 1);
      }
      state.steps[i].status = 'done';
      state.percent = Math.floor(((i + 1) / total) * 92);
      save();
    }
    await waitIfPaused();
    if (job.installCommand) {
      state.message = '正在执行安装/替换';
      save();
      const code = await runCommand(job.installCommand);
      if (code !== 0) {
        state.status = 'error';
        state.message = '安装步骤失败（退出码 ' + code + '）';
        save();
        process.exit(1);
      }
    }
    state.percent = 100;
    state.status = 'done';
    state.message = '升级完成';
    log('[完成] 全部步骤执行完毕');
    save();
    if (job.relaunchExe && fs.existsSync(job.relaunchExe)) {
      try {
        const c = spawn(job.relaunchExe, job.relaunchArgs || [], { cwd: path.dirname(job.relaunchExe), detached: true, stdio: 'ignore' });
        c.unref();
        log('[重启] 已重新启动应用');
      } catch (e) { log('重新启动失败：' + e.message); }
    }
  } catch (e) {
    state.status = 'error';
    state.message = '升级脚本异常：' + (e && e.message ? e.message : String(e));
    save();
    process.exit(1);
  }
})();
`;
}

export class AiUpgrader {
  private dir: string;
  private timer: NodeJS.Timeout | null = null;
  private lastJson = '';
  public state: UpgradeState | null = null;

  constructor(userDataDir: string, private onChange: (s: UpgradeState | null, note?: string) => void) {
    this.dir = path.join(userDataDir, 'ai-upgrade');
    fs.mkdirSync(this.dir, { recursive: true });
    this.restore();
  }

  private statePath() { return path.join(this.dir, 'state.json'); }
  private controlPath() { return path.join(this.dir, 'control.json'); }

  restore(): void {
    try {
      const s = JSON.parse(fs.readFileSync(this.statePath(), 'utf8')) as UpgradeState;
      if (s && s.jobId) {
        this.state = s;
        // 如果上次状态是运行中但状态文件 60 秒未更新，说明后台进程已被系统结束
        if ((s.status === 'running' || s.status === 'pausing' || s.status === 'queued') && Date.now() - s.updatedAt > 60000) {
          this.state.status = 'paused';
          this.state.message = '升级进程已中断，可点击继续重新执行';
          this.saveState(this.state);
        }
        this.startPolling();
      }
    } catch { /* 无历史任务 */ }
  }

  private spawnRunner(workspace: string): void {
    const child = spawn(process.execPath, [path.join(this.dir, 'runner.cjs')], {
      cwd: workspace,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.unref();
  }

  private saveState(s: UpgradeState): void {
    fs.writeFileSync(this.statePath(), JSON.stringify(s, null, 2), 'utf8');
  }

  getState(): UpgradeState | null { return this.state ? { ...this.state, log: this.state.log.slice(-60) } : null; }

  isActive(): boolean {
    return !!this.state && (this.state.status === 'running' || this.state.status === 'pausing' || this.state.status === 'paused' || this.state.status === 'queued');
  }

  start(input: UpgradeJobInput): { ok: boolean; error?: string; jobId?: string } {
    if (this.isActive()) return { ok: false, error: '已有后台升级任务正在进行或暂停中，请先完成或停止该任务' };
    if (!input.workspace || !fs.existsSync(path.join(input.workspace, 'package.json'))) {
      return { ok: false, error: '源码工作目录无效：' + (input.workspace || '未配置') };
    }
    if (!Array.isArray(input.steps) || !input.steps.length) return { ok: false, error: '升级步骤不能为空' };
    if (input.steps.length > 12) return { ok: false, error: '升级步骤过多（上限 12）' };
    for (const st of input.steps) {
      if (!st.command || st.command.length > 500) return { ok: false, error: '命令内容不合法' };
      if (/^(format|del\s+[a-z]:\\|rd\s+\/[sq]\s+[a-z]:\\)/i.test(st.command.trim())) return { ok: false, error: '包含高危命令，已拒绝' };
    }
    const jobId = 'upg_' + Date.now().toString(36);
    const job = {
      jobId, workspace: input.workspace, steps: input.steps,
      relaunchExe: input.relaunchExe || '', relaunchArgs: input.relaunchArgs || [],
      installCommand: input.installCommand || '',
    };
    fs.writeFileSync(path.join(this.dir, 'job.json'), JSON.stringify(job, null, 2), 'utf8');
    fs.writeFileSync(path.join(this.dir, 'runner.cjs'), runnerSource(), 'utf8');
    try { fs.unlinkSync(this.controlPath()); } catch {}
    const now = Date.now();
    const state: UpgradeState = {
      jobId, status: 'queued', stepIndex: 0, percent: 0, message: '后台升级已启动',
      startedAt: now, updatedAt: now,
      steps: input.steps.map((s) => ({ name: s.name, command: s.command, status: 'pending' })),
      log: [], workspace: input.workspace,
    };
    this.state = state;
    this.saveState(state);
    try {
      const child = spawn(process.execPath, [path.join(this.dir, 'runner.cjs')], {
        cwd: input.workspace,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      child.unref();
      state.status = 'running';
      state.message = input.steps[0].name;
      this.saveState(state);
    } catch (e: any) {
      return { ok: false, error: '无法启动后台升级进程：' + (e?.message || e) };
    }
    this.startPolling();
    this.emit(state, '后台升级已启动，即使关闭主窗口也会继续执行');
    return { ok: true, jobId };
  }

  pause(): { ok: boolean; error?: string } {
    if (!this.state || (this.state.status !== 'running' && this.state.status !== 'queued')) return { ok: false, error: '当前没有正在运行的升级任务' };
    fs.writeFileSync(this.controlPath(), JSON.stringify({ action: 'pause', at: Date.now() }), 'utf8');
    this.state.status = 'pausing';
    this.state.message = '将在当前步骤完成后暂停';
    this.saveState(this.state);
    this.emit(this.state);
    return { ok: true };
  }

  resume(): { ok: boolean; error?: string } {
    if (!this.state || this.state.status !== 'paused') return { ok: false, error: '当前任务未处于暂停状态' };
    let alive = false;
    const pid = Number((this.state as any).pid || 0);
    if (pid > 0) { try { process.kill(pid, 0); alive = true; } catch {} }
    if (!alive) {
      // 后台进程已退出：重新拉起 runner，从当前步骤恢复执行
      try {
        const jobPath = path.join(this.dir, 'job.json');
        const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
        job.startStep = Number(this.state.stepIndex || 0);
        fs.writeFileSync(jobPath, JSON.stringify(job, null, 2), 'utf8');
        try { fs.unlinkSync(this.controlPath()); } catch {}
        this.spawnRunner(job.workspace);
      } catch (e: any) {
        return { ok: false, error: '后台进程已退出，重新拉起失败：' + (e?.message || e) };
      }
    } else {
      fs.writeFileSync(this.controlPath(), JSON.stringify({ action: 'resume', at: Date.now() }), 'utf8');
    }
    this.state.status = 'running';
    this.state.message = '继续执行升级';
    this.saveState(this.state);
    this.startPolling();
    this.emit(this.state);
    return { ok: true };
  }

  cancel(): { ok: boolean; error?: string } {
    if (!this.state || !this.isActive()) return { ok: false, error: '当前没有可停止的升级任务' };
    fs.writeFileSync(this.controlPath(), JSON.stringify({ action: 'stop', at: Date.now() }), 'utf8');
    this.state.status = 'cancelled';
    this.state.message = '升级已停止';
    this.saveState(this.state);
    this.emit(this.state);
    return { ok: true };
  }

  private emit(s: UpgradeState, note?: string): void {
    this.onChange(this.getState(), note);
  }

  private startPolling(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        const raw = fs.readFileSync(this.statePath(), 'utf8');
        if (raw === this.lastJson) return;
        this.lastJson = raw;
        const s = JSON.parse(raw) as UpgradeState;
        const prevStatus = this.state?.status;
        this.state = s;
        const notifyNote = prevStatus !== s.status && (s.status === 'paused' || s.status === 'done' || s.status === 'error' || s.status === 'cancelled')
          ? s.message : undefined;
        this.onChange(this.getState(), notifyNote);
        if (s.status === 'done' || s.status === 'error' || s.status === 'cancelled') {
          if (this.timer) { clearInterval(this.timer); this.timer = null; }
        }
      } catch { /* 写入瞬态，下一轮再读 */ }
    }, 700);
  }
}