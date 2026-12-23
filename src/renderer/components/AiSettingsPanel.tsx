import React, { useEffect, useState } from 'react';
import { CountdownDialog } from './CountdownDialog';

interface Props {
  variant: 'full' | 'lite';
  onSaved?: (cfg: any) => void;
  onDeleteAi?: () => void;
}

const SEP_OPTS: Array<{ v: string; label: string }> = [
  { v: 'note', label: '备注文字分隔（如：好友 / 置顶）' },
  { v: 'color', label: '颜色分隔（彩色横线）' },
  { v: 'both', label: '备注文字 + 颜色' },
  { v: 'none', label: '不分隔（仅排在前面）' },
];

export const PinSeparatorSettings: React.FC<{ variant?: 'full' | 'lite' }> = ({ variant = 'full' }) => {
  const api = (window as any).api;
  const [sepStyle, setSepStyle] = useState('note');
  const [sepLabel, setSepLabel] = useState('好友');
  const [sepColor, setSepColor] = useState('#007aff');
  useEffect(() => {
    api.contactMeta?.get?.().then((m: any) => {
      if (!m) return;
      setSepStyle(m.prefs?.style || 'note');
      setSepLabel(m.prefs?.label ?? '好友');
      setSepColor(m.prefs?.color || '#007aff');
    }).catch(() => {});
  }, []);
  const saveSep = async (patch: any) => {
    const m = await api.contactMeta?.setPrefs?.(patch);
    if (m) {
      setSepStyle(m.prefs.style); setSepLabel(m.prefs.label); setSepColor(m.prefs.color);
    }
  };
  return (
    <div className={`ai-set ${variant === 'lite' ? 'lite-form' : ''}`}>
      <label className="ai-field">
        <span>置顶分隔方式</span>
        <select value={sepStyle} onChange={(e) => { setSepStyle(e.target.value); void saveSep({ style: e.target.value }); }}>
          {SEP_OPTS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
        </select>
      </label>
      {(sepStyle === 'note' || sepStyle === 'both') && (
        <label className="ai-field">
          <span>分隔文字备注</span>
          <input type="text" value={sepLabel} maxLength={40} onChange={(e) => { setSepLabel(e.target.value); void saveSep({ label: e.target.value }); }} placeholder="例如：我的好友" />
        </label>
      )}
      {(sepStyle === 'color' || sepStyle === 'both') && (
        <label className="ai-field">
          <span>分隔颜色</span>
          <div className="ai-inline">
            <input type="color" value={sepColor} onChange={(e) => { setSepColor(e.target.value); void saveSep({ color: e.target.value }); }} />
            <input type="text" value={sepColor} onChange={(e) => { setSepColor(e.target.value); if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) void saveSep({ color: e.target.value }); }} />
          </div>
        </label>
      )}
    </div>
  );
};

