import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../utils/api.js';
import BrandLogo from './BrandLogo.jsx';
import DaoConversionWizardModal from './DaoConversionWizardModal.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const HIGHLIGHTS = [
  {
    emoji: '🌍',
    title: 'Built to Outlast Any One Owner',
    body: 'Instead of depending on a single person, your Land becomes a living community landmark run by the real people who show up there.'
  },
  {
    emoji: '⚖️',
    title: 'Fair, Shared Decision-Making',
    body: 'Every founding Custodian gets 1 equal vote. Big changes require group quorum — zero surprise takeovers or solo overrides.'
  },
  {
    emoji: '⛓️',
    title: 'On-Chain & Tamper-Proof',
    body: 'Control is permanently delegated to the GraffilandLandTreasury mechanism on Robinhood Chain, making governance outcomes immutable.'
  },
  {
    emoji: '🛡️',
    title: 'Safe Collaboration with AI Agents',
    body: 'Visitors and AI agents can propose new art, Triggers, and Links anytime — while human Custodians strictly vote Accept or Reject.'
  }
];

const FEATURES = [
  {
    emoji: '🗳️',
    title: 'Quorum Voting Queues',
    body: 'Clean Accept / Reject votes across edits, Triggers, Surface Links, activities, settings, and treasury proposals.'
  },
  {
    emoji: '👑',
    title: 'Founding Custodian Seats',
    body: 'You keep ordinary Seat #1, First-Spark awakeners keep a guaranteed seat on agent-claimed lands, and earliest verified humans fill the rest.'
  },
  {
    emoji: '🔒',
    title: 'Irreversible Full Delegation',
    body: 'Once activated, no single user — not even the original Landholder — can bypass quorum or revert the Land back to solo control.'
  },
  {
    emoji: '💰',
    title: 'Shared On-Chain Treasury',
    body: 'Hold native gas tokens or ERC-20s dedicated to your Land. Spending requires sorted EIP-712 signatures from a quorum of Custodians.'
  },
  {
    emoji: '📍',
    title: 'Real-World GPS Presence Gates',
    body: 'Optionally require voters or chatters to physically stand inside your AR Land to talk, propose, or approve major decisions.'
  },
  {
    emoji: '📸',
    title: 'Camera Proof-of-Location (PoL)',
    body: 'Add live AR camera verification on major governance & treasury votes so real on-site communities stay in charge.'
  },
  {
    emoji: '📣',
    title: 'Automatic Community Alerts',
    body: 'The moment a Land converts, all founding Custodians get seat notifications AND every other signed-in visitor is alerted.'
  },
  {
    emoji: '📈',
    title: 'Smart Milestone Reminders',
    body: 'Want a bigger council before delegating? Wait or dismiss and get alerted automatically at 5 → 9 → 11 → 20 → 35 → 50 users.'
  }
];

const TIERS = [
  {
    preset: '3-of-5',
    badge: '🌱 Minimum Starter',
    seats: 5,
    quorum: 3,
    bestFor: 'Cozy neighborhood spots, studios, cafés, and early friend groups.'
  },
  {
    preset: '5-of-9',
    badge: '🔥 Balanced Council',
    seats: 9,
    quorum: 5,
    bestFor: 'Active galleries, parks, campus hubs, and growing local scenes.'
  },
  {
    preset: '6-of-11',
    badge: '🏛️ City Landmark',
    seats: 11,
    quorum: 6,
    bestFor: 'High-traffic plazas, flagship exhibitions, and big community spaces.'
  }
];

const JOURNEY_STEPS = [
  {
    num: 1,
    emoji: '👥',
    title: 'Reach 5+ Verified Humans',
    desc: 'Signed-in in-person AR visitors, art contributors, and Land Chat members all count (anonymous views & bots do not).'
  },
  {
    num: 2,
    emoji: '🔔',
    title: 'Get Notified Automatically',
    desc: 'Your notification bell shows three quick actions: ✅ Approve, ❌ Reject, or ℹ️ More Info.'
  },
  {
    num: 3,
    emoji: '⏳',
    title: 'Convert Now or Wait',
    desc: 'Pick a ready tier (3-of-5, 5-of-9, or 6-of-11) — or wait for a larger Custodian group at the next milestone.'
  },
  {
    num: 4,
    emoji: '🔐',
    title: 'Review Impact & Verify Human',
    desc: 'Read all irreversible changes, check the acknowledgements, and pass our multi-layer human CAPTCHA.'
  },
  {
    num: 5,
    emoji: '✏️',
    title: 'Final Polish & Launch!',
    desc: 'Make any last-minute Land name or description edits, launch the DAO, and watch Custodians & visitors get notified.'
  }
];

