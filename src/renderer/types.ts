export interface Contact {
  id: string;
  name: string;
  /** 好友头像 dataURL（仅经加密会话同步并缓存在本地） */
  avatar?: string;
  host: string;
  port: number;
  online: boolean;
  /** 正在建立连接（界面显示“连接中…”） */
  connecting?: boolean;
  /** 是否为已通过申请的好友（false = 局域网设备，需先发送好友申请） */
  friend?: boolean;
  lan?: boolean;
  fp?: string;
  /** 该好友是否设置了双向连接密钥 */
  hasCustomKey?: boolean;
  /** 当前会话实际使用的加密强度（位） */
  strength?: EncryptionStrength;
  /** 连接该好友时使用的加密强度（= 对方强度，缺省跟随全局） */
  enc?: EncryptionStrength;
}

/** 加密强度（位）：64 兼容通道；128/192/256 单层 AES-NI；512/1024 多段 256 位级联 */
export type EncryptionStrength = 64 | 128 | 192 | 256 | 512 | 1024;

export const ENCRYPTION_STRENGTHS: EncryptionStrength[] = [64, 128, 192, 256, 512, 1024];
export const DEFAULT_ENCRYPTION_STRENGTH: EncryptionStrength = 256;

export interface NetworkInfo {
  fixedIpv6: string;
  ipv6: string[];
  publicIpv4: string;
  localIpv4: string[];
  publicIpv4At: number;
}

/** 环境光 / 桌面背景采样 */
export interface AmbientInfo {
  color: string;
  brightness: number;
  lux: number;
  hasSensor: boolean;
  updatedAt: number;
}

/** 回车键行为：enter = Enter 发送 / Shift+Enter 换行；shift-enter = 相反 */
export type SendKeyMode = 'enter' | 'shift-enter';

export type MsgStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface ChatMessage {
  id: string;
  peer: string;
  dir: 'in' | 'out';
  ts: number;
  text: string;
  status: MsgStatus;
  name?: string;
  /** 语音消息：经文件通道传输、以语音气泡呈现，file 为本地文件路径 */
  kind?: 'voice' | 'file';
  file?: string;
  secs?: number;
  /** 文件大小（字节，气泡展示用） */
  size?: number;
  /** 接收占位：文件尚未落盘时的原始文件名 */
  fname?: string;
  pending?: boolean;
  failed?: boolean;
  /** 媒体代理文件绝对路径（图片缩略 / 视频封面），聊天流预览用 */
  preview?: string;
}

export interface FileProgress {
  id: string;
  name: string;
  percent: number;
  bytes: number;
  size: number;
  direction: 'in' | 'out';
  status: 'waiting' | 'transferring' | 'done' | 'failed' | 'rejected';
  error?: string;
  peerName?: string;
  savePath?: string;
}

/** 好友申请（申请列表项） */
export interface FriendRequest {
  id: string;
  name: string;
  host: string;
  port: number;
  avatar?: string;
  /** 对方发来的申请设置了连接密钥，同意时必须输入相同密钥 */
  keyRequired?: boolean;
}

