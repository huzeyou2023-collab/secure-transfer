import React, { useEffect, useState } from 'react';
import type { FriendRequest } from '../types';
import { getInitials, getAvatarGradient } from '../services/device';

interface Props {
  open: boolean;
  requests: FriendRequest[];
  onRespond: (id: string, accepted: boolean, key?: string) => Promise<{ success?: boolean; error?: string } | void> | void;
  onClose: () => void;
}

/** 好友申请列表：同意后双方才互为好友并建立连接；带密钥的申请需输入相同密钥才能同意 */
export const FriendRequestModal: React.FC<Props> = ({ open, requests, onRespond, onClose }) => {
  const [busy, setBusy] = useState('');
  const [keyFor, setKeyFor] = useState<FriendRequest | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [keyVisible, setKeyVisible] = useState(false);
  const [keyErr, setKeyErr] = useState('');

  useEffect(() => {
    if (!open) {
      setKeyFor(null);
      setKeyInput('');
      setKeyVisible(false);
      setKeyErr('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) { if (keyFor) { setKeyFor(null); setKeyErr(''); } else onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, keyFor, onClose]);

  if (!open) return null;

  const respond = async (id: string, accepted: boolean, key?: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(id);
    setKeyErr('');
    try {
      const r = await onRespond(id, accepted, key);
      if (r && r.success === false) {
        setKeyErr(r.error || '操作失败');
        return false;
      }
      if (accepted) {
        setKeyFor(null);
        setKeyInput('');
        setKeyVisible(false);
      }
      return true;
    } catch (e: any) {
      setKeyErr(e?.message || '操作失败');
      return false;
    } finally {
      setBusy('');
    }
  };

  const confirmKey = async () => {
    if (!keyFor) return;
    if (!keyInput.trim()) { setKeyErr('请输入对方设置的连接密钥'); return; }
    await respond(keyFor.id, true, keyInput);
  };

  return (
    <div className="modal-mask" onClick={() => {
      if (busy) return;
      if (keyFor) { setKeyFor(null); setKeyErr(''); } else onClose();
    }} role="dialog" aria-modal="true">
      <div className="modal-card friend-req-modal" onClick={(e) => e.stopPropagation()}>
        {keyFor ? (
          <>
            <div className="modal-title">输入连接密钥</div>
            <div className="modal-desc">「{keyFor.name}」的好友申请设置了连接密钥，请输入与对方相同的密钥后才能同意并建立连接。</div>
            <div className="modal-field">
              <label htmlFor="fr-key">连接密钥</label>
              <div className="key-input-row">
                <input
                  id="fr-key"
                  className="form-control"
                  type={keyVisible ? 'text' : 'password'}
                  value={keyInput}
                  autoFocus
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="输入对方设置的连接密钥"
                  onChange={(e) => setKeyInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void confirmKey(); } }}
                />
                <button className="btn btn-sm glass-btn key-eye" type="button" onClick={() => setKeyVisible((v) => !v)} title={keyVisible ? '隐藏' : '显示'}>
                  {keyVisible ? '隐藏' : '显示'}
                </button>
              </div>
            </div>
            {keyErr && <div className="modal-err">{keyErr}</div>}
            <div className="modal-actions">
              <button className="btn glass-btn" onClick={() => { setKeyFor(null); setKeyErr(''); }} disabled={!!busy}>取消</button>
              <button className="btn btn-primary" onClick={() => void confirmKey()} disabled={!!busy}>
                {busy ? '验证中…' : '同意并连接'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="modal-title">好友申请</div>
            <div className="modal-desc">对方同意申请后才会建立连接；好友之间收发文件不再二次确认。</div>

            {requests.length === 0 ? (
              <div className="req-empty">暂无好友申请</div>
            ) : (
              <div className="req-list">
                {requests.map((r) => (
                  <div className="req-item" key={r.id}>
                    <div
                      className="avatar"
                      style={r.avatar
                        ? { backgroundImage: `url("${r.avatar}"), ${getAvatarGradient(r.name)}`, backgroundSize: 'cover', backgroundPosition: 'center' }
                        : { background: getAvatarGradient(r.name) }}
                    >
                      {r.avatar ? null : getInitials(r.name)}
                    </div>
                    <div className="req-info">
                      <div className="req-name">{r.name}</div>
                      <div className="req-addr mono">{r.host || '未知地址'}{r.port ? `:${r.port}` : ''}</div>
                      {r.keyRequired && <div className="req-addr">需要连接密钥</div>}
                    </div>
                    <div className="req-actions">
                      <button
                        className="btn btn-outline-secondary btn-sm"
                        disabled={busy === r.id}
                        onClick={() => void respond(r.id, false)}
                      >拒绝</button>
                      <button
                        className="btn btn-primary btn-sm ms-2"
                        disabled={busy === r.id}
                        onClick={() => {
                          if (r.keyRequired) {
                            setKeyFor(r);
                            setKeyInput('');
                            setKeyVisible(false);
                            setKeyErr('');
                          } else {
                            void respond(r.id, true);
                          }
                        }}
                      >同意</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {keyErr && <div className="modal-err">{keyErr}</div>}
            <div className="modal-actions">
              <button className="btn glass-btn" onClick={onClose} disabled={!!busy}>关闭</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};