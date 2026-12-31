import React, { useEffect, useState } from 'react';
import { CountdownDialog } from './CountdownDialog';
import { Icon } from './Icons';
import { Hint } from './Hint';
import { GlassSelect } from './GlassSelect';
import { GlassSwitch } from './GlassSwitch';
import './AiAssistant.css';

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
        {variant === 'lite' ? (
          <select value={sepStyle} onChange={(e) => { setSepStyle(e.target.value); void saveSep({ style: e.target.value }); }}>
            {SEP_OPTS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
          </select>
        ) : (
          <GlassSelect
            ariaLabel="置顶分隔方式"
            value={sepStyle}
            options={SEP_OPTS.map((o) => ({ value: o.v, label: o.label }))}
            onChange={(v) => { const s = String(v); setSepStyle(s); void saveSep({ style: s }); }}
          />
        )}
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

const modelIdOf = (x: any): string => { const v = typeof x === 'string' ? x.trim() : String(x?.id || x?.model || x?.name || '').trim(); return v && !v.includes('[object Object]') ? v : ''; };

export const AiSettingsPanel: React.FC<Props> = ({ variant, onSaved }) => {
  const api = (window as any).api;
  const [cfg, setCfg] = useState<any>(null);
  const [presetId, setPresetId] = useState('deepseek');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState('');
  const [modelsText, setModelsText] = useState('');
  const [temperature, setTemperature] = useState('0.3');
  const [showInList, setShowInList] = useState(true);
  // 保存配置专用消息（测试连接/拉取模型/查额度绝不写入这里）
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'models' | 'quota' | ''>('');
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [modelsResult, setModelsResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [quotaText, setQuotaText] = useState('');
  // 「修改软件」开关与自动定位工作目录
  const [modEnabled, setModEnabled] = useState(false);
  const [wsPath, setWsPath] = useState('');
  const [modConfirmOpen, setModConfirmOpen] = useState(false);
  const [delKeyOpen, setDelKeyOpen] = useState(false);

  const applyCfg = (c: any) => {
    setCfg(c);
    setPresetId(c.presetId || 'deepseek');
    setBaseUrl(c.baseUrl || '');
    setModel(modelIdOf(c.model) || 'deepseek-flash');
    setModelsText((c.models || []).map(modelIdOf).filter(Boolean).join(', '));
    setTemperature(String(c.temperature ?? 0.3));
    setShowInList(c.showInList !== false);
    setModEnabled(!!c.workspaceRoot);
    setApiKey('');
    setShowKey(false);
  };

  useEffect(() => {
    api.ai.getConfig().then(applyCfg).catch(() => {});
    api.ai.resolveWorkspace?.().then((r: any) => {
      if (r?.path) setWsPath(r.path);
    }).catch(() => {});
    const offCfg = api.ai.onConfigChanged?.((c: any) => {
      if (c && typeof c === 'object') {
        setCfg(c);
        if (typeof c.showInList === 'boolean') setShowInList(c.showInList);
      }
    });
    return () => { if (typeof offCfg === 'function') offCfg(); };
  }, []);

  const onPreset = (id: string) => {
    setPresetId(id);
    const p = cfg?.presets?.find((x: any) => x.id === id);
    if (p) {
      setBaseUrl(p.baseUrl || '');
      setModelsText((p.models || []).map(modelIdOf).filter(Boolean).join(', '));
      setModel(modelIdOf(p.models?.[0]) || model);
    }
    setMsg(null);
    setTestResult(null);
    setModelsResult(null);
  };

  const buildPatch = () => {
    const modelsArr = modelsText.split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
    const patch: any = {
      presetId, baseUrl: baseUrl.trim(), model: model.trim(),
      models: Array.from(new Set([model.trim(), ...modelsArr].filter(Boolean))),
      temperature: Number(temperature) || 0.3,
      workspaceRoot: modEnabled ? (wsPath || undefined) : '',
    };
    if (apiKey.trim()) patch.apiKey = apiKey.trim();
    return patch;
  };

  // 只有点击「保存配置」才落盘整份表单；开关类操作仅提交自身字段，不夹带未保存的密钥/地址草稿
  const save = async (extra?: Record<string, any>): Promise<boolean> => {
    const explicit = !extra;
    setBusy(explicit ? 'save' : '');
    if (explicit) setMsg(null);
    try {
      const patch: any = explicit ? buildPatch() : { ...(extra || {}) };
      const r = await api.ai.saveConfig(patch);
      if (r?.success === false) throw new Error(r?.error || '保存失败');
      const saved = r?.config || r;
      if (explicit) {
        applyCfg(saved);
        setMsg({ ok: true, text: '已保存配置' });
      } else {
        setCfg((prev: any) => ({ ...(prev || {}), ...(extra || {}), ...(saved?.config ? saved.config : {}) }));
      }
      onSaved?.(saved);
      return true;
    } catch (e: any) {
      if (explicit) setMsg({ ok: false, text: e?.message || '保存失败' });
      return false;
    } finally {
      setBusy('');
    }
  };

  // 草稿参数直接发给测试接口，主进程只用它发请求，绝不写配置库
  const draftPayload = () => ({
    baseUrl: baseUrl.trim(),
    model: model.trim(),
    presetId,
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
  });

  const doTest = async () => {
    setBusy('test');
    setTestResult(null);
    try {
      const r = await api.ai.test(draftPayload());
      if (r?.ok) {
        setTestResult({ ok: true, text: `连接成功（${r.latencyMs ?? '-'}ms）` });
      } else {
        setTestResult({ ok: false, text: `连接失败：${r?.error || '请检查接口地址、模型与 API Key'}（未保存配置）` });
      }
    } catch (e: any) {
      setTestResult({ ok: false, text: `连接失败：${e?.message || '请求异常'}（未保存配置）` });
    } finally {
      setBusy('');
    }
  };

  const doModels = async () => {
    setBusy('models');
    setModelsResult(null);
    try {
      const r = await api.ai.listModels(draftPayload());
      if (r?.success === false) throw new Error(r?.error || '拉取模型失败');
      const list: string[] = Array.from(new Set<string>((Array.isArray(r?.models) ? r.models : []).map(modelIdOf).filter(Boolean)));
      if (!list.length) throw new Error('未返回模型');
      setModelsText(list.join(', '));
      setModel((m) => (list.includes(m) ? m : list[0]));
      setModelsResult({ ok: true, text: `已拉取 ${list.length} 个模型并填入下方列表（点「保存配置」后才会保存）` });
    } catch (e: any) {
      setModelsResult({ ok: false, text: `拉取模型失败：${e?.message || '接口不支持或无权限'}` });
    } finally {
      setBusy('');
    }
  };

  const doQuota = async () => {
    setBusy('quota');
    setQuotaText('正在查询剩余额度…');
    try {
      const r = await api.ai.quota(draftPayload());
      if (r?.success === false) throw new Error(r?.error || '额度查询失败');
      setQuotaText(r?.text || '该服务商未返回额度信息');
    } catch (e: any) {
      setQuotaText(`剩余额度查询失败：${e?.message || '接口异常'}`);
    } finally {
      setBusy('');
    }
  };

  const toggleModifySoftware = (next: boolean) => {
    if (next) {
      setModConfirmOpen(true);
    } else {
      // 关闭不等待，立即生效
      setModEnabled(false);
      void save({ workspaceRoot: '' });
    }
  };

  const confirmEnableModify = async () => {
    let target = wsPath;
    if (!target) {
      try {
        const r = await api.ai.resolveWorkspace?.();
        target = r?.path || '';
        if (target) setWsPath(target);
      } catch { /* 忽略 */ }
    }
    setModEnabled(true);
    setModConfirmOpen(false);
    await save({ workspaceRoot: target || '' });
  };

  const presets = cfg?.presets || [];
  const presetObj = presets.find((p: any) => p.id === presetId);
  const modelOptions = Array.from(new Set<string>(
    [...(presetObj?.models || []), ...modelsText.split(/[,，]+/)].map(modelIdOf).filter(Boolean)
  )).filter((m) => !(presetId === 'deepseek' && (m === 'deepseek-chat' || m === 'deepseek-reasoner')));

  return (
    <div className={`ai-set ${variant === 'lite' ? 'lite-form' : ''} ai-settings-panel`}>
      <div className="ai-set-body">
        <div className="ai-card-head">
          <div>
            <div className="ai-card-title">AI 好友接口配置</div>
            <Hint className="ai-hint" brief="密钥只存在本机，对话直连模型官方。" detailed="密钥用系统安全存储加密后只保存在你的电脑上，对话请求由本软件直接发给模型服务商，不经过作者或第三方中转服务器。" full="API Key 通过 Electron safeStorage（Windows DPAPI 系统级加密）加密保存在本机配置中，不会上传到任何第三方服务器；发起对话或查询额度时，网络请求从你的电脑直连所配置的模型服务商接口。因此服务商接口本身会按正常 API 计费读取你的用量。" />
          </div>
          {cfg?.hasKey && <span className="ai-badge-ok">已配置密钥</span>}
        </div>

        <div className="ai-grid-2">
          <label className="ai-field">
            <span>服务商预设</span>
            {variant === 'lite' ? (
              <select value={presetId} onChange={(e) => onPreset(e.target.value)}>
                {(presets.length ? presets : [{ id: 'deepseek', name: 'DeepSeek 深度求索' }]).map((p: any) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            ) : (
              <GlassSelect
                ariaLabel="服务商预设"
                value={presetId}
                options={(presets.length ? presets : [{ id: 'deepseek', name: 'DeepSeek 深度求索' }]).map((p: any) => ({ value: p.id, label: p.name }))}
                onChange={(v) => onPreset(String(v))}
              />
            )}
          </label>
          <label className="ai-field">
            <span>接口地址（Base URL）</span>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.deepseek.com/v1" />
          </label>
        </div>
        {presetObj?.note && (
          <Hint className="ai-hint" brief="按所选服务商自动填好接口与常用模型。" detailed={presetObj.note} full={`${presetObj.note} 切换预设会同步填入该服务商的默认 Base URL、常用模型列表与说明，已保存的密钥不会被自动覆盖（Key 栏留空表示继续沿用已保存密钥）。`} />
        )}

        <label className="ai-field">
          <span>API Key {cfg?.hasKey && <em className="ai-key-saved">（已保存，留空则保持不变）</em>}</span>
          <div className="ai-key-wrap">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={cfg?.hasKey ? '已加密保存，输入新密钥可替换' : '粘贴你的 API Key'}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="ai-eye-btn"
              onClick={() => setShowKey((v) => !v)}
              title={showKey ? '隐藏密钥' : '显示密钥'}
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
            >
              <Icon name={showKey ? 'eye-off' : 'eye'} size={16} />
            </button>
          </div>
        </label>

        <div className="ai-field">
          <div className="ai-field-title ai-model-title">模型</div>
          <div className="ai-model-input-row">
            <input list="ai-model-list" value={model} onChange={(e) => setModel(e.target.value)} placeholder={presetId === 'deepseek' ? 'deepseek-flash' : '填写或选择模型名称'} />
            <div className="ai-inline ai-model-btns">
              <button type="button" className="btn btn-sm glass-btn" onClick={() => void doModels()} disabled={busy !== ''}>
                {busy === 'models' ? '拉取中…' : '拉取模型'}
              </button>
              <button type="button" className="btn btn-sm glass-btn ai-quota-btn" onClick={() => void doQuota()} disabled={busy !== ''}>
                {busy === 'quota' ? '查询中…' : '查看剩余额度'}
              </button>
            </div>
          </div>
          <datalist id="ai-model-list">
            {modelOptions.map((m) => <option key={m} value={m} />)}
          </datalist>
          {modelOptions.length > 0 && (
            <div className="ai-chip-row">
              {modelOptions.slice(0, 10).map((m) => (
                <button type="button" key={m} className={`ai-chip${m === model ? ' active' : ''}`} onClick={() => setModel(m)}>{m}</button>
              ))}
            </div>
          )}
          {modelsResult && (
            <div className={`ai-inline-result ${modelsResult.ok ? 'ok' : 'err'}`}>{modelsResult.text}</div>
          )}
          {quotaText && <div className="ai-quota-box">{quotaText}</div>}
        </div>

        <details className="ai-adv">
          <summary>高级参数</summary>
          <div className="ai-grid-2" style={{ marginTop: 10 }}>
            <label className="ai-field">
              <span>备用模型列表（逗号分隔，可切换）</span>
              <input value={modelsText} onChange={(e) => setModelsText(e.target.value)} />
            </label>
            <label className="ai-field">
              <span>随机性 temperature（0–1.5）</span>
              <input type="number" min="0" max="1.5" step="0.1" value={temperature} onChange={(e) => setTemperature(e.target.value)} />
            </label>
          </div>
        </details>

        {variant === 'lite' ? (
          <div className="ai-switch-row">
            <label className="ai-check-line">
              <input type="checkbox" checked={showInList} onChange={async (e) => {
                const v = e.target.checked;
                setShowInList(v);
                await save({ showInList: v });
              }} />
              <span>在好友列表显示 AI 助手</span>
            </label>
          </div>
        ) : (
          <div className="switch-row ai-show-in-list-row">
            <span className="switch-label">在好友列表显示 AI 助手</span>
            <GlassSwitch
              ariaLabel="在好友列表显示 AI 助手"
              checked={showInList}
              onChange={(v) => { setShowInList(v); void save({ showInList: v }); }}
            />
          </div>
        )}
        <Hint className="ai-hint" brief="关掉后不在好友列表里显示 AI，这里还能用。" detailed="关闭后 AI 好友从左侧列表隐藏，但仍可在本设置页或独立 AI 窗口对话；普通好友同样支持右键或「⋯」置顶、隐藏与备注。" full="关闭后 AI 好友条目不再出现在左侧好友列表中，但你依然可以在当前设置页直接切换回对话，或通过独立 AI 窗口与它聊天，不会清除历史对话或已保存的密钥。所有普通好友和 AI 好友在好友列表中都支持右键或「⋯」菜单进行置顶、隐藏与备注。" />

        {/* 修改软件开关：自动定位工作目录，开启前 5 秒确认 */}
        <div className="ai-mod-card">
          <div className="ai-switch-row mod-head">
            <div>
              <div className="ai-field-title">修改软件</div>
              <Hint className="ai-hint" brief="允许 AI 读取和修改本软件的代码。" detailed="开启后 AI 可以读取并修改本软件源码、执行构建命令；关闭时只能普通聊天和使用只读工具。" full="开启后 AI 获得写入权限，可在下方定位的软件工作目录中查看与修改源码、运行构建/打包命令（执行高风险修改前工具会说明操作内容）；关闭后 AI 只保留普通对话、联网搜索与软件状态查询等只读能力，无法改写代码。开启或关闭均需 5 秒倒计时确认。" />
            </div>
            {variant === 'lite' ? (
              <button
                type="button"
                role="switch"
                aria-checked={modEnabled}
                className={`mod-switch${modEnabled ? ' on' : ''}`}
                onClick={() => toggleModifySoftware(!modEnabled)}
                title={modEnabled ? '点击关闭「修改软件」' : '点击开启「修改软件」（需 5 秒确认）'}
              >
                <span className="mod-switch-knob" />
              </button>
            ) : (
              <GlassSwitch
                className="mod-glass-switch"
                ariaLabel="修改软件"
                checked={modEnabled}
                title={modEnabled ? '点击关闭「修改软件」' : '点击开启「修改软件」（需 5 秒确认）'}
                onChange={() => toggleModifySoftware(!modEnabled)}
              />
            )}
          </div>
          <label className="ai-field" style={{ marginBottom: 0 }}>
            <span>工作目录（自动定位）</span>
            <input value={wsPath || '正在定位…'} readOnly className="ai-ws-readonly" title={wsPath} />
          </label>
        </div>

        {testResult && (
          <div className={`ai-test-banner ${testResult.ok ? 'ok' : 'err'}`}>{testResult.text}</div>
        )}

        <div className="ai-save-row">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy !== ''}>
            {busy === 'save' ? '保存中…' : '保存配置'}
          </button>
          <button type="button" className="btn" onClick={() => void doTest()} disabled={busy !== ''}>
            {busy === 'test' ? '测试中…' : '测试连接'}
          </button>
          {msg && <span className={`ai-save-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</span>}
        </div>

        {/* 单一红底白字危险按钮：5 秒确认，取消随时可用 */}
        <div className="ai-key-delete-row">
          <button type="button" className="ai-danger-solid-btn" onClick={() => setDelKeyOpen(true)}>
            删除 API Key
          </button>
        </div>
      </div>

      <CountdownDialog
        open={modConfirmOpen}
        title="开启「修改软件」"
        description={`开启后，AI 助手将能够读写并修改软件自身的源代码目录，并执行编译、构建等命令。工作目录已自动定位为：${wsPath || '软件目录下 ai-workspace'}。若确认无误，请等待倒计时结束后点击确认。`}
        confirmText="确认开启"
        cancelText="取消"
        seconds={5}
        danger={true}
        onConfirm={() => void confirmEnableModify()}
        onCancel={() => setModConfirmOpen(false)}
      />

      <CountdownDialog
        open={delKeyOpen}
        title="删除 API Key"
        description="将从本机删除已保存的 API Key 密文，AI 在重新填写密钥前无法调用在线模型。此操作不会删除聊天记录或普通好友配置。"
        confirmText="确认删除"
        cancelText="取消"
        seconds={5}
        danger={true}
        onConfirm={async () => {
          setDelKeyOpen(false);
          await api.ai.clearKey();
          const c = await api.ai.getConfig();
          applyCfg(c);
          setMsg({ ok: true, text: 'API Key 已删除' });
        }}
        onCancel={() => setDelKeyOpen(false)}
      />
    </div>
  );
};
