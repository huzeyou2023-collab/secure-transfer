import { ipcMain, dialog, BrowserWindow } from 'electron';
import type { AiService } from './ai-service';

export function registerAiIpc(ai: AiService): void {
  const safe = (fn: (...a: any[]) => any) => async (...a: any[]) => {
    try { return await fn(...a); } catch (e: any) { return { success: false, error: e?.message || '操作失败' }; }
  };

  ipcMain.handle('ai:get-config', () => ai.getConfig());
  ipcMain.handle('ai:save-config', safe((_e, patch: any) => ai.saveConfig(patch || {})));
  ipcMain.handle('ai:clear-key', () => ai.clearKey());
  ipcMain.handle('ai:remove-ai', () => ai.removeAiAndConfig());
  ipcMain.handle('ai:get-state', () => ai.getState());
  ipcMain.handle('ai:send', (_e, text: string, model?: string) => ai.sendUserMessage(text, model));
  ipcMain.handle('ai:stop', () => { ai.stop(); return { success: true }; });
  ipcMain.handle('ai:clear-history', () => { ai.clearHistory(); return { success: true }; });
  ipcMain.handle('ai:switch-model', (_e, model: string) => ai.switchModel(model));
  ipcMain.handle('ai:open-window', () => { ai.emit('open-window'); return { success: true }; });
  ipcMain.handle('ai:upgrade-control', (_e, action: 'pause' | 'resume' | 'cancel') => ai.controlUpgrade(action));

  // 兼容旧接口
  ipcMain.handle('ai:list-models', safe((_e, draft) => ai.listModels(draft)));
  ipcMain.handle('ai:test', safe((_e, draft) => ai.testConnection(draft)));
  ipcMain.handle('ai:quota', safe((_e, draft) => ai.getQuota(draft)));
  ipcMain.handle('ai:resolve-workspace', () => ai.resolveWorkspaceDir());
  ipcMain.handle('ai:chat', safe((_e, input: any) => ai.chat(input || {})));
  ipcMain.handle('ai:cancel', () => { ai.stop(); return { success: true }; });

  ipcMain.handle('ai:list-schedules', () => ai.scheduler.all());
  ipcMain.handle('ai:create-schedule', safe((_e, input: any) => ai.scheduler.create(input || {})));
  ipcMain.handle('ai:delete-schedule', (_e, id: string) => ({ success: ai.scheduler.remove(String(id || '')) }));
  ipcMain.handle('ai:run-schedule', safe((_e, id: string) => ai.scheduler.runNow(String(id || ''))));

  ipcMain.handle('ai:pick-workspace', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) || undefined;
    const r = await dialog.showOpenDialog(win!, {
      title: '选择安全传输源码目录', properties: ['openDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return { success: false, canceled: true };
    return { success: true, path: r.filePaths[0] };
  });
}
