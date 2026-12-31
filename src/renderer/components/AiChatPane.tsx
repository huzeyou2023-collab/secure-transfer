import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icons';
import { AiSettingsPanel } from './AiSettingsPanel';
import { ChatComposer } from './ChatComposer';
import { CountdownDialog } from './CountdownDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { initHintLevel } from '../hint-level';
import { TOOL_LABELS, aiConfigured } from '../contact-list-utils';
import './AiAssistant.css';

interface Props {
  variant: 'full' | 'lite';
  standalone?: boolean;
  onBackHome?: () => void;
  /** 独立窗口或未指定回调时内部自行处理设置入口 */
  onDeleteDone?: () => void;
}

interface MsgItem {
  id: string; role: 'user' | 'assistant' | 'notice';
  content: string; reasoning?: string; tools?: any[]; ts: number; stopped?: boolean; model?: string;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 轻量文本渲染：支持代码块、行内代码、粗体，不引入外部库，安全转义 */
const RichAiText: React.FC<{ text: string }> = ({ text }) => {
  const blocks = String(text || '').split(/```/);
  return (
    <>
      {blocks.map((blk, i) => {
        if (i % 2 === 1) {
          const clean = blk.replace(/^[a-zA-Z+#.-]*\n/, '');
          return <pre key={i} className="ai-code"><code>{clean}</code></pre>;
        }
        const parts = blk.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
        return (
          <React.Fragment key={i}>
            {parts.map((p, j) => {
              if (p.startsWith('`') && p.endsWith('`')) return <code key={j} className="ai-inline-code">{p.slice(1, -1)}</code>;
              if (p.startsWith('**') && p.endsWith('**')) return <strong key={j}>{p.slice(2, -2)}</strong>;
              return <React.Fragment key={j}>{p}</React.Fragment>;
            })}
          </React.Fragment>
        );
      })}
    </>
  );
};

const ToolChips: React.FC<{ tools: any[]; live?: boolean }> = ({ tools }) => {
  if (!tools || !tools.length) return null;
  return (
    <div className="ai-tools">
      {tools.map((t, i) => (
        <div key={t.id || i} className={`ai-tool ${t.status || (t.ok ? 'done' : 'failed')}`}>
          <span className="ai-tool-dot" />
          <span className="ai-tool-name">{TOOL_LABELS[t.name] || t.name}</span>
          <span className="ai-tool-msg">{t.message || (t.status === 'running' ? '执行中…' : '')}</span>
        </div>
      ))}
    </div>
  );
};

const UpgradeCard: React.FC<{ state: any }> = ({ state }) => {
  const [showLog, setShowLog] = useState(false);
  const [dismiss, setDismiss] = useState('');
  const api = (window as any).api;
  if (!state) return null;
  const active = ['queued', 'running', 'pausing', 'paused'].includes(state.status);
  if (!active && dismiss === state.jobId + state.status) return null;
  const statusLabel: Record<string, string> = {
    queued: '排队中', running: '升级中', pausing: '准备暂停', paused: '已暂停',
    done: '已完成', error: '出错', cancelled: '已停止',
  };
  const pct = Math.max(0, Math.min(100, Number(state.percent || 0)));
  return (
    <div className={`ai-upg ${state.status}`}>
      <div className="ai-upg-head">
        <span className="ai-upg-title">后台升级 · {statusLabel[state.status] || state.status}</span>
        <span className="ai-upg-pct">{Math.round(pct)}%</span>
      </div>
      <div className="ai-upg-track"><div className="ai-upg-bar" style={{ width: `${pct}%` }} /></div>
      <div className="ai-upg-msg">{state.message}</div>
      {Array.isArray(state.steps) && state.steps.length > 0 && (
        <div className="ai-upg-steps">
          {state.steps.map((s: any, i: number) => (
            <span key={i} className={`ai-upg-step ${s.status}`} title={s.command}>{s.status === 'done' ? '✓' : s.status === 'running' ? '▶' : '·'} {s.name}</span>
          ))}
        </div>
      )}
      <div className="ai-upg-actions">
        {(state.status === 'running' || state.status === 'queued') && (
          <button className="ai-btn small" onClick={() => void api.ai.upgradeControl('pause')}>暂停</button>
        )}
        {(state.status === 'paused' || state.status === 'pausing') && (
          <button className="ai-btn small primary" onClick={() => void api.ai.upgradeControl('resume')}>继续</button>
        )}
        {active && <button className="ai-btn small danger" onClick={() => void api.ai.upgradeControl('cancel')}>停止升级</button>}
        <button className="ai-btn small" onClick={() => setShowLog((v) => !v)}>{showLog ? '收起日志' : '查看日志'}</button>
        {!active && <button className="ai-btn small" onClick={() => setDismiss(state.jobId + state.status)}>关闭</button>}
      </div>
      {active && <div className="ai-upg-note">独立进程执行：关闭主窗口也不会中断升级，可随时在此聊天补充修改要求。</div>}
      {showLog && <pre className="ai-upg-log">{(state.log || []).slice(-40).join('\n') || '暂无日志'}</pre>}
    </div>
  );
};

export const AiChatPane: React.FC<Props> = ({ variant, standalone = false, onDeleteDone, onBackHome }) => {
  const api = (window as any).api;
  const [st, setSt] = useState<any>({ messages: [], busy: false, streamingContent: '', streamingReasoning: '', liveTools: [], phase: '', upgrade: null });
  const [cfg, setCfg] = useState<any>(null);
  const [input, setInput] = useState('');
  const [modelSel, setModelSel] = useState('');
  const [view, setView] = useState<'chat' | 'settings'>('chat');
  const [moreOpen, setMoreOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [dark, setDark] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);

  useEffect(() => { void initHintLevel(); }, []);

  useEffect(() => {
    api.ai.getState().then((s: any) => { if (s) setSt(s); }).catch(() => {});
    api.ai.getConfig().then((c: any) => { setCfg(c); setModelSel(c.model || ''); }).catch(() => {});
    const off1 = api.ai.onState?.((s: any) => setSt(s));
    const off2 = api.ai.onConfigChanged?.((c: any) => { setCfg(c); setModelSel(c.model || ''); });
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMq = () => setDark(!!mq?.matches);
    onMq();
    mq?.addEventListener?.('change', onMq);
    // 独立窗口跟随简易模式深浅色（应用内主题）
    api.getSettings?.().then?.((s: any) => {
      if (s?.simpleTheme === 'dark' || s?.simpleTheme === 'light') setDark(s.simpleTheme === 'dark');
    }).catch?.(() => {});
    return () => { off1 && off1(); off2 && off2(); mq?.removeEventListener?.('change', onMq); };
  }, []);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t || moreMenuRef.current?.contains(t) || moreBtnRef.current?.contains(t)) return;
      setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setMoreOpen(false); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && typeof t.closest === 'function' && t.closest('.composer-model-wrap')) return;
      setModelMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [modelMenuOpen]);

  useEffect(() => {
    if (view === 'chat' && listRef.current && stickBottom.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [st.messages.length, st.streamingContent, st.streamingReasoning, st.liveTools.length, view]);

  const send = async () => {
    const t = input.trim();
    if (!t) return;
    const r = await api.ai.send(t, modelSel || undefined);
    if (r?.ok) { setInput(''); stickBottom.current = true; }
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const configured = aiConfigured(cfg);
  const messages: MsgItem[] = st.messages || [];
  const modelLabel = (m: string) => {
    if (m === 'deepseek-flash') return 'DeepSeek V4.1 Flash';
    if (m === 'deepseek-v4-pro') return 'DeepSeek V4 Pro';
    return m.replace(/^deepseek\//, '');
  };
  const rawOptions = Array.from(new Set([...(cfg?.models || []), ...(modelSel ? [modelSel] : [])]));
  const modelOptions = (cfg?.presetId === 'deepseek'
    ? rawOptions.filter((m) => m !== 'deepseek-chat' && m !== 'deepseek-reasoner')
    : rawOptions
  ) as string[];
  if (cfg?.presetId === 'deepseek' && modelOptions.length === 0) modelOptions.push('deepseek-flash', 'deepseek-v4-pro');

  const cls = `ai-root ${variant === 'lite' ? 'lite' : 'full'} ${standalone ? 'standalone' : ''}`;
  return (
    <div className={cls} data-ai-theme={dark ? 'dark' : 'light'}>
      <div className={`ai-head ${variant === 'lite' ? 'lite-head' : ''}`}>
        {onBackHome && <button type="button" className="ai-back-home-btn glass-btn nav-back-btn" onClick={onBackHome} title="返回主页面" aria-label="返回主页面"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>}
        <div className="ai-head-title">
          <span className={`ai-avatar ${configured ? 'on' : ''}`}><Icon name="bot" size={18} /></span>
          <div>
            <div className="ai-name">AI 助手</div>
            <div className="ai-sub">{configured ? (modelSel || cfg?.model || '已接入') : '未接入 API（软件其他功能不受影响）'}</div>
          </div>
        </div>
        <div className="ai-head-btns">
          {view !== 'chat' && <button type="button" className={`ai-hbtn nav-back-btn ${variant === 'full' ? 'glass-btn' : ''}`} onClick={() => setView('chat')} title="返回对话" aria-label="返回对话"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>}
          {!standalone && (
            <button type="button" className={`ai-hbtn ${variant === 'full' ? 'glass-btn icon-only' : ''}`} onClick={() => void api.ai.openWindow()} title="在独立窗口中打开 AI">
              <Icon name="external" size={14} />
            </button>
          )}
          <button ref={moreBtnRef} type="button" className={`ai-hbtn ai-more-btn ${variant === 'full' ? 'glass-btn icon-only' : ''}${moreOpen ? ' open' : ''}`} onClick={() => setMoreOpen((v) => !v)} title="更多操作" aria-label="更多操作" aria-expanded={moreOpen}>
            <Icon name="more" size={16} />
          </button>
          {variant === 'full' ? (
            <button
              type="button"
              className={`settings-btn glass-btn ai-settings-gear-btn ${view === 'settings' ? 'active' : ''}`}
              onClick={() => setView((v) => (v === 'settings' ? 'chat' : 'settings'))}
              title="AI 设置"
              aria-label="AI 设置"
            ><span className="settings-gear"><Icon name="gear" size={16} /></span></button>
          ) : (
            <button type="button" className={`ai-hbtn ${view === 'settings' ? 'active' : ''}`} onClick={() => setView((v) => (v === 'settings' ? 'chat' : 'settings'))} title="AI 设置">
              <Icon name="gear" size={15} />
            </button>
          )}
        </div>
        {moreOpen && (
          <>
            <div className="ai-menu-backdrop" onClick={() => setMoreOpen(false)} />
            <div ref={moreMenuRef} className={`ai-dropdown ${variant === 'full' ? 'plus-menu ai-liquid-menu' : ''}`} role="menu" onClick={(e) => e.stopPropagation()}>
              <button type="button" className={variant === 'full' ? 'plus-item' : ''} disabled={st.busy} onClick={() => { setMoreOpen(false); setClearOpen(true); }}>清空对话记录</button>
              <button type="button" className={`${variant === 'full' ? 'plus-item' : ''} danger`} onClick={() => { setMoreOpen(false); setDelOpen(true); }}>删除 AI 好友…</button>
            </div>
          </>
        )}
      </div>

      {view === 'settings' && (
        <div className="ai-body-scroll">
          <AiSettingsPanel variant={variant} onSaved={(c) => setCfg(c)} />
        </div>
      )}
      {view === 'chat' && (
        <>
          <div
            ref={listRef}
            className={`ai-messages ${variant === 'lite' ? 'lite-messages' : ''}`}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            }}
          >
            {!configured && (
              <div className="ai-setup-banner">
                <div className="ai-setup-title">接入你自己的模型 API 即可对话</div>
                <div className="ai-setup-desc">支持 DeepSeek、通义千问 Qwen、Kimi、GLM、MiniMax、硅基流动等国内模型，以及 OpenAI、OpenRouter、本地 Ollama 等。没接入 API 时，普通好友聊天与所有传输功能照常可用。</div>
                <button className="ai-btn primary small" onClick={() => setView('settings')}>去配置 AI</button>
              </div>
            )}
            {!messages.length && !st.busy && (
              <div className="ai-welcome">
                <div className="ai-welcome-icon"><Icon name="sparkles" size={26} /></div>
                <div className="ai-welcome-title">我是安全传输里的 AI 好友</div>
                <div className="ai-welcome-desc">你可以直接让我帮你操作软件，例如：</div>
                <div className="ai-suggests">
                  {['帮我看看现在有哪些好友在线，把常用的置顶', '帮我添加好友 192.168.1.50，密钥是 abc123', '每天晚上 20:00 提醒我复盘今天的学习', '帮我把气泡颜色改成更柔和的浅蓝', '读取这几个文件并整理成一份表格'].map((s) => (
                    <button key={s} className="ai-suggest" onClick={() => setInput(s)}>{s}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m) => {
              if (m.role === 'notice') return <div key={m.id} className="ai-notice">{m.content}</div>;
              if (m.role === 'user') {
                return (
                  <div key={m.id} className="ai-row mine">
                    <div className="ai-bubble mine"><div className="ai-text"><RichAiText text={m.content} /></div><div className="ai-meta">{fmtTime(m.ts)}</div></div>
                  </div>
                );
              }
              return (
                <div key={m.id} className="ai-row theirs">
                  <div className="ai-bubble theirs">
                    {m.reasoning && (
                      <details className="ai-reason">
                        <summary>思考过程{m.model ? '' : ''}</summary>
                        <div className="ai-reason-body">{m.reasoning}</div>
                      </details>
                    )}
                    <ToolChips tools={m.tools || []} />
                    <div className="ai-text"><RichAiText text={m.content} /></div>
                    <div className="ai-meta">{m.stopped ? '已停止 · ' : ''}{m.model ? m.model + ' · ' : ''}{fmtTime(m.ts)}</div>
                  </div>
                </div>
              );
            })}
            {st.busy && (
              <div className="ai-row theirs">
                <div className="ai-bubble theirs streaming">
                  <div className="ai-live-phase"><span className="ai-spinner" />{st.phase || '正在思考…'}</div>
                  {(st.streamingReasoning || (!st.streamingContent && st.busy)) && (
                    <details className="ai-reason" open={!!st.streamingReasoning}>
                      <summary>思考过程（实时）</summary>
                      <div className="ai-reason-body">{st.streamingReasoning || '模型正在准备思考…'}</div>
                    </details>
                  )}
                  {st.streamingContent && <div className="ai-text"><RichAiText text={st.streamingContent} /></div>}
                  <ToolChips tools={st.liveTools || []} live />
                </div>
              </div>
            )}
          </div>

          <div className="ai-bottom">
            <UpgradeCard state={st.upgrade} />
            {variant === 'full' ? (
              <ChatComposer
                sendKeyMode="enter"
                sessionKey="ai-full"
                value={input}
                onValueChange={setInput}
                placeholder={configured ? '给 AI 下达指令，或让它帮你整理信息、修改软件…' : '请先在 AI 设置中配置 API Key…'}
                allowVoice={false}
                filesAsText
                onSendText={async (t) => {
                  const r = await api.ai.send(t, modelSel || undefined);
                  if (r?.ok) { stickBottom.current = true; return true; }
                  return false;
                }}
                footerExtra={st.busy ? (
                  <button type="button" className="btn ai-stop-composer-btn" onClick={() => void api.ai.stop()} title="停止当前生成">停止生成</button>
                ) : null}
                extraTools={
                  <span className="composer-model-wrap">
                    {modelMenuOpen && <div className="plus-backdrop" onClick={() => setModelMenuOpen(false)} />}
                    <button
                      type="button"
                      className={`composer-model-btn glass-btn${modelMenuOpen ? ' open' : ''}`}
                      onClick={(e) => { e.stopPropagation(); setModelMenuOpen((v) => !v); }}
                      title="切换模型"
                      aria-label="切换模型"
                    >
                      <span className="composer-model-name">{modelLabel(modelSel || cfg?.model || '选择模型')}</span>
                      <span className="composer-model-caret">▾</span>
                    </button>
                    {modelMenuOpen && (
                      <div className="plus-menu composer-model-menu" onClick={(e) => e.stopPropagation()}>
                        {(modelOptions.length ? modelOptions : ['deepseek-flash', 'deepseek-v4-pro']).map((m) => (
                          <button
                            type="button"
                            key={m}
                            className={`plus-item${(m === modelSel) ? ' active-model' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setModelSel(m);
                              setModelMenuOpen(false);
                              void api.ai.switchModel(m).then((c: any) => { if (c?.model) setModelSel(c.model); });
                            }}
                          >
                            <span>{modelLabel(m)}</span>
                            {m === modelSel && <span className="model-check">✓</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </span>
                }
              />
            ) : (
              <div className="ai-compose lite-compose">
                <div className="ai-compose-top">
                  <select
                    className="ai-model-select"
                    value={modelSel}
                    onChange={(e) => { setModelSel(e.target.value); void api.ai.switchModel(e.target.value); }}
                    title="切换对话模型"
                  >
                    {!modelOptions.length && <option value="">未配置模型</option>}
                    {modelOptions.map((m) => <option key={m} value={m}>{modelLabel(m)}</option>)}
                  </select>
                  <span className="ai-compose-hint">{st.busy ? '生成中可输入补充，回车发送' : 'Enter 发送 · Shift+Enter 换行'}</span>
                </div>
                <div className="ai-compose-main">
                  <textarea
                    className="ai-textarea"
                    rows={2}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent as any).isComposing) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    placeholder={configured ? '给 AI 下达指令…' : '请先在上方设置中配置 API Key…'}
                  />
                  {st.busy ? (
                    <div className="ai-send-col">
                      <button type="button" className="ai-btn stop-btn" onClick={() => void api.ai.stop()}>停止</button>
                      <button type="button" className="ai-btn primary" disabled={!input.trim()} onClick={() => void send()}>补充</button>
                    </div>
                  ) : (
                    <button type="button" className="ai-btn primary send-btn" disabled={!input.trim()} onClick={() => void send()}>发送</button>
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <ConfirmDialog
        open={clearOpen}
        title="清空 AI 对话记录"
        description="确认清空与 AI 助手的全部对话记录吗？只会删除本机聊天记录，不影响已保存的 API 密钥与接口配置。"
        confirmText="确认清空"
        danger
        onCancel={() => setClearOpen(false)}
        onConfirm={() => { setClearOpen(false); void api.ai.clearHistory(); }}
      />
      <CountdownDialog
        open={delOpen}
        title="删除 AI 好友并清除本地 API 配置"
        description="确认删除 AI 助手好友吗？删除后将同时删除保存在本地的 API Key 与接口配置，AI 助手也会从好友列表中移除（聊天记录保留在本机）。普通好友与软件其他功能不受影响。"
        seconds={5}
        confirmText="确认删除并清除配置"
        danger
        onCancel={() => setDelOpen(false)}
        onConfirm={() => {
          void api.ai.removeAi().then(() => {
            setDelOpen(false);
            api.ai.getConfig().then(setCfg);
            onDeleteDone?.();
          });
        }}
      />
    </div>
  );
};
