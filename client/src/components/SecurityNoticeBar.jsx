import React, { useEffect, useState } from 'react';
import { subscribeSecurityNotices, useActionCooldown } from '../utils/abusePow.js';
import XeroIcon from './XeroIcon.jsx';

export default function SecurityNoticeBar() {
  const [powMessage, setPowMessage] = useState('');
  const globalCooldown = useActionCooldown('global');

  useEffect(() => {
    return subscribeSecurityNotices((notice) => {
      if (notice?.kind === 'pow_start') {
        setPowMessage(notice.message || 'Completing quick security check…');
      } else if (notice?.kind === 'pow_done') {
        setPowMessage('');
      }
    });
  }, []);

  if (!powMessage && !globalCooldown.active) return null;

  return (
    <div
      data-testid="security-notice-bar"
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        top: 'max(14px, env(safe-area-inset-top, 14px))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 12000,
        maxWidth: 'min(92vw, 420px)',
        padding: '8px 14px',
        borderRadius: 999,
        background: 'rgba(11, 18, 34, 0.94)',
        border: powMessage
          ? '1px solid rgba(0, 245, 212, 0.55)'
          : '1px solid rgba(255, 209, 102, 0.65)',
        color: '#f3f6ff',
        fontSize: 12.5,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
        pointerEvents: 'none'
      }}
    >
      <XeroIcon emoji={powMessage ? '🛡️' : '⏳'} size={15} />
      <span>
        {powMessage
          ? powMessage
          : `Slow down — please wait ${globalCooldown.formatted}`}
      </span>
    </div>
  );
}
