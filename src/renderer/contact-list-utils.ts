export const AI_FRIEND_ID = '__ai_assistant__';

export type PinSeparatorStyle = 'none' | 'color' | 'note' | 'both';
export interface ContactMetaItem { pinned?: boolean; hidden?: boolean; remark?: string }
export interface PinSeparatorPrefs { style: PinSeparatorStyle; label: string; color: string }
export interface ContactMetaState { items: Record<string, ContactMetaItem>; prefs: PinSeparatorPrefs }

export const DEFAULT_META: ContactMetaState = {
  items: {},
  prefs: { style: 'note', label: '好友', color: '#007aff' },
};

export interface ListLike {
  id: string;
  name: string;
  host?: string;
  port?: number;
  online?: boolean;
  friend?: boolean;
  lan?: boolean;
  avatar?: string;
  isAi?: boolean;
}

export function aiConfigured(cfg: any): boolean {
  if (!cfg) return false;
  const preset = Array.isArray(cfg.presets) ? cfg.presets.find((p: any) => p.id === cfg.presetId) : null;
  return !!(cfg.hasKey || preset?.local);
}

export function aiShownInList(cfg: any, meta: ContactMetaState): boolean {
  return aiConfigured(cfg) && cfg?.showInList !== false && !meta.items?.[AI_FRIEND_ID]?.hidden;
}

/** 将好友/局域网设备/AI 统一按置顶与隐藏规则组装列表；搜索时不限制数量且可搜到隐藏项 */
export function buildListSections<T extends ListLike>(
  contacts: T[],
  aiContact: T,
  cfg: any,
  meta: ContactMetaState,
  query: string,
): { pinned: T[]; unpinned: T[]; searching: boolean } {
  const q = String(query || '').trim().toLowerCase();
  const items = meta.items || {};
  const aiMeta = items[aiContact.id] || {};
  const aiEntry: T = { ...aiContact, name: aiContact.name || 'AI 助手', isAi: true };

  if (q) {
    const pool: Array<T & { __p: boolean }> = [];
    for (const c of contacts) {
      const m = items[c.id] || {};
      pool.push({ ...c, __p: !!m.pinned });
    }
    // 未接入或未显示的 AI 在搜索中也可被搜到（搜 AI、助手、智能 等关键词）
    pool.push({ ...aiEntry, __p: !!aiMeta.pinned });
    const matched = pool.filter((c) => {
      const m = items[c.id] || {};
      return c.name.toLowerCase().includes(q)
        || String(c.host || '').toLowerCase().includes(q)
        || String(m.remark || '').toLowerCase().includes(q)
        || (c.isAi && ('ai'.includes(q) || '助手'.includes(q) || '智能'.includes(q)));
    });
    matched.sort((a, b) => (b.__p ? 1 : 0) - (a.__p ? 1 : 0));
    const out: T[] = matched.map(({ __p, ...rest }) => rest as unknown as T);
    return { pinned: out, unpinned: [], searching: true };
  }

  const normal = contacts.filter((c) => !(items[c.id]?.hidden));
  const aiInList = aiShownInList(cfg, meta);
  const combined: T[] = aiInList ? [aiEntry, ...normal] : [...normal];
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const c of combined) {
    if (items[c.id]?.pinned) pinned.push(c);
    else unpinned.push(c);
  }
  return { pinned, unpinned, searching: false };
}

export const TOOL_LABELS: Record<string, string> = {
  app_info: '查看软件状态',
  list_contacts: '查询好友列表',
  list_friend_requests: '查看好友申请',
  add_friend: '添加好友',
  respond_friend_request: '处理好友申请',
  connect_contact: '连接好友',
  send_message: '代发消息',
  set_contact_pin_or_hide: '设置置顶/隐藏',
  set_pin_separator: '设置置顶分隔',
  open_ai_window: '打开独立 AI 窗口',
  create_schedule: '创建定时任务',
  list_schedules: '查看定时任务',
  delete_schedule: '删除定时任务',
  run_schedule_now: '立即执行定时任务',
  read_file: '读取文件整理信息',
  write_output_file: '保存整理结果',
  list_source_files: '浏览源码文件',
  read_source_file: '阅读源码',
  write_source_file: '修改软件代码',
  run_command: '执行构建检查',
  start_background_upgrade: '启动后台升级',
  control_background_upgrade: '控制后台升级',
  get_api_quota: '查询 API 额度',
};
