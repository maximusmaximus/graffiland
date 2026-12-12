import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PLAY_DEMO_SPECS,
  buildAgentDeployPrompt,
  parsePlayLocation
} from '../../../../shared/activityDemoSpecs.mjs';
import { getActivityTemplate } from '../../../../shared/activityTemplates.mjs';
import { getActivitySoundMuted, setActivitySoundMuted } from './playAudio.js';
import PlayDeployDrawer from './PlayDeployDrawer.jsx';
import {
  BlockCollectorDemo,
  CrossLandPortalHopDemo,
  HiddenSignalHuntDemo,
  NeighborhoodBuildJamDemo,
  SecretPhraseVaultDemo
} from './SimpleAndMediumDemos.jsx';
import {
  LandCircuitRunDemo,
  PhysicalKeyRelayDemo,
  TactileGravityPedestalDemo
} from './AdvancedCheckpointDemos.jsx';
import PlayGuideView from './PlayGuideView.jsx';
import './play.css';

function getPlayTelemetrySessionId() {
  try {
    const key = 'sprayland_play_telem_sid';
    let sid = window.sessionStorage.getItem(key);
    if (!sid) {
      sid = `play_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      window.sessionStorage.setItem(key, sid);
    }
    return sid;
  } catch {
    return 'play_anon';
  }
}

function sendPlayDemoTelemetry(action, slug = 'hub') {
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const payload = JSON.stringify({
      session_id: getPlayTelemetrySessionId(),
      app_version: 'play-1',
      events: [
        {
          event_name: 'play_demo_event',
          ts_ms: Date.now(),
          from_state: String(action || 'view').slice(0, 32),
          to_state: String(slug || 'hub').slice(0, 48),
          props: { action: String(action || 'view').slice(0, 32), slug: String(slug || 'hub').slice(0, 48) }
        }
      ]
    });
    fetch('/api/telemetry/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true
    }).catch(() => {});
  } catch {
    // non-fatal telemetry beacon
  }
}

const DIFF_ORDER = [
  { id: 'all', label: 'All 8 Demos' },
  { id: 'simple', label: 'Simple' },
  { id: 'medium', label: 'Medium' },
  { id: 'advanced', label: 'Advanced · Checkpoints' }
];

function renderInteractiveDemo(slug, { muted, resetTick, onOpenDeploy, spec }) {
  if (slug === 'hidden-signal-hunt') {
    return <HiddenSignalHuntDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'block-collector') {
    return <BlockCollectorDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'cross-land-portal-hop') {
    return <CrossLandPortalHopDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'secret-phrase-vault') {
    return <SecretPhraseVaultDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'neighborhood-build-jam') {
    return <NeighborhoodBuildJamDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'physical-key-relay') {
    return <PhysicalKeyRelayDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'tactile-gravity-pedestal') {
    return <TactileGravityPedestalDemo muted={muted} resetTick={resetTick} />;
  }
  if (slug === 'land-circuit-run') {
    return <LandCircuitRunDemo muted={muted} resetTick={resetTick} />;
  }
  return (
    <div className={`play-upcoming theme-${spec.theme}`} data-testid={`demo-preview-${spec.slug}`}>
      <div className="play-kicker">ADVANCED · SPATIAL CHECKPOINTS ENGINE (PR B · STACKED ON PR #299)</div>
      <h3>
        {spec.emoji} {spec.title}
      </h3>
      <p>{spec.ogDescription}</p>
      <div className="play-prim-row">
        {spec.primitives.map((p) => (
          <span key={p} className="play-chip">
            {p}
          </span>
        ))}
      </div>
      <div className="play-upcoming-notes">
        <span>✓ Canonical slug locked at <code>/play/{spec.slug}</code></span>
        <span>✓ Interactive walk/gate simulator activates with PR B (Primitive 2.7 Spatial Checkpoints)</span>
        <span>✓ Copy the MCP / Agent prompt below to inspect parameters now</span>
      </div>
      <div className="demo-action-row">
        <button type="button" className="play-btn primary" onClick={onOpenDeploy}>
          🤖 Inspect Agent / Deploy Drawer
        </button>
        <a className="play-btn ghost" href="/">
          🗺️ Explore Live Map
        </a>
      </div>
    </div>
  );
}

/**
 * Standalone public front-door route serving both:
 * - `/play` — Showcase hub listing all 8 SPRAY.LAND interactive activity demos (Simple → Advanced).
 * - `/play/<slug>` — Zero-login direct-slug interactive sandbox with Deploy to Land + Copy Agent Prompt.
 */
export default function PlayDemosPage({ user = null, onRequestSignIn = null }) {
  const [pathname, setPathname] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/play'
  );
  const [diffFilter, setDiffFilter] = useState('all');
  const [muted, setMuted] = useState(() => getActivitySoundMuted());
  const [resetTick, setResetTick] = useState(0);
  const [deploySpec, setDeploySpec] = useState(null);
  const [copiedSlug, setCopiedSlug] = useState('');

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname || '/play');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const route = useMemo(() => parsePlayLocation({ pathname }), [pathname]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = route.isGuide
      ? 'Activity & Custom Level Builder Guide — SPRAY.LAND'
      : route.spec
        ? `${route.spec.title} — Live Demo · SPRAY.LAND`
        : 'Play SPRAY.LAND — 8 Interactive Activity Demos';
    sendPlayDemoTelemetry(route.isGuide ? 'guide_view' : route.spec ? 'demo_view' : 'hub_view', route.slug || 'hub');
  }, [route.isGuide, route.spec, route.slug]);

  const navigate = useCallback((nextPath) => {
    if (typeof window !== 'undefined' && window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
    setResetTick(0);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const filteredSpecs = useMemo(() => {
    if (diffFilter === 'all') return PLAY_DEMO_SPECS;
    return PLAY_DEMO_SPECS.filter((s) => s.difficulty === diffFilter);
  }, [diffFilter]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setActivitySoundMuted(next);
  };

  const quickCopyAgentPrompt = async (spec) => {
    const def = getActivityTemplate(spec.templateId);
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://spray.land';
    const text = buildAgentDeployPrompt({ spec, definition: def, origin });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSlug(spec.slug);
      sendPlayDemoTelemetry('copy_agent_prompt', spec.slug);
      window.setTimeout(() => setCopiedSlug(''), 1800);
    } catch {
      setDeploySpec(spec);
      sendPlayDemoTelemetry('open_deploy_drawer', spec.slug);
    }
  };

  const currentIdx = route.spec ? PLAY_DEMO_SPECS.findIndex((s) => s.slug === route.spec.slug) : -1;
  const prevSpec = currentIdx > 0 ? PLAY_DEMO_SPECS[currentIdx - 1] : null;
  const nextSpec = currentIdx >= 0 && currentIdx < PLAY_DEMO_SPECS.length - 1 ? PLAY_DEMO_SPECS[currentIdx + 1] : null;

  return (
    <div className="play-shell">
      <header className="play-topbar">
        <div className="play-topbar-left">
          <a href="/" className="play-brand" aria-label="SPRAY.LAND home map">
            <span className="play-brand-dot" aria-hidden="true" />
            <strong>SPRAY.LAND</strong>
            <span className="play-brand-tag">/play</span>
          </a>
          {!route.isHub && (
            <button
              type="button"
              className="play-btn ghost sm"
              onClick={() => navigate('/play')}
            >
              ← All 8 Demos
            </button>
          )}
        </div>
        <div className="play-topbar-right">
          <a
            href="/play/guide"
            className={`play-btn sm ${route.isGuide ? 'primary' : 'ghost'}`}
            data-testid="play-nav-guide-btn"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                e.preventDefault();
                navigate('/play/guide');
              }
            }}
          >
            📖 Setup &amp; Agent Guide
          </a>
          <button
            type="button"
            className="play-btn ghost sm"
            onClick={toggleMute}
            aria-pressed={muted}
            title={muted ? 'Unmute demo audio chimes' : 'Mute demo audio chimes'}
          >
            {muted ? '🔇 Muted' : '🔊 Sound'}
          </button>
          <a href="/" className="play-btn ghost sm">
            🗺️ Open Map
          </a>
          {!user && onRequestSignIn && (
            <button type="button" className="play-btn primary sm" onClick={onRequestSignIn}>
              Sign In
            </button>
          )}
        </div>
      </header>

      <main className="play-main">
        {route.isHub ? (
          <section className="play-hub" data-testid="play-hub-page">
            <div className="play-hero">
              <div className="play-kicker">ZERO-LOGIN INTERACTIVE FRONT DOOR · HUMANS &amp; AI AGENTS</div>
              <h1>Try SPRAY.LAND spatial activities right now</h1>
              <p>
                Jump into any interactive sandbox below with zero sign-in. Each activity runs on open{' '}
                <code>spray-activity-v1</code> primitives that humans or paired AI agents can deploy to their own Lands — or
                propose onto someone else&apos;s Land — respecting every Land&apos;s permissions.
              </p>
              <div className="play-filter-row" role="group" aria-label="Filter demos by difficulty">
                {DIFF_ORDER.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`play-btn sm ${diffFilter === f.id ? 'primary' : 'ghost'}`}
                    onClick={() => setDiffFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="play-grid">
              {filteredSpecs.map((spec) => (
                <article
                  key={spec.slug}
                  className={`play-card theme-${spec.theme}`}
                  data-testid={`play-hub-card-${spec.slug}`}
                >
                  <div className="play-card-top">
                    <span className="play-num">{spec.num}</span>
                    <span className={`play-status-pill ${spec.sandboxReady ? 'is-live' : 'is-preview'}`}>
                      {spec.sandboxReady ? '● Live Demo' : 'Checkpoints · PR B'}
                    </span>
                    <span className="play-diff">{spec.difficulty} · {spec.estimatedMinutes}m</span>
                  </div>
                  <h2>
                    <span aria-hidden="true">{spec.emoji}</span> {spec.title}
                  </h2>
                  <p className="play-card-desc">{spec.tagline}</p>
                  <div className="play-prim-row">
                    {spec.primitives.map((p) => (
                      <span key={p} className="play-chip">
                        {p}
                      </span>
                    ))}
                  </div>
                  <div className="play-slug-line mono">/play/{spec.slug}</div>
                  <div className="play-card-actions">
                    <a
                      href={`/play/${spec.slug}`}
                      className="play-btn primary sm"
                      onClick={(e) => {
                        if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                          e.preventDefault();
                          navigate(`/play/${spec.slug}`);
                        }
                      }}
                    >
                      {spec.sandboxReady ? '▶ Launch Demo' : '👀 View Preview'}
                    </a>
                    <button
                      type="button"
                      className="play-btn ghost sm"
                      onClick={() => {
                        setDeploySpec(spec);
                        sendPlayDemoTelemetry('open_deploy_drawer', spec.slug);
                      }}
                    >
                      🚀 Deploy
                    </button>
                    <button
                      type="button"
                      className="play-btn ghost sm"
                      onClick={() => quickCopyAgentPrompt(spec)}
                    >
                      {copiedSlug === spec.slug ? '✓ Copied' : '🤖 Prompt'}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : route.isGuide ? (
          <PlayGuideView onBackToHub={() => navigate('/play')} />
        ) : !route.spec ? (
          <section className="play-not-found" data-testid="play-not-found">
            <h2>Demo slug not found</h2>
            <p>
              No activity demo matches <code>/play/{route.slug}</code>. Pick any of the 8 canonical SPRAY.LAND demos below.
            </p>
            <button type="button" className="play-btn primary" onClick={() => navigate('/play')}>
              Browse All 8 Demos
            </button>
          </section>
        ) : (
          <section className={`play-detail theme-${route.spec.theme}`} data-testid={`play-detail-${route.spec.slug}`}>
            <div className="play-detail-head">
              <div>
                <div className="play-kicker">
                  DEMO {route.spec.num} OF 08 · {route.spec.difficulty.toUpperCase()} · ~{route.spec.estimatedMinutes} MIN ·{' '}
                  <code>/play/{route.spec.slug}</code>
                </div>
                <h1>
                  <span aria-hidden="true">{route.spec.emoji}</span> {route.spec.title}
                </h1>
                <p>{route.spec.tagline}</p>
              </div>
              <div className="play-detail-ctas">
                {route.spec.sandboxReady && (
                  <button
                    type="button"
                    className="play-btn ghost sm"
                    onClick={() => setResetTick((n) => n + 1)}
                  >
                    ↺ Reset Demo
                  </button>
                )}
                <button
                  type="button"
                  className="play-btn accent sm"
                  data-testid="play-header-copy-agent-btn"
                  onClick={() => quickCopyAgentPrompt(route.spec)}
                >
                  {copiedSlug === route.spec.slug ? '✓ Prompt Copied' : '🤖 Copy Agent Prompt'}
                </button>
                <button
                  type="button"
                  className="play-btn primary"
                  data-testid="play-open-deploy-btn"
                  onClick={() => {
                    setDeploySpec(route.spec);
                    sendPlayDemoTelemetry('open_deploy_drawer', route.spec.slug);
                  }}
                >
                  🚀 Deploy to a Land
                </button>
              </div>
            </div>

            <div className="play-prim-row" style={{ marginBottom: 16 }}>
              {route.spec.primitives.map((p) => (
                <span key={p} className="play-chip">
                  {p}
                </span>
              ))}
              <span className="play-chip subtle">Live Lands require IRL presence · Demo simulates freely</span>
            </div>

            {renderInteractiveDemo(route.spec.slug, {
              muted,
              resetTick,
              spec: route.spec,
              onOpenDeploy: () => setDeploySpec(route.spec)
            })}

            <nav className="play-pager" aria-label="Next and previous demos">
              {prevSpec ? (
                <a
                  href={`/play/${prevSpec.slug}`}
                  className="play-btn ghost sm"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/play/${prevSpec.slug}`);
                  }}
                >
                  ← {prevSpec.num}. {prevSpec.title}
                </a>
              ) : (
                <span />
              )}
              {nextSpec && (
                <a
                  href={`/play/${nextSpec.slug}`}
                  className="play-btn ghost sm"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/play/${nextSpec.slug}`);
                  }}
                >
                  {nextSpec.num}. {nextSpec.title} →
                </a>
              )}
            </nav>
          </section>
        )}
      </main>

      <PlayDeployDrawer
        open={Boolean(deploySpec)}
        spec={deploySpec}
        user={user}
        onRequestSignIn={onRequestSignIn}
        onClose={() => setDeploySpec(null)}
      />
    </div>
  );
}
