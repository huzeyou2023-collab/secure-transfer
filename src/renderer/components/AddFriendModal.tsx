import React, { useEffect, useMemo, useState } from 'react';
import type { EncryptionStrength } from '../types';
import { ENCRYPTION_STRENGTHS } from '../types';
import { Hint } from './Hint';
import { Icon } from './Icons';
import { GlassSelect } from './GlassSelect';

interface Props {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}

function strengthText(v?: EncryptionStrength): string {
  if (!v) return '';
  if (v === 64) return '64 位 · AES-128-GCM 兼容通道';
  return v <= 256 ? `${v} 位 · 单层 AES-${v}-GCM（AES-NI）` : `${v} 位 · ${v / 256} × AES-256-GCM 级联`;
}

/** 添加好友弹窗：ID → 端口 → 强度 → 可选连接密钥（双方共用的双向密钥） */
export const AddFriendModal: React.FC<Props> = ({ open, onClose, onAdded }) => {
  const [host, setHost] = useState('');
  const [port, setPort] = useState('42815');
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ text: string; ok?: boolean } | null>(null);
  const [crypto, setCrypto] = useState<{ strength?: EncryptionStrength }>({});
  const [strength, setStrength] = useState<EncryptionStrength>(256);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setBusy(false);
    (window as any).api.getCryptoInfo?.().then((c: any) => {
      setCrypto(c || {});
      if (c?.strength) setStrength(c.strength);
    }).catch(() => { /* 忽略 */ });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  const canSubmit = useMemo(() => host.trim().length > 0 && !busy, [host, busy]);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await window.api.addFriend(host.trim(), Number(port) || 42815, key.trim() || undefined, strength);
      if (r.success) {
        setHost('');
        setKey('');
        setPort('42815');
        // 申请已发送：绿色；失败才红色
        setErr(r.pending ? { text: '申请已发送，等待对方同意后即可建立连接', ok: true } : null);
        if (!r.pending) {
          onAdded();
          onClose();
        }
      } else {
        setErr({ text: r.error || '添加好友失败' });
      }
    } catch (e: any) {
      setErr({ text: e?.message || '添加好友失败' });
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  return (
    <div className="modal-mask" onClick={() => { if (!busy) onClose(); }} role="dialog" aria-modal="true">
      <div className="modal-card add-friend-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">添加好友</div>
        <div className="modal-desc">依次填写对方 ID、端口、强度与密钥；密钥为本次好友连接的可选共享密钥，设置后对方同意时必须输入相同密钥，留空则直接使用默认加密。</div>

        <div className="modal-field">
          <label htmlFor="af-host">ID</label>
          <input
            id="af-host"
            className="form-control"
            value={host}
            autoFocus
            spellCheck={false}
            placeholder="对方 ID 或 IP，例如 192.168.1.10"
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          />
        </div>

        <div className="modal-field">
          <label htmlFor="af-port">端口</label>
          <input
            id="af-port"
            className="form-control"
            value={port}
            inputMode="numeric"
            placeholder="42815"
            onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          />
        </div>

        <div className="modal-field">
          <label htmlFor="af-strength">加密强度（对方设置的值）</label>
          <div className="key-input-row">
            <GlassSelect
              id="af-strength"
              className="af-glass-select"
              ariaLabel="加密强度"
              value={strength}
              options={ENCRYPTION_STRENGTHS.map((s) => ({ value: s, label: strengthText(s) }))}
              onChange={(v) => setStrength(Number(v) as EncryptionStrength)}
            />
          </div>
        </div>

        <div className="modal-field">
          <label htmlFor="af-key">连接密钥（可选）</label>
          <div className="key-input-row key-input-wrap">
            <input
              id="af-key"
              className="form-control"
              type={showKey ? 'text' : 'password'}
              value={key}
              spellCheck={false}
              autoComplete="off"
              placeholder="可留空（双方一致即可）"
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
            />
            <button className="key-eye-inline" type="button" onClick={() => setShowKey((v) => !v)} title={showKey ? '隐藏密钥' : '显示密钥'} aria-label={showKey ? '隐藏密钥' : '显示密钥'}>
              <Icon name={showKey ? 'eye-off' : 'eye'} size={16} />
            </button>
          </div>
        </div>

        <Hint className="modal-hint" brief={<>双方密钥填一样即可；留空用默认加密（本机 {strengthText(crypto.strength)}）。</>} detailed={<>本机加密强度：{strengthText(crypto.strength)}。连接密钥按好友关系双向共用，双方必须一致才能连上；双方都留空则直接使用默认加密。</>} full={<>本机默认加密强度：{strengthText(crypto.strength)}。连接密钥按好友关系双向共用：你填写后，对方同意好友申请时必须输入相同密钥；对方发来的申请若带密钥，你同意时也要输入相同密钥。双方都留空则直接使用默认加密，无需额外设置。密钥只以哈希形式保存在本机用于校验，不会以明文上传给服务器。</>} />

        {err && <div className={`modal-err ${err.ok ? 'ok' : ''}`}>{err.text}</div>}

        <div className="modal-actions">
          <button className="btn glass-btn" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn btn-primary" onClick={submit} disabled={!canSubmit}>
            {busy ? '配对中…' : '添加好友'}
          </button>
        </div>
      </div>
    </div>
  );
};