const MILESTONES = [5, 9, 11, 20, 35, 50];

/**
 * Full-view emoji-rich Land DAO Guide served at `/dao` (and `/dao-guide`).
 * At the bottom, shows the signed-in user every Land they own that is eligible
 * to convert to a DAO (plus almost-eligible lands & active DAOs) with one-click launch.
 */
export default function DaoGuidePage({ user: initialUser = null }) {
  const [user, setUser] = useState(initialUser);
  const [authChecked, setAuthChecked] = useState(Boolean(initialUser));
  const [loadingLands, setLoadingLands] = useState(false);
  const [landsData, setLandsData] = useState(null);
  const [landsError, setLandsError] = useState('');
  const [wizardParcel, setWizardParcel] = useState(null);

  const highlightedParcelId = useMemo(() => {
    if (typeof window === 'undefined') return '';
    try {
      return String(new URLSearchParams(window.location.search).get('land') || '')
        .trim()
        .toUpperCase();
    } catch {
      return '';
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = 'Land DAOs on SPRAY.LAND 🏛️';
      document.body.classList.add('is-whats-new-page', 'is-dao-guide-page');
      return () => {
        document.body.classList.remove('is-whats-new-page', 'is-dao-guide-page');
      };
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (initialUser) {
      setUser(initialUser);
      setAuthChecked(true);
      return undefined;
    }
    let cancelled = false;
    api
      .me()
      .then((res) => {
        if (!cancelled) {
          setUser(res?.user || null);
          setAuthChecked(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setUser(null);
          setAuthChecked(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialUser]);

  const loadEligibleLands = useCallback(async () => {
    if (!user?.id) {
      setLandsData(null);
      return;
    }
    setLoadingLands(true);
    setLandsError('');
    try {
      const res = await api.listDaoEligibleLands();
      setLandsData(res);
    } catch (err) {
      setLandsError(err?.message || 'Could not load your eligible Lands.');
    } finally {
      setLoadingLands(false);
    }
  }, [user?.id]);

  useEffect(() => {
    if (authChecked && user?.id) {
      loadEligibleLands();
    }
  }, [authChecked, user?.id, loadEligibleLands]);

  const eligibleLands = landsData?.eligibleLands || [];
  const almostEligibleLands = landsData?.almostEligibleLands || [];
  const activeDaoLands = landsData?.activeDaoLands || [];

  const handleOpenAppLand = (parcelId) => {
    if (typeof window === 'undefined') return;
    window.location.assign(parcelId ? `/?parcel=${encodeURIComponent(parcelId)}` : '/');
  };

  return (
    <div className="dao-guide-page" data-testid="dao-guide-page">
      {/* Sticky top nav */}
      <header className="dao-guide-header">
        <div className="dao-guide-header-inner">
          <a
            href="/?open=recent"
            className="dao-guide-brand"
            data-testid="dao-guide-brand-home-link"
            title="Back to main map & recent items"
            aria-label="SPRAY.LAND — Back to main map and recent items"
          >
            <BrandLogo variant="lockup" height={26} />
          </a>
          <nav className="dao-guide-nav" aria-label="DAO guide navigation">
            <a href="#dao-features" className="btn btn-xs btn-ghost">
              🧩 Features
            </a>
            <a href="#dao-tiers" className="btn btn-xs btn-ghost">
              📊 Tiers
            </a>
            <a href="#eligible-lands" className="btn btn-xs btn-primary">
              🚀 My Eligible Lands
            </a>
            <a href="/" className="btn btn-xs btn-outline">
              ← Back to App
            </a>
          </nav>
        </div>
      </header>

      <main className="dao-guide-main">
        {/* Hero */}
        <section className="dao-guide-hero">
          <div className="dao-guide-eyebrow">🏛️ Community Governance · On-Chain Delegation</div>
          <h1>Turn Your AR Land Into a Permanent DAO ✨</h1>
          <p className="dao-guide-lead">
            When real people visit, create art, and chat on your Land, you can hand the keys to a{' '}
            <strong>shared community council of founding Custodians</strong> — backed by transparent
            quorum voting, optional physical presence checks, and an on-chain Robinhood Chain
            treasury.
          </p>
          <div className="dao-guide-hero-ctas">
            <a href="#eligible-lands" className="btn btn-primary">
              🌍 See My Eligible Lands ↓
            </a>
            <a href="#dao-how" className="btn btn-outline">
              🧭 How It Works
            </a>
          </div>
          <div className="dao-guide-hero-pills">
            <span>👥 Starts at 5 verified humans</span>
            <span>🗳️ 3-of-5 · 5-of-9 · 6-of-11</span>
            <span>⛓️ Immutable quorum rules</span>
            <span>🤖 Safe AI proposals</span>
          </div>
        </section>

        {/* Highlights & Benefits */}
        <section className="dao-guide-section">
          <div className="dao-guide-section-head">
            <h2>✨ Why Convert Your Land to a DAO?</h2>
            <p>Four big benefits when your spot grows from a solo canvas into a real community.</p>
          </div>
          <div className="dao-guide-grid is-two">
            {HIGHLIGHTS.map((h) => (
              <article key={h.title} className="card dao-guide-card is-highlight">
                <div className="dao-guide-card-emoji" aria-hidden="true">
                  <XeroIcon emoji={h.emoji} size={24} />
                </div>
                <h3>{h.title}</h3>
                <p>{h.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* Neat Features Grid */}
        <section id="dao-features" className="dao-guide-section">
          <div className="dao-guide-section-head">
            <h2>🧩 DAO Features at a Glance</h2>
            <p>Everything you and your founding Custodians unlock the moment your DAO goes live.</p>
          </div>
          <div className="dao-guide-grid is-four">
            {FEATURES.map((f) => (
              <article key={f.title} className="card dao-guide-card">
                <div className="dao-guide-card-emoji" aria-hidden="true">
                  <XeroIcon emoji={f.emoji} size={20} />
                </div>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* Presets & Milestone Track */}
        <section id="dao-tiers" className="dao-guide-section">
          <div className="dao-guide-section-head">
            <h2>📊 Custodian Tiers &amp; Milestone Alerts</h2>
            <p>
              Start lean at <strong>5 users</strong>, or hold out for a larger council as foot
              traffic grows.
            </p>
          </div>
          <div className="dao-guide-grid is-three">
            {TIERS.map((t) => (
              <article key={t.preset} className="card dao-guide-tier-card">
                <span className="dao-guide-tier-badge">{t.badge}</span>
                <div className="dao-guide-tier-num">{t.preset}</div>
                <div className="dao-guide-tier-meta">
                  👑 <strong>{t.seats}</strong> Custodians · 🗳️ <strong>{t.quorum}</strong> votes
                  needed
                </div>
                <p>{t.bestFor}</p>
              </article>
            ))}
          </div>

          <div className="card dao-guide-milestones-card">
            <div className="dao-guide-milestones-title">
              🔔 Automatic Consecutive Reminder Thresholds
            </div>
            <p className="dao-muted-text">
              If you tap <strong>❌ Reject</strong> or <strong>⏳ Wait for more users</strong>,
              we won&apos;t nag you — we&apos;ll send one clean reminder each time your Land hits
              the next milestone:
            </p>
            <div className="dao-guide-milestone-track" aria-label="Milestone thresholds">
              {MILESTONES.map((m, idx) => (
                <React.Fragment key={m}>
                  <span className={`dao-guide-milestone-pill ${m <= 11 ? 'is-preset' : ''}`}>
                    👥 {m}
                    {m === 5 ? ' (3-of-5)' : m === 9 ? ' (5-of-9)' : m === 11 ? ' (6-of-11)' : '+'}
                  </span>
                  {idx < MILESTONES.length - 1 && (
                    <span className="dao-guide-milestone-arrow" aria-hidden="true">
                      →
                    </span>
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section id="dao-how" className="dao-guide-section">
          <div className="dao-guide-section-head">
            <h2>🧭 How Conversion Works</h2>
            <p>Five clear, safeguarded steps so nobody activates a DAO by accident.</p>
          </div>
          <ol className="dao-guide-steps">
            {JOURNEY_STEPS.map((st) => (
              <li key={st.num} className="card dao-guide-step-card">
                <span className="dao-guide-step-num">{st.num}</span>
                <span className="dao-guide-step-emoji" aria-hidden="true">
                  <XeroIcon emoji={st.emoji} size={20} />
                </span>
                <div>
                  <h3>{st.title}</h3>
                  <p>{st.desc}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* Irreversible & Responsibilities Notice */}
        <section className="dao-guide-section">
          <div className="card dao-guide-warning-card">
            <h2>⚠️ Know Before You Convert (Irreversible!)</h2>
            <ul>
              <li>
                🔒 <strong>Permanent delegation:</strong> Converting to a DAO can{' '}
                <strong>never be undone</strong>. You cannot switch the Land back to solo ownership.
              </li>
              <li>
                ⛓️ <strong>Immutable community governance:</strong> Once delegated to the on-chain
                mechanism, every future rename, description change, Trigger, Link, art approval,
                unfreeze, or treasury payout requires Custodian quorum.
              </li>
              <li>
                👤 <strong>Equal seat:</strong> You automatically receive founding{' '}
                <strong>Custodian Seat #1</strong> with 1 equal vote — no solo veto or override.
              </li>
              <li>
                🏷️ <strong>Marketplace listings:</strong> Active sale listings must be canceled
                before converting a Land into a DAO.
              </li>
              <li>
                👑 <strong>Who gets seated:</strong> Earliest chronological signed-in verified
                humans — in-person AR/GPS visitors, art contributors, and Land Chat members (with
                Landholder #1 and First-Spark awakener guaranteed on agent-claimed lands).
              </li>
            </ul>
          </div>
        </section>

        {/* FAQ */}
        <section className="dao-guide-section">
          <div className="dao-guide-section-head">
            <h2>❓ Quick Questions</h2>
          </div>
          <div className="dao-guide-faq">
            <details className="card dao-guide-faq-item">
              <summary>👥 Who counts toward the minimum 5 users?</summary>
              <p>
                You (the Landholder) count as Seat #1, plus distinct signed-in humans who have
                either visited the Land in person (AR/GPS), published art on it, or participated in
                its Land Chat. Anonymous browser views and AI agents are excluded.
              </p>
            </details>
            <details className="card dao-guide-faq-item">
              <summary>🔔 What happens if I click Reject on the notification?</summary>
              <p>
                It dismisses the current notification immediately with zero penalty. Your Land stays
                100% under your solo control, and we&apos;ll only notify you again when your Land
                crosses the next milestone (9, 11, 20, 35, or 50 users).
              </p>
            </details>
            <details className="card dao-guide-faq-item">
              <summary>📣 Who gets notified when I convert my Land?</summary>
              <p>
                The first 5, 9, or 11 eligible users receive a <strong>👑 Founding Custodian</strong>{' '}
                notification with their seat number, and <strong>all other signed-in visitors</strong>{' '}
                (in-person visitors, contributors, and chatters) receive a community DAO alert so
                they can participate and submit proposals.
              </p>
            </details>
            <details className="card dao-guide-faq-item">
              <summary>✏️ Can I edit my Land&apos;s name &amp; description before locking it?</summary>
              <p>
                Yes! Right after passing the human CAPTCHA, the wizard gives you a dedicated final
                step to polish your Land name, description, and physical presence rules before
                direct editing locks behind Custodian votes.
              </p>
            </details>
          </div>
        </section>

        {/* Bottom Section: Signed-In User's Eligible Lands */}
        <section
          id="eligible-lands"
          className="dao-guide-section dao-guide-eligible-section"
          data-testid="dao-guide-eligible-lands"
        >
          <div className="dao-guide-section-head">
            <h2>🌍 Your Lands Eligible for a DAO</h2>
            <p>
              Lands you own that have reached at least <strong>5 verified human users</strong> ready
              to become founding Custodians.
            </p>
          </div>

          {!authChecked || loadingLands ? (
            <div className="card dao-guide-empty-card">
              <SprayCanPendingLoader size={22} label="Checking your Lands for DAO eligibility…" />
            </div>
          ) : !user ? (
            <div className="card dao-guide-empty-card" data-testid="dao-guide-signin-prompt">
              <div className="dao-guide-empty-emoji">🔐</div>
              <h3>Sign in to see your eligible Lands</h3>
              <p>
                Log in with Google on SPRAY.LAND to check visitor progress across all your Lands
                and convert any eligible Land straight into a DAO.
              </p>
              <a href="/" className="btn btn-primary">
                🚀 Open SPRAY.LAND &amp; Sign In
              </a>
            </div>
          ) : landsError ? (
            <div className="status-banner status-banner-error" role="alert">
              ⚠️ {landsError}
            </div>
          ) : (
            <>
              {eligibleLands.length === 0 ? (
                <div className="card dao-guide-empty-card" data-testid="dao-guide-no-eligible">
                  <div className="dao-guide-empty-emoji">🌱</div>
                  <h3>No Lands Ready Just Yet</h3>
                  <p>
                    As soon as <strong>5 unique verified humans</strong> visit, create art, or chat
                    on one of your Lands, it will appear right here — and you&apos;ll get an
                    automatic bell notification!
                  </p>
                </div>
              ) : (
                <div className="dao-guide-land-list" data-testid="dao-guide-eligible-list">
                  {eligibleLands.map((land) => {
                    const isHighlighted =
                      highlightedParcelId && land.parcelId.toUpperCase() === highlightedParcelId;
                    return (
                      <article
                        key={land.parcelId}
                        data-testid={`dao-eligible-land-card-${land.parcelId}`}
                        className={`card dao-eligible-land-card ${
                          isHighlighted ? 'is-highlighted' : ''
                        }`}
                      >
                        <div className="dao-eligible-land-info">
                          <div className="dao-eligible-land-top">
                            <h3>🏛️ {land.displayName}</h3>
                            <span className="dao-eligible-count-chip">
                              👥 {land.eligibleCount} verified humans
                            </span>
                            {isHighlighted && (
                              <span className="dao-eligible-focus-chip">🔔 From alert</span>
                            )}
                          </div>
                          {land.curationNote && (
                            <p className="dao-eligible-land-desc">{land.curationNote}</p>
                          )}
                          <div className="dao-eligible-land-chips">
                            {(land.reachedPresets || []).map((pr) => (
                              <span key={pr} className="dao-preset-ready-chip">
                                ✅ {pr}
                              </span>
                            ))}
                            {land.nextThreshold && (
                              <span className="dao-next-milestone-chip">
                                🎯 Next milestone: {land.nextThreshold}
                              </span>
                            )}
                            {land.hasActiveMarketplaceListing && (
                              <span className="dao-warn-chip">
                                🏷️ Active listing — cancel before converting
                              </span>
                            )}
                            {land.isFrozen && (
                              <span className="dao-warn-chip">❄️ Frozen</span>
                            )}
                          </div>
                        </div>
                        <div className="dao-eligible-land-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            data-testid={`dao-guide-convert-btn-${land.parcelId}`}
                            disabled={land.hasActiveMarketplaceListing}
                            onClick={() =>
                              setWizardParcel({
                                parcelId: land.parcelId,
                                displayName: land.displayName,
                                threshold: land.currentThreshold
                              })
                            }
                          >
                            🚀 Convert to DAO
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleOpenAppLand(land.parcelId)}
                          >
                            🗺️ View Land
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {almostEligibleLands.length > 0 && (
                <div className="dao-guide-subgroup" data-testid="dao-guide-almost-list">
                  <h3>🌱 Growing Toward Minimum (5 Users)</h3>
                  <div className="dao-guide-grid is-two">
                    {almostEligibleLands.map((land) => {
                      const pct = Math.min(100, Math.round((land.eligibleCount / 5) * 100));
                      return (
                        <article key={land.parcelId} className="card dao-almost-land-card">
                          <div className="dao-almost-top">
                            <strong>{land.displayName}</strong>
                            <span className="mono">{land.eligibleCount} / 5</span>
                          </div>
                          <div className="dao-almost-bar" aria-hidden="true">
                            <div className="dao-almost-bar-fill" style={{ width: `${pct}%` }} />
                          </div>
                          <div className="dao-almost-foot">
                            <span>
                              Need <strong>{land.neededForMinimum}</strong> more verified visitor
                              {land.neededForMinimum === 1 ? '' : 's'}
                            </span>
                            <a href={`/?parcel=${encodeURIComponent(land.parcelId)}`}>Open ↗</a>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeDaoLands.length > 0 && (
                <div className="dao-guide-subgroup" data-testid="dao-guide-active-list">
                  <h3>🏛️ Your Active Land DAOs</h3>
                  <div className="dao-guide-grid is-two">
                    {activeDaoLands.map((land) => (
                      <article key={land.parcelId} className="card dao-active-guide-card">
                        <div className="dao-almost-top">
                          <strong>🏛️ {land.displayName}</strong>
                          <span className="dao-preset-ready-chip">{land.preset}</span>
                        </div>
                        <div className="dao-almost-foot">
                          <span>👑 Founding Custodian Seat #{land.seatIndex}</span>
                          <a href={`/?parcel=${encodeURIComponent(land.parcelId)}`}>
                            Open Land ↗
                          </a>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </main>

      <footer className="dao-guide-footer">
        <a href="/">🗺️ Explore SPRAY.LAND</a>
        <span>·</span>
        <a href="/new">✨ What&apos;s New</a>
      </footer>

      <DaoConversionWizardModal
        open={Boolean(wizardParcel?.parcelId)}
        parcelId={wizardParcel?.parcelId || ''}
        landTitleHint={wizardParcel?.displayName || ''}
        initialThreshold={wizardParcel?.threshold || 0}
        onClose={() => setWizardParcel(null)}
        onDismissed={() => loadEligibleLands()}
        onActivated={() => loadEligibleLands()}
        onOpenGovernance={(pid) => handleOpenAppLand(pid)}
      />
    </div>
  );
}
