import React, { useEffect, useState } from 'react';
import { api } from '../utils/api.js';

/**
 * Compact persistent Activity Badges shelf rendered inside ProfileModal (Round 2 locked decision).
 * Visible to the owner always and to visitors only when the profile is public.
 */
export default function ProfileActivityBadgesShelf({
  identifier = '',
  isOwner = false,
  isProfilePublic = true
}) {
  const [badges, setBadges] = useState([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!isOwner && !isProfilePublic) {
      setBadges([]);
      setLoaded(true);
      return undefined;
    }
    let cancelled = false;
    const req = isOwner
      ? api.listMyActivityBadges()
      : identifier
        ? api.listUserActivityBadges(identifier)
        : Promise.resolve({ badges: [] });
    req
      .then((res) => {
        if (!cancelled) {
          setBadges(Array.isArray(res?.badges) ? res.badges : []);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBadges([]);
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [identifier, isOwner, isProfilePublic]);

  if (!loaded) return null;
  if (badges.length === 0 && !isOwner) return null;

  return (
    <section
      data-testid="profile-activity-badges-shelf"
      aria-label="Activity badges"
      style={{
        marginTop: 10,
        padding: '10px 12px',
        borderRadius: 12,
        background: 'rgba(15, 23, 42, 0.55)',
        border: '1px solid rgba(148, 163, 184, 0.2)'
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: badges.length > 0 ? 8 : 0,
          fontSize: 12
        }}
      >
        <strong>🏅 Activity Badges ({badges.length})</strong>
        <a
          href="/play"
          style={{ fontSize: 11.5, color: '#00f5d4', textDecoration: 'none', fontWeight: 700 }}
        >
          Try /play demos ↗
        </a>
      </div>
      {badges.length === 0 ? (
        <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
          Complete live on-land Activities IRL to collect persistent badges here.
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {badges.map((b) => (
            <span
              key={b.id}
              title={`${b.landName || b.parcelId}${b.badgeDescription ? ` — ${b.badgeDescription}` : ''}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 9px',
                borderRadius: 999,
                fontSize: 11.5,
                fontWeight: 700,
                background: 'rgba(0, 245, 212, 0.12)',
                border: '1px solid rgba(0, 245, 212, 0.35)',
                color: '#ecfeff'
              }}
            >
              <span>🏅 {b.badgeLabel}</span>
              {b.awardCount > 1 && <span style={{ opacity: 0.85 }}>×{b.awardCount}</span>}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