export const AiSettingsPanel: React.FC<Props> = ({ variant, onSaved }) => {
  const api = (window as any).api;
  const [cfg, setCfg] = useState<any>(null);
  const [presetId, setPresetId] = useState('deepseek');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [modelsText, setModelsText] = useState('');
  const [temperature, setTemperature] = useState('0.3');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [showInList, setShowInList] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'models' | 'quota' | ''>('');
  const [quotaText, setQuotaText] = useState('');
  const [testResult, setTestResult] = useState('');
  const [delOpen, setDelOpen] = useState(false);
  const [meta, setMeta] = useState<any>(null);
  const [sepStyle, setSepStyle] = useState('note');
  const [sepLabel, setSepLabel] = useState('好友');
  const [sepColor, setSepColor] = useState('#007aff');

  const applyCfg = (c: any) => {
    setCfg(c);
    setPresetId(c.presetId || 'deepseek');
    setBaseUrl(c.baseUrl || '');
    setModel(c.model || '');
    setModelsText((c.models || []).join(', '));
    setTemperature(String(c.temperature ?? 0.3));
    setWorkspaceRoot(c.workspaceRoot || '');
    setShowInList(c.showInList !== false);
    setApiKey('');
  };

  useEffect(() => {
    api.ai.getConfig().then(applyCfg).catch(() => {});
    api.contactMeta?.get?.().then((m: any) => {
      if (!m) return;
      setMeta(m);
      setSepStyle(m.prefs?.style || 'note');
      setSepLabel(m.prefs?.label ?? '好友');
      setSepColor(m.prefs?.color || '#007aff');
    }).catch(() => {});
  }, []);

  const onPreset = (id: string) => {
    setPresetId(id);
    const p = cfg?.presets?.find((x: any) => x.id === id);
    if (p) {
      setBaseUrl(p.baseUrl || '');
      setModelsText((p.models || []).join(', '));
      setModel(p.models?.[0] || model);
    }
    setMsg(null);
  };

  const save = async (extra?: Record<string, any>): Promise<boolean> => {
    setBusy('save');
    setMsg(null);
    try {
      const modelsArr = modelsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      const patch: any = {
        presetId, baseUrl: baseUrl.trim(), model: model.trim(), models: modelsArr,
        temperature: Number(temperature) || 0.3, workspaceRoot: workspaceRoot.trim(), showInList,
        ...extra,
      };
      if (apiKey.trim()) patch.apiKey = apiKey.trim();
      const r = await api.ai.saveConfig(patch);
      if (!r?.config) throw new Error(r?.error || '保存失败');
      applyCfg(r.config);
      const note = r.note ? `（${r.note}）` : '';
      setMsg({ ok: true, text: '已保存配置' + note });
      onSaved?.(r.config);
      return true;
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || '保存失败' });
      return false;
    } finally {
      setBusy('');
    }
  };

  const doTest = async () => {
    setBusy('test');
    setTestResult('');
    try {
      if (apiKey.trim() || baseUrl.trim() !== cfg?.baseUrl || model.trim() !== cfg?.model) {
        const ok = await save();
        if (!ok) { setTestResult('配置保存失败，未发起测试'); setBusy(''); return; }
      }
      const r = await api.ai.test();
      setTestResult(r?.ok ? `连接成功（${r.latencyMs} ms），模型回复：${r.reply || '正常'}` : `连接失败：${r?.error || r?.result?.error || '未知错误'}`);
    } catch (e: any) {
      setTestResult('测试异常：' + (e?.message || ''));
    } finally {
      setBusy('');
    }
  };

  const doModels = async () => {
    setBusy('models');
    try {
      const r = await api.ai.listModels();
      if (r?.models?.length) {
        setModelsText(r.models.join(', '));
        if (!model) setModel(r.models[0]);
        setMsg({ ok: true, text: `已获取 ${r.models.length} 个模型，点下方标签可快速选用，记得点保存` });
      } else setMsg({ ok: false, text: r?.error || '未获取到模型列表' });
    } catch (e: any) { setMsg({ ok: false, text: e?.message || '获取失败' }); }
    finally { setBusy(''); }
  };

  const doQuota = async () => {
    setBusy('quota');
    try {
      const r = await api.ai.quota();
      const q = r?.text || r?.result?.text || r?.error || '无返回';
      const u = (r?.usage || r?.result?.usage);
      setQuotaText(u ? `${q}（本会话累计 ${u.totalTokens || 0} Token）` : q);
    } catch (e: any) { setQuotaText('查询失败：' + (e?.message || '')); }
    finally { setBusy(''); }
  };

  const saveSep = async (patch: any) => {
    const m = await api.contactMeta?.setPrefs?.(patch);
    if (m) {
      setMeta(m);
      setSepStyle(m.prefs.style);
      setSepLabel(m.prefs.label);
      setSepColor(m.prefs.color);
    }
  };

  const modelList = modelsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean).slice(0, 30);
  const cls = variant === 'lite' ? 'ai-set lite-form' : 'ai-set';

  return (
    <div className={cls}>
      <div className="ai-set-sec">模型服务与密钥</div>
      <label className="ai-field">
        <span>服务商预设</span>
        <select value={presetId} onChange={(e) => onPreset(e.target.value)}>
          {(cfg?.presets || []).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          {!(cfg?.presets || []).some((p: any) => p.id === presetId) && <option value={presetId}>{presetId}</option>}
        </select>
      </label>
      <div className="ai-hint">{cfg?.presets?.find((p: any) => p.id === presetId)?.note || '兼容 OpenAI 接口格式的模型服务均可接入'}</div>

      <label className="ai-field">
        <span>接口地址 Base URL</span>
        <input type="text" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.deepseek.com/v1" spellCheck={false} />
      </label>
      <label className="ai-field">
        <span>API Key（留空则不修改已保存密钥）</span>
        <input
          type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
          placeholder={cfg?.hasKey ? `已保存 ${cfg.keyMasked}，输入新 Key 可替换` : 'sk-...'} autoComplete="off" spellCheck={false}
        />
      </label>
      <div className="ai-hint">
        密钥保护：使用系统凭据加密保存在本机；修改接口域名会自动清除旧 Key，防止误发到第三方；拒绝 301/302 重定向，防止密钥被转发。关闭好友列表显示不等于关闭软件其他功能。
      </div>

      <label className="ai-field">
        <span>当前模型</span>
        <div className="ai-inline">
          <input type="text" value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-chat" spellCheck={false} />
          <button type="button" className="ai-btn" onClick={() => void doModels()} disabled={busy !== ''}>{busy === 'models' ? '拉取中…' : '拉取模型'}</button>
        </div>
      </label>
      {modelList.length > 0 && (
        <div className="ai-chips">
          {modelList.map((m) => <button key={m} type="button" className={`ai-chip ${m === model ? 'on' : ''}`} onClick={() => setModel(m)} title={m}>{m}</button>)}
        </div>
      )}

      <div className="ai-field-2col">
        <label className="ai-field">
          <span>温度（0~1.5）</span>
          <input type="number" min={0} max={1.5} step={0.1} value={temperature} onChange={(e) => setTemperature(e.target.value)} />
        </label>
        <label className="ai-check">
          <input type="checkbox" checked={showInList} onChange={(e) => { const v = e.target.checked; setShowInList(v); void save({ showInList: v }); }} />
          <span>在好友列表显示 AI</span>
        </label>
      </div>

      <div className="ai-actions-row">
        <button type="button" className="ai-btn primary" onClick={() => void save()} disabled={busy !== ''}>{busy === 'save' ? '保存中…' : '保存配置'}</button>
        <button type="button" className="ai-btn" onClick={() => void doTest()} disabled={busy !== ''}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
        <button type="button" className="ai-btn" onClick={() => void doQuota()} disabled={busy !== ''}>{busy === 'quota' ? '查询中…' : '查剩余额度'}</button>
      </div>
      {testResult && <div className={`ai-notice-line ${testResult.startsWith('连接成功') ? 'ok' : 'err'}`}>{testResult}</div>}
      {quotaText && <div className="ai-notice-line ok">{quotaText}</div>}
      {msg && <div className={`ai-notice-line ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}

      <div className="ai-set-sec">Agent 改软件源码目录（可选）</div>
      <label className="ai-field">
        <span>源码工作目录</span>
        <div className="ai-inline">
          <input type="text" value={workspaceRoot} onChange={(e) => setWorkspaceRoot(e.target.value)} placeholder="留空则不启用 AI 改代码能力" spellCheck={false} />
          <button
            type="button" className="ai-btn"
            onClick={() => void api.ai.pickWorkspace().then((r: any) => {
              if (r?.path) { setWorkspaceRoot(r.path); void save({ workspaceRoot: r.path }); }
            })}
          >选择</button>
        </div>
      </label>
      <div className="ai-hint">
        配置后，AI 可修改界面和非核心功能代码、运行构建并在后台升级软件。加密核心与传输引擎（src/main/secure）已被代码级锁定保护，AI 无法修改。
      </div>

      <div className="ai-set-sec">好友置顶分隔样式（好友通用）</div>
      <label className="ai-field">
        <span>分隔方式</span>
        <select value={sepStyle} onChange={(e) => { setSepStyle(e.target.value); void saveSep({ style: e.target.value }); }}>
          {SEP_OPTS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
        </select>
      </label>
      {(sepStyle === 'note' || sepStyle === 'both') && (
        <label className="ai-field">
          <span>分隔文字备注</span>
          <input type="text" value={sepLabel} maxLength={40} onChange={(e) => { setSepLabel(e.target.value); void saveSep({ label: e.target.value }); }} placeholder="例如：我的好友" />
        </label>
      )}
      {(sepStyle === 'color' || sepStyle === 'both') && (
        <label className="ai-field">
          <span>分隔颜色</span>
          <div className="ai-inline">
            <input type="color" value={sepColor} onChange={(e) => { setSepColor(e.target.value); void saveSep({ color: e.target.value }); }} />
            <input type="text" value={sepColor} onChange={(e) => { if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) { setSepColor(e.target.value); void saveSep({ color: e.target.value }); } else setSepColor(e.target.value); }} />
          </div>
        </label>
      )}

      {cfg && (
        <div className="ai-danger-zone">
          <div className="ai-set-sec">危险操作</div>
          <div className="ai-hint">清除已保存的 API Key（不会删除聊天历史），或删除 AI 好友并清除全部本地 API 配置。删除入口会经过 5 秒倒计时确认。</div>
          <div className="ai-actions-row">
            <button type="button" className="ai-btn" onClick={() => void api.ai.clearKey().then(applyCfg)}>清除 API Key</button>
            <button type="button" className="ai-btn danger" onClick={() => setDelOpen(true)}>删除 AI 并清除配置…</button>
          </div>
        </div>
      )}
      {meta === null && null}
      <CountdownDialog
        open={delOpen}
        title="删除 AI 好友并清除本地 API 配置"
        description={<>删除后将<strong>同时删除本地保存的 API Key 与接口配置</strong>，AI 助手也会从好友列表移除（聊天记录保留）。普通好友与软件其他功能不受影响。</>}
        seconds={5}
        confirmText="确认删除并清除配置"
        danger
        onCancel={() => setDelOpen(false)}
        onConfirm={() => {
          void api.ai.removeAi().then(() => api.ai.getConfig()).then(applyCfg).finally(() => setDelOpen(false));
        }}
      />
    </div>
  );
};