declare global {
  interface Window {
    api: {
      getSelf(): Promise<{ id: string; name: string }>;
      getContacts(): Promise<Contact[]>;
      addFriend(host: string, port: number, key?: string, strength?: number): Promise<{ success: boolean; error?: string; pending?: boolean }>;
      connectPeer(id: string): Promise<{ success: boolean; pending?: boolean; error?: string }>;
      removeFriend(id: string): Promise<any>;
      renameFriend(id: string, name: string): Promise<any>;
      sendText(peerId: string, text: string): Promise<any>;
      getHistory(peerId: string): Promise<ChatMessage[]>;
      markRead(peerId: string): Promise<any>;
      sendFile(peerId: string, filePath: string, opts?: { kind?: 'voice'; secs?: number }): Promise<any>;
      /** 用系统默认关联程序打开文件（主进程白名单校验） */
      openPath(p: string): Promise<{ success: boolean; error?: string }>;
      /** 媒体文件另存为 */
      saveFileAs(p: string): Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>;
      /** 断点续传快照（持久化传输记录） */
      getTransfers(): Promise<FileProgress[]>;
      selectFiles(): Promise<string[]>;
      getPathForFile(file: File): string;
      respondFriendRequest(id: string, accepted: boolean, key?: string): Promise<{ success: boolean; error?: string }>;
      openDownloads(): Promise<any>;
      getCacheInfo(): Promise<{ path: string; size: number }>;
      clearCache(): Promise<{ success: boolean; path?: string; size?: number; error?: string }>;
      onContacts(cb: (list: Contact[]) => void): void;
      onChat(cb: (msg: ChatMessage) => void): void;
      onChatStatus(cb: (s: { peer: string; id: string; status: MsgStatus }) => void): void;
      onFriendRequest(cb: (req: FriendRequest) => void): void;
      onFriendAccept(cb: (info: { id: string; name: string }) => void): void;
      onFriendDeny(cb: (info: { id: string; name: string }) => void): void;
      onFileProgress(cb: (p: FileProgress) => void): void;
      onSecWarn(cb: (w: any) => void): void;
      removeAllListeners(channel: string): void;
      windowAction(action: 'close' | 'minimize' | 'maximize' | 'toggle-always-on-top'): Promise<{ success: boolean; alwaysOnTop?: boolean }>;
      setIgnoreMouse(ignore: boolean): Promise<{ success: boolean }>;
      onWindowState(cb: (maximized: boolean) => void): void;
      getRuntimeInfo(): Promise<any>;
      getNetworkInfo(): Promise<NetworkInfo>;
      getAmbientInfo(): Promise<AmbientInfo>;
      copyText(text: string): Promise<{ success: boolean }>;
      getLoginItem(): Promise<boolean>;
      getSettings(): Promise<any>;
      setSettings(s: any): Promise<any>;
      getCryptoInfo(): Promise<{ strength: EncryptionStrength; hasCustomKey: boolean }>;
      setEncryption(strength: EncryptionStrength, password: string | null, oldPassword?: string): Promise<{ success: boolean; error?: string; settings?: any }>;
      setContactEnc(id: string, strength: EncryptionStrength): Promise<{ success: boolean }>;
      setSelfProfile(name: string, avatar: string): Promise<any>;
      pickAvatar(): Promise<string>;
      setThemeStyle(style: 'windows' | 'macos'): Promise<{ success: boolean }>;
      setWindowControls(mode: 'mac' | 'win'): Promise<{ success: boolean }>;
      setWindowOpacity(opacity: number): Promise<{ success: boolean; opacity?: number }>;
      /** 界面模式与更新信息（含一次性提示 notice：simple / full / missing） */
      getModeInfo(): Promise<{
        version: string;
        isPortable: boolean;
        simpleMode: boolean;
        fullUiReady: boolean;
        notice: string;
        update: any;
        needModeChoice?: boolean;
        restoringFull?: boolean;
        restoreError?: string;
      }>;
      setMode(simple: boolean): Promise<{ success: boolean; restarting?: boolean; canceled?: boolean; error?: string }>;
      chooseStartMode(simple: boolean): Promise<{ success: boolean; restarting?: boolean; canceled?: boolean; error?: string }>;
      retryRestoreFull(): Promise<{ success: boolean; error?: string }>;
      cancelModeDownload(): Promise<{ success: boolean }>;
      clearFullUiCache(): Promise<{ success: boolean; error?: string }>;
      locateGeo(simple?: boolean): Promise<{ success: boolean; error?: string; geo?: { lat: number; lon: number; label: string }; sun?: { sunrise: string; sunset: string }; schedule?: any }>;
      repairApp(): Promise<{ success: boolean; canceled?: boolean; error?: string }>;
      savePreview(id: string, dataUrl: string): Promise<{ success: boolean; path?: string }>;
      onRepairProgress(cb: (p: { percent: number }) => void): void;
      onRestoreError(cb: (msg: string) => void): void;
      checkUpdate(): Promise<any>;
      downloadUpdate(): Promise<{ success?: boolean; ok?: boolean; canceled?: boolean; error?: string }>;
      cancelDownload(): Promise<{ success: boolean }>;
      openExternal(url: string): Promise<boolean>;
      onUpdate(cb: (info: any) => void): void;
      onUpdateProgress(cb: (p: { received: number; total: number; percent: number }) => void): void;
      onModeProgress(cb: (p: { received: number; total: number; percent: number }) => void): void;
      /** 语音：录好的 WAV 存缓存，返回路径 */
      saveVoice(peerId: string, b64: string, name: string): Promise<{ success: boolean; path?: string; size?: number; error?: string }>;
    };
  }
}
