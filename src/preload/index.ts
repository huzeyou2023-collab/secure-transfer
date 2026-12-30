import { contextBridge, ipcRenderer, webUtils } from 'electron';

const api = {
  platform: process.platform,
  getSelf: () => ipcRenderer.invoke('get-self'),
  getContacts: () => ipcRenderer.invoke('get-contacts'),
  addFriend: (host: string, port: number, key?: string, strength?: number) => ipcRenderer.invoke('add-friend', host, port, key, strength),
  connectPeer: (id: string) => ipcRenderer.invoke('connect-peer', id),
  removeFriend: (id: string) => ipcRenderer.invoke('remove-friend', id),
  renameFriend: (id: string, name: string) => ipcRenderer.invoke('rename-friend', id, name),

  sendText: (peerId: string, text: string) => ipcRenderer.invoke('send-text', peerId, text),
  getHistory: (peerId: string) => ipcRenderer.invoke('get-history', peerId),
  markRead: (peerId: string) => ipcRenderer.invoke('mark-read', peerId),
  sendFile: (peerId: string, filePath: string, opts?: { kind?: 'voice'; secs?: number }) => ipcRenderer.invoke('send-file', peerId, filePath, opts),
  openPath: (p: string) => ipcRenderer.invoke('open-path', p),
  saveFileAs: (p: string) => ipcRenderer.invoke('save-file-as', p),
  getTransfers: () => ipcRenderer.invoke('get-transfers'),
  selectFiles: () => ipcRenderer.invoke('select-files'),
  // Electron 32+ 移除了 File.path，拖入文件需经 webUtils 取真实路径
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  setSelfProfile: (name: string, avatar: string) => ipcRenderer.invoke('set-self-profile', name, avatar),
  pickAvatar: () => ipcRenderer.invoke('pick-avatar'),
  getRuntimeInfo: () => ipcRenderer.invoke('get-runtime-info'),
  getNetworkInfo: () => ipcRenderer.invoke('get-network-info'),
  getAmbientInfo: () => ipcRenderer.invoke('get-ambient-info'),
  copyText: (text: string) => ipcRenderer.invoke('copy-text', text),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  getHaomiInfo: () => ipcRenderer.invoke('get-haomi-info'),
  setHaomiPrefs: (patch: any) => ipcRenderer.invoke('set-haomi-prefs', patch),
  rotateHaomiBook: () => ipcRenderer.invoke('haomi-rotate-book'),
  setSettings: (s: any) => ipcRenderer.invoke('set-settings', s),
  onSettingsChanged: (cb: (s: any) => void) => { const fn = (_e: any, s: any) => cb(s); ipcRenderer.on('settings:changed', fn); return () => ipcRenderer.removeListener('settings:changed', fn); },
  getCryptoInfo: () => ipcRenderer.invoke('get-crypto-info'),
  setEncryption: (strength: number, password: string | null, oldPassword?: string) => ipcRenderer.invoke('set-encryption', strength, password, oldPassword),
  setContactEnc: (id: string, strength: number) => ipcRenderer.invoke('set-contact-enc', id, strength),
  getLoginItem: () => ipcRenderer.invoke('get-login-item'),
  saveVoice: (peerId: string, b64: string, name: string) => ipcRenderer.invoke('save-voice', peerId, b64, name),
  respondFriendRequest: (id: string, accepted: boolean, key?: string) => ipcRenderer.invoke('respond-friend-request', id, accepted, key),
  openDownloads: () => ipcRenderer.invoke('open-downloads'),
  getCacheInfo: () => ipcRenderer.invoke('get-cache-info'),
  clearCache: () => ipcRenderer.invoke('clear-cache'),
  // 运行时同步任务栏/窗口/托盘图标（底色=主题色、白色纸飞机剪影）
  setAppIcon: (dataUrl: string, accent?: string) => ipcRenderer.invoke('set-app-icon', dataUrl, accent),
  setThemeStyle: (style: 'windows' | 'macos') => ipcRenderer.invoke('set-theme-style', style),
  setWindowControls: (mode: 'mac' | 'win') => ipcRenderer.invoke('set-window-controls', mode),
  // 系统原生三键（titleBarOverlay）亮暗主题同步
  setTitlebarTheme: (theme: 'light' | 'dark') => ipcRenderer.invoke('set-titlebar-theme', theme),
  setWindowOpacity: (opacity: number) => ipcRenderer.invoke('set-window-opacity', opacity),
  // mac 模式自绘缩放手柄：开始 / 结束一次拖拽改大小
  windowResizeStart: (payload: any) => ipcRenderer.invoke('window-resize-start', payload),
  windowResizeMove: (pos: { x: number; y: number }) => ipcRenderer.invoke('window-resize-move', pos),
  windowResizeEnd: () => ipcRenderer.invoke('window-resize-end'),
  // 模式切换「立即重启」：保存设置后真正重启应用（app.relaunch + exit）
  restartApp: () => ipcRenderer.invoke('app-restart'),

  // 界面模式（简易 / 完整）与自动更新
  getModeInfo: () => ipcRenderer.invoke('get-mode-info'),
  setMode: (simple: boolean) => ipcRenderer.invoke('set-mode', simple),
  // 首次启动模式选择（不弹倒计时、直接落盘）与完整界面自动恢复重试
  chooseStartMode: (simple: boolean) => ipcRenderer.invoke('choose-start-mode', simple),
  retryRestoreFull: () => ipcRenderer.invoke('retry-restore-full'),
  cancelModeDownload: () => ipcRenderer.invoke('cancel-mode-download'),
  clearFullUiCache: () => ipcRenderer.invoke('clear-full-ui-cache'),
  locateGeo: (simple?: boolean) => ipcRenderer.invoke('locate-geo', simple),
  // 同版本安装修复：重下安装包覆盖安装，保留用户数据
  repairApp: () => ipcRenderer.invoke('repair-app'),
  savePreview: (id: string, dataUrl: string) => ipcRenderer.invoke('save-preview', id, dataUrl),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  cancelDownload: () => ipcRenderer.invoke('cancel-download'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  onUpdate: (cb: (info: any) => void) => {
    ipcRenderer.on('update:available', (_e, info) => cb(info));
  },
  onUpdateProgress: (cb: (p: any) => void) => {
    ipcRenderer.on('update:progress', (_e, p) => cb(p));
  },
  onModeProgress: (cb: (p: any) => void) => {
    ipcRenderer.on('mode:progress', (_e, p) => cb(p));
  },
  onRepairProgress: (cb: (p: any) => void) => {
    ipcRenderer.removeAllListeners('repair:progress');
    ipcRenderer.on('repair:progress', (_e, p) => cb(p));
  },
  onRestoreError: (cb: (err: string) => void) => {
    ipcRenderer.removeAllListeners('restore:error');
    ipcRenderer.on('restore:error', (_e, err) => cb(err));
  },

  onContacts: (cb: (list: any[]) => void) => {
    ipcRenderer.on('contacts:updated', (_e, list) => cb(list));
  },
  onChat: (cb: (msg: any) => void) => {
    ipcRenderer.on('chat:message', (_e, msg) => cb(msg));
  },
  onChatStatus: (cb: (s: any) => void) => {
    ipcRenderer.on('chat:status', (_e, s) => cb(s));
  },
  onFriendRequest: (cb: (req: any) => void) => {
    ipcRenderer.on('friend:request', (_e, req) => cb(req));
  },
  onFriendAccept: (cb: (info: any) => void) => {
    ipcRenderer.on('friend:accepted', (_e, info) => cb(info));
  },
  onFriendDeny: (cb: (info: any) => void) => {
    ipcRenderer.on('friend:denied', (_e, info) => cb(info));
  },
  onFileProgress: (cb: (p: any) => void) => {
    ipcRenderer.on('file:progress', (_e, p) => cb(p));
  },
  onSecWarn: (cb: (w: any) => void) => {
    ipcRenderer.on('security:warn', (_e, w) => cb(w));
  },
  removeAllListeners: (channel: string) => ipcRenderer.removeAllListeners(channel),
  windowAction: (action: 'close' | 'minimize' | 'maximize') => ipcRenderer.invoke('window-action', action),
  getWindowState: () => ipcRenderer.invoke('get-window-state'),
  onWindowState: (cb: (maximized: boolean) => void) => {
    ipcRenderer.on('window:state', (_e, maximized: boolean) => cb(maximized));
  },
  onWindowTop: (cb: (top: boolean) => void) => {
    ipcRenderer.on('window:top', (_e, top: boolean) => cb(top));
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:get-config'),
    saveConfig: (patch: any) => ipcRenderer.invoke('ai:save-config', patch),
    clearKey: () => ipcRenderer.invoke('ai:clear-key'),
    removeAi: () => ipcRenderer.invoke('ai:remove-ai'),
    getState: () => ipcRenderer.invoke('ai:get-state'),
    send: (text: string, model?: string) => ipcRenderer.invoke('ai:send', text, model),
    stop: () => ipcRenderer.invoke('ai:stop'),
    clearHistory: () => ipcRenderer.invoke('ai:clear-history'),
    switchModel: (model: string) => ipcRenderer.invoke('ai:switch-model', model),
    openWindow: () => ipcRenderer.invoke('ai:open-window'),
    upgradeControl: (action: 'pause' | 'resume' | 'cancel') => ipcRenderer.invoke('ai:upgrade-control', action),
    onState: (cb: (s: any) => void) => {
      const fn = (_e: any, s: any) => cb(s);
      ipcRenderer.on('ai:state', fn);
      return () => ipcRenderer.removeListener('ai:state', fn);
    },
    onConfigChanged: (cb: (c: any) => void) => {
      const fn = (_e: any, c: any) => cb(c);
      ipcRenderer.on('ai:config-changed', fn);
      return () => ipcRenderer.removeListener('ai:config-changed', fn);
    },
    listModels: (draft?: any) => ipcRenderer.invoke('ai:list-models', draft),
    test: (draft?: any) => ipcRenderer.invoke('ai:test', draft),
    quota: (draft?: any) => ipcRenderer.invoke('ai:quota', draft),
    resolveWorkspace: () => ipcRenderer.invoke('ai:resolve-workspace'),
    chat: (input: any) => ipcRenderer.invoke('ai:chat', input),
    cancel: () => ipcRenderer.invoke('ai:cancel'),
    listSchedules: () => ipcRenderer.invoke('ai:list-schedules'),
    createSchedule: (input: any) => ipcRenderer.invoke('ai:create-schedule', input),
    deleteSchedule: (id: string) => ipcRenderer.invoke('ai:delete-schedule', id),
    runSchedule: (id: string) => ipcRenderer.invoke('ai:run-schedule', id),
    pickWorkspace: () => ipcRenderer.invoke('ai:pick-workspace'),
  },

  contactMeta: {
    get: () => ipcRenderer.invoke('contact-meta:get'),
    setItem: (id: string, patch: any) => ipcRenderer.invoke('contact-meta:set-item', id, patch),
    setPrefs: (prefs: any) => ipcRenderer.invoke('contact-meta:set-prefs', prefs),
    onChanged: (cb: (s: any) => void) => {
      const fn = (_e: any, s: any) => cb(s);
      ipcRenderer.on('contact-meta:changed', fn);
      return () => ipcRenderer.removeListener('contact-meta:changed', fn);
    },
  },
};

contextBridge.exposeInMainWorld('api', api);
