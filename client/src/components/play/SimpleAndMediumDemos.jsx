import React, { useEffect, useMemo, useRef, useState } from 'react';
import { triggerActivityFeedback } from './playAudio.js';
import { downloadBlockCollectorStampCardPng } from './stampCardPng.js';

const DEMO_TREASURY_RECIPIENT = '0x71C4e20b15D94A11B33a90fE8812dB4C23989a2F';

function formatAddr3Dot4(addr) {
  const s = String(addr || '').trim();
  if (s.length <= 10) return s;
  return `${s.slice(0, 3)}...${s.slice(-4)}`;
}

/* ─────────────────────────────────────────────────────────────────────────── *
 * 01 · HIDDEN SIGNAL HUNT (Neon proximity radar · custom N/E pin · 6m default)
 * ─────────────────────────────────────────────────────────────────────────── */
export function HiddenSignalHuntDemo({ muted = false, resetTick = 0 }) {
  const STORAGE_KEY = 'sprayland_play_demo_01_v1';
  const [beaconFired, setBeaconFired] = useState(false);
  const [unsealed, setUnsealed] = useState(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [replayable, setReplayable] = useState(true);
  const [player, setPlayer] = useState({ east: 0, north: -9 });
  const [pin, setPin] = useState({ east: 0, north: 3.5 });
  const [radiusM, setRadiusM] = useState(6);
  const [gpsDrift, setGpsDrift] = useState(false);
  const [walking, setWalking] = useState(false);
  const svgRef = useRef(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (resetTick === 0) return;
    setBeaconFired(false);
    setUnsealed(false);
    setPlayer({ east: 0, north: -9 });
    setWalking(false);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }, [resetTick]);

  const distanceM = Math.hypot(player.east - pin.east, player.north - pin.north);
  const driftCushionM = gpsDrift ? 4 : 0;
  const effectiveRadiusM = radiusM + driftCushionM;

  useEffect(() => {
    if (beaconFired && !unsealed && distanceM <= effectiveRadiusM) {
      setUnsealed(true);
      setWalking(false);
      triggerActivityFeedback('success', { muted });
      try {
        if (!replayable) window.localStorage.setItem(STORAGE_KEY, '1');
      } catch {
        // ignore
      }
    }
  }, [beaconFired, unsealed, distanceM, effectiveRadiusM, muted, replayable]);

  useEffect(() => {
    if (!walking) return undefined;
    const id = window.setInterval(() => {
      setPlayer((prev) => {
        const dx = pin.east - prev.east;
        const dy = pin.north - prev.north;
        const d = Math.hypot(dx, dy);
        if (d <= 0.7) {
          setWalking(false);
          return { east: pin.east, north: pin.north };
        }
        return { east: Number((prev.east + (dx / d) * 1.05).toFixed(2)), north: Number((prev.north + (dy / d) * 1.05).toFixed(2)) };
      });
    }, 90);
    return () => window.clearInterval(id);
  }, [walking, pin]);

  const toSvg = (east, north) => ({ x: 140 + east * 8.5, y: 140 - north * 8.5 });
  const updateFromPointer = (clientX, clientY) => {
    const el = svgRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * 280;
    const sy = ((clientY - rect.top) / rect.height) * 280;
    const east = Math.max(-13, Math.min(13, (sx - 140) / 8.5));
    const north = Math.max(-13, Math.min(13, (140 - sy) / 8.5));
    setPlayer({ east: Number(east.toFixed(1)), north: Number(north.toFixed(1)) });
  };

  const pPt = toSvg(player.east, player.north);
  const pinPt = toSvg(pin.east, pin.north);

  return (
    <div className="demo-split" data-testid="demo-hidden-signal-hunt">
      <div className="demo-stage theme-neon">
        <div className="demo-hud-row">
          <span className="demo-pill">🔍 SIGNAL HUNT · {unsealed ? '3/3' : beaconFired ? '2/3' : '0/3'}</span>
          <span className="demo-pill subtle">{distanceM.toFixed(1)}m to pin</span>
        </div>

        <svg
          ref={svgRef}
          viewBox="0 0 280 280"
          className="radar-svg"
          role="application"
          aria-label="Interactive proximity radar — drag the yellow dot toward the pinned North cache"
          onPointerDown={(e) => {
            draggingRef.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            updateFromPointer(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (draggingRef.current) updateFromPointer(e.clientX, e.clientY);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
        >
          <rect x="12" y="12" width="256" height="256" rx="18" fill="rgba(4,16,28,0.85)" stroke="rgba(0,245,212,0.35)" />
          {[36, 72, 108].map((r) => (
            <circle key={r} cx="140" cy="140" r={r} fill="none" stroke="rgba(0,245,212,0.16)" strokeDasharray="4 4" />
          ))}
          <text x="140" y="28" textAnchor="middle" fill="#67e8f9" fontSize="10" fontWeight="700">N</text>
          <text x="140" y="261" textAnchor="middle" fill="#64748b" fontSize="10">S</text>
          <text x="257" y="143" textAnchor="middle" fill="#64748b" fontSize="10">E</text>
          <text x="23" y="143" textAnchor="middle" fill="#64748b" fontSize="10">W</text>

          {/* GPS Drift cushion ring */}
          {gpsDrift && (
            <circle
              cx={pinPt.x}
              cy={pinPt.y}
              r={effectiveRadiusM * 8.5}
              fill="rgba(250,204,21,0.08)"
              stroke="#facc15"
              strokeWidth="1.4"
              strokeDasharray="3 3"
            />
          )}

          {/* Proximity radius ring */}
          <circle
            cx={pinPt.x}
            cy={pinPt.y}
            r={radiusM * 8.5}
            fill={unsealed ? 'rgba(34,197,94,0.22)' : 'rgba(0,245,212,0.14)'}
            stroke={unsealed ? '#22c55e' : '#00f5d4'}
            strokeWidth="2"
          />
          <line x1={pPt.x} y1={pPt.y} x2={pinPt.x} y2={pinPt.y} stroke="rgba(255,255,255,0.25)" strokeDasharray="3 3" />
          <circle cx={pinPt.x} cy={pinPt.y} r="6" fill={unsealed ? '#22c55e' : '#00f5d4'} />
          <text x={pinPt.x} y={pinPt.y - 11} textAnchor="middle" fill="#ecfeff" fontSize="9.5" fontWeight="700">
            {unsealed ? '🔓 UNSEALED' : `PIN (${pin.north}m N, ${pin.east}m E)`}
          </text>

          {/* Draggable player marker */}
          <circle cx={pPt.x} cy={pPt.y} r="13" fill="#facc15" stroke="#0f172a" strokeWidth="2.5" style={{ cursor: 'grab' }} />
          <text x={pPt.x} y={pPt.y + 3.5} textAnchor="middle" fill="#0f172a" fontSize="8" fontWeight="900" pointerEvents="none">
            YOU
          </text>
        </svg>

        {gpsDrift && (
          <div className="play-banner warn">
            📡 GPS accuracy &gt;12m detected — move toward clear sky (+{driftCushionM}m tolerance cushion active).
          </div>
        )}

        <div className="demo-action-row">
          <button
            type="button"
            className="play-btn primary"
            data-testid="demo01-starter-beacon"
            onClick={() => {
              setBeaconFired(true);
              triggerActivityFeedback('tap', { muted });
            }}
          >
            {beaconFired ? '✓ Starter Beacon Fired' : '1. Tap Starter Beacon'}
          </button>
          <button
            type="button"
            className="play-btn accent"
            data-testid="demo01-simulate-walk"
            onClick={() => {
              if (!beaconFired) setBeaconFired(true);
              setWalking(true);
            }}
          >
            {walking ? 'Walking…' : '2. ▶ Simulate Walk'}
          </button>
        </div>
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>{unsealed ? '✨ Hidden Link Unsealed!' : '🔒 Hidden North-Face Link'}</h4>
          {unsealed ? (
            <>
              <div className="play-banner ok">
                Proximity trigger fired inside {effectiveRadiusM}m radius! Hidden URL is now released by the server.
              </div>
              <div className="demo-unlock-box">
                <strong>📖 Secret Explorer Log</strong>
                <p>Simulated unlock — on live Lands, this URL is strictly scrubbed from <code>list_links</code> until your real on-land GPS triggers it.</p>
                <div className="demo-action-row">
                  <a className="play-btn primary sm" href="/new" target="_blank" rel="noreferrer">
                    Open Explorer Log ↗
                  </a>
                  {replayable && (
                    <button
                      type="button"
                      className="play-btn ghost sm"
                      onClick={() => {
                        setUnsealed(false);
                        setPlayer({ east: 0, north: -9 });
                      }}
                    >
                      ↺ Replay Visit
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <p className="demo-muted">
              URL hidden (<code>targetUrl: &quot;&quot;</code> on server). Tap the Starter Beacon, then drag <strong>YOU</strong>{' '}
              into the cyan circle (or press <strong>Simulate Walk</strong>).
            </p>
          )}
        </div>

        <div className="demo-card">
          <h4>Creator Pin &amp; Rule Controls</h4>
          <label className="play-range">
            <span>Proximity Radius: <strong>{radiusM}m</strong> (default 6m)</span>
            <input type="range" min={2} max={15} step={1} value={radiusM} onChange={(e) => setRadiusM(Number(e.target.value))} />
          </label>
          <label className="play-range">
            <span>Pin North Offset: <strong>{pin.north}m</strong></span>
            <input type="range" min={-8} max={10} step={0.5} value={pin.north} onChange={(e) => setPin((p) => ({ ...p, north: Number(e.target.value) }))} />
          </label>
          <label className="play-range">
            <span>Pin East Offset: <strong>{pin.east}m</strong></span>
            <input type="range" min={-8} max={8} step={0.5} value={pin.east} onChange={(e) => setPin((p) => ({ ...p, east: Number(e.target.value) }))} />
          </label>
          <label className="play-check">
            <input type="checkbox" checked={gpsDrift} onChange={(e) => setGpsDrift(e.target.checked)} />
            <span>Simulate urban GPS drift (&gt;12m cushion)</span>
          </label>
          <label className="play-check">
            <input type="checkbox" checked={replayable} onChange={(e) => setReplayable(e.target.checked)} />
            <span>Replayable per visit (else saved permanently)</span>
          </label>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── *
 * 02 · BLOCK COLLECTOR (Amber orbiting 3D Land cube · N stamps · PNG export)
 * ─────────────────────────────────────────────────────────────────────────── */
const INITIAL_STAMPS = [
  { id: 'st-north', label: 'Stamp #1 — North Wall', shortLabel: 'North Wall', face: 'north' },
  { id: 'st-east', label: 'Stamp #2 — East Corner', shortLabel: 'East Corner', face: 'east' },
  { id: 'st-crown', label: 'Stamp #3 — Crown Beacon', shortLabel: 'Crown', face: 'top' }
];

const EXTRA_STAMP_FACES = [
  { label: 'West Alley', face: 'west' },
  { label: 'South Arch', face: 'south' },
  { label: 'Back Mural', face: 'back' }
];

const VIEW_ANGLES = {
  front: { rx: -18, ry: -28, label: 'Orbit Overview' },
  north: { rx: -12, ry: 180, label: 'North Face' },
  east: { rx: -12, ry: -90, label: 'East Face' },
  west: { rx: -12, ry: 90, label: 'West Face' },
  top: { rx: -68, ry: -20, label: 'Crown (Top)' }
};

export function BlockCollectorDemo({ muted = false, resetTick = 0 }) {
  const [stamps, setStamps] = useState(INITIAL_STAMPS);
  const [collected, setCollected] = useState([]);
  const [sequential, setSequential] = useState(false);
  const [tallLand, setTallLand] = useState(false);
  const [rot, setRot] = useState({ rx: -18, ry: -28 });
  const [statusMsg, setStatusMsg] = useState('Orbit the 3D Land cube and tap each beacon face to fill your Collector Bar.');
  const dragRef = useRef(null);

  useEffect(() => {
    if (resetTick === 0) return;
    setStamps(INITIAL_STAMPS);
    setCollected([]);
    setStatusMsg('Orbit the 3D Land cube and tap each beacon face to fill your Collector Bar.');
  }, [resetTick]);

  const isComplete = collected.length >= stamps.length && stamps.length > 0;

  const tapStamp = (st, idx) => {
    if (collected.includes(st.id)) {
      setStatusMsg(`Already collected ${st.shortLabel} — duplicate tap safely deduplicated.`);
      triggerActivityFeedback('tap', { muted });
      return;
    }
    if (sequential) {
      const nextIdx = stamps.findIndex((s) => !collected.includes(s.id));
      if (idx !== nextIdx) {
        setStatusMsg(`Sequential mode is ON — collect "${stamps[nextIdx].shortLabel}" (#${nextIdx + 1}) first.`);
        triggerActivityFeedback('warn', { muted });
        return;
      }
    }
    const next = [...collected, st.id];
    setCollected(next);
    if (next.length >= stamps.length) {
      setStatusMsg(`${next.length}/${stamps.length} complete! Block Collector badge unlocked.`);
      triggerActivityFeedback('success', { muted });
    } else {
      setStatusMsg(`${next.length}/${stamps.length} collected: ${st.shortLabel} (${st.face.toUpperCase()} face)!`);
      triggerActivityFeedback('stamp', { muted });
    }
  };

  return (
    <div className="demo-split" data-testid="demo-block-collector">
      <div className="demo-stage theme-amber">
        <div className="demo-collector-bar" aria-label="Collected stamp slots">
          {stamps.map((st, idx) => {
            const done = collected.includes(st.id);
            return (
              <button
                key={st.id}
                type="button"
                className={`collector-slot ${done ? 'is-done' : ''}`}
                data-testid={`demo02-stamp-${st.id}`}
                onClick={() => tapStamp(st, idx)}
              >
                <span>{done ? '✓' : idx + 1}</span>
                <small>{st.face.toUpperCase()}</small>
              </button>
            );
          })}
        </div>

        <div
          className="cube-scene"
          onPointerDown={(e) => {
            dragRef.current = { x: e.clientX, y: e.clientY, rx: rot.rx, ry: rot.ry };
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragRef.current) return;
            const dx = e.clientX - dragRef.current.x;
            const dy = e.clientY - dragRef.current.y;
            setRot({
              rx: Math.max(-80, Math.min(10, dragRef.current.rx - dy * 0.45)),
              ry: dragRef.current.ry + dx * 0.55
            });
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
        >
          <div className="cube-3d" style={{ transform: `rotateX(${rot.rx}deg) rotateY(${rot.ry}deg)` }}>
            {['front', 'back', 'east', 'west', 'top', 'north'].map((face) => {
              const stIdx = stamps.findIndex((s) => s.face === face);
              const st = stIdx >= 0 ? stamps[stIdx] : null;
              const done = st ? collected.includes(st.id) : false;
              const cssFace = face === 'north' ? 'back' : face === 'back' ? 'bottom' : face;
              if (cssFace === 'bottom') return null;
              return (
                <div key={face} className={`cube-face f-${cssFace} ${done ? 'is-done' : ''}`}>
                  <div className="cube-face-lbl">{face.toUpperCase()}</div>
                  {face === 'front' && <div className="cube-map-chip">🗺️ Map Card · 512px</div>}
                  {st && (
                    <button
                      type="button"
                      className={`cube-beacon ${done ? 'is-done' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        tapStamp(st, stIdx);
                      }}
                    >
                      {done ? '✓ Stamped' : `★ Tap #${stIdx + 1}`}
                    </button>
                  )}
                  {face === 'top' && tallLand && <div className="cube-clamp-tag">⬇ Clamped eye+4m</div>}
                </div>
              );
            })}
          </div>
        </div>

        <div className="demo-chip-row">
          {Object.entries(VIEW_ANGLES).map(([key, v]) => (
            <button key={key} type="button" className="play-btn ghost xs" onClick={() => setRot({ rx: v.rx, ry: v.ry })}>
              {v.label}
            </button>
          ))}
        </div>
        <div className={`play-banner ${isComplete ? 'ok' : 'info'}`}>{statusMsg}</div>
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>{isComplete ? '🏅 Block Collector Badge Earned!' : `Progress: ${collected.length}/${stamps.length} Stamps`}</h4>
          <p className="demo-muted">
            Dynamic server tracking deduplicates repeat taps and updates <code>X/N</code> regardless of tap order. On live
            Lands, real Profile badges require standing on-land IRL (owners get a Test Mode toggle).
          </p>
          {isComplete && (
            <button
              type="button"
              className="play-btn primary"
              data-testid="demo02-download-png"
              onClick={() =>
                downloadBlockCollectorStampCardPng({
                  landName: 'Farmers Market Land',
                  stamps
                })
              }
            >
              ⬇️ Download Shareable Stamp Card PNG
            </button>
          )}
        </div>

        <div className="demo-card">
          <h4>Creator Stamp Settings</h4>
          <div className="demo-action-row">
            <button
              type="button"
              className="play-btn ghost sm"
              disabled={stamps.length >= 6}
              onClick={() => {
                const extra = EXTRA_STAMP_FACES[(stamps.length - 3) % EXTRA_STAMP_FACES.length];
                setStamps((prev) => [
                  ...prev,
                  {
                    id: `st-extra-${prev.length + 1}`,
                    label: `Stamp #${prev.length + 1} — ${extra.label}`,
                    shortLabel: extra.label,
                    face: extra.face
                  }
                ]);
              }}
            >
              + Add Demo Stamp ({stamps.length}/6)
            </button>
          </div>
          <label className="play-check">
            <input type="checkbox" checked={sequential} onChange={(e) => setSequential(e.target.checked)} />
            <span>Require sequential order (1 → 2 → 3…)</span>
          </label>
          <label className="play-check">
            <input type="checkbox" checked={tallLand} onChange={(e) => setTallLand(e.target.checked)} />
            <span>Preview tall Land (&gt;10m height Crown auto-clamp to eye-level + 4m)</span>
          </label>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── *
 * 03 · CROSS-LAND PORTAL HOP (Cyber · Viewport teleport + Object Transport)
 * ─────────────────────────────────────────────────────────────────────────── */
export function CrossLandPortalHopDemo({ muted = false, resetTick = 0 }) {
  const [subMode, setSubMode] = useState('viewport'); // 'viewport' | 'object'
  const [activeLand, setActiveLand] = useState('A');
  const [returnSec, setReturnSec] = useState(0);
  const [landBConsent, setLandBConsent] = useState('pending'); // 'pending' | 'approved' | 'restricted'
  const [onLandOrigin, setOnLandOrigin] = useState(false);

  const [policy, setPolicy] = useState('keep_all');
  const [actorMode, setActorMode] = useState('human'); // 'human' | 'agent'
  const [transportResult, setTransportResult] = useState(null);
  const [nonce] = useState('rpn_demo_9f42c1a8');

  useEffect(() => {
    if (resetTick === 0) return;
    setActiveLand('A');
    setReturnSec(0);
    setTransportResult(null);
  }, [resetTick]);

  useEffect(() => {
    if (returnSec <= 0) return undefined;
    const t = window.setInterval(() => setReturnSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [returnSec]);

  const sampleTriggers = [
    { id: 'trg_1', name: 'Boombox Tap Pulse', triggerType: 'press_tap', actionType: 'notify' },
    { id: 'trg_2', name: 'Bass Proximity Ring', triggerType: 'proximity_enter', proximityRadiusM: 6 }
  ];
  const sampleLinks = [
    { id: 'lnk_1', title: 'Tracklist Liner Notes', linkType: 'web', targetUrl: 'https://spray.land' }
  ];

  const handleTeleport = (dest) => {
    if (dest === 'A' && activeLand === 'B' && landBConsent !== 'approved' && returnSec <= 0) {
      triggerActivityFeedback('warn', { muted });
      return;
    }
    setActiveLand(dest);
    setReturnSec(dest === 'B' ? 20 : 0);
    triggerActivityFeedback('success', { muted });
  };

  const handleAcceptMove = () => {
    if (actorMode === 'agent') {
      triggerActivityFeedback('warn', { muted });
      setTransportResult({
        ok: false,
        message: '403 AGENT_APPROVAL_FORBIDDEN — AI agents can propose Object Transports freely via MCP/CLI, but human Landholder or DAO approval is required.'
      });
      return;
    }
    triggerActivityFeedback('success', { muted });
    const snapshot =
      policy === 'keep_all'
        ? null
        : {
            readOnly: true,
            policy,
            fromParcelId: 'GLAND-TWINPALMS',
            toParcelId: 'GLAND-PLAZA99',
            capturedAt: new Date().toISOString(),
            triggers: sampleTriggers,
            links: policy === 'strip_all' ? sampleLinks : []
          };
    setTransportResult({
      ok: true,
      policy,
      snapshot,
      message:
        policy === 'keep_all'
          ? 'Moved Neon Boombox Trophy with 2 Triggers & 1 Link intact!'
          : policy === 'keep_links_only'
            ? 'Moved with 1 Link intact; 2 stripped Triggers archived to read-only JSON snapshot.'
            : 'Moved bare 3D mesh; 2 Triggers & 1 Link archived to read-only JSON snapshot for later restore.'
    });
  };

  return (
    <div className="demo-split" data-testid="demo-cross-land-portal-hop">
      <div className="demo-stage theme-cyber">
        <div className="play-seg" role="tablist">
          <button type="button" className={subMode === 'viewport' ? 'is-on' : ''} onClick={() => setSubMode('viewport')}>
            🌀 Viewport Teleport
          </button>
          <button type="button" className={subMode === 'object' ? 'is-on' : ''} onClick={() => setSubMode('object')}>
            📦 Object Transport + Fit
          </button>
        </div>

        {subMode === 'viewport' ? (
          <>
            <svg viewBox="0 0 320 150" className="portal-arc-svg" aria-label="Cross-Land dashed portal arc preview">
              <rect x="8" y="8" width="304" height="134" rx="14" fill="rgba(5,16,32,0.86)" stroke="rgba(56,189,248,0.35)" />
              <path
                d="M 78 96 Q 160 16 242 96"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="3"
                strokeDasharray="6 4"
              />
              {landBConsent === 'approved' && (
                <path
                  d="M 242 104 Q 160 138 78 104"
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="2.4"
                  strokeDasharray="5 4"
                />
              )}
              <rect
                x="24"
                y="68"
                width="104"
                height="50"
                rx="10"
                fill={activeLand === 'A' ? 'rgba(56,189,248,0.28)' : 'rgba(15,23,42,0.85)'}
                stroke={activeLand === 'A' ? '#38bdf8' : '#475569'}
                strokeWidth="2"
              />
              <text x="76" y="90" textAnchor="middle" fill="#fff" fontSize="10" fontWeight="800">Twin Palms</text>
              <text x="76" y="106" textAnchor="middle" fill="#7dd3fc" fontSize="8">
                {activeLand === 'A' ? '📍 CAMERA HERE' : 'Origin Land A'}
              </text>

              <rect
                x="192"
                y="68"
                width="104"
                height="50"
                rx="10"
                fill={activeLand === 'B' ? 'rgba(56,189,248,0.28)' : 'rgba(15,23,42,0.85)'}
                stroke={activeLand === 'B' ? '#38bdf8' : '#475569'}
                strokeWidth="2"
              />
              <text x="244" y="90" textAnchor="middle" fill="#fff" fontSize="10" fontWeight="800">Neighbor Plaza</text>
              <text x="244" y="106" textAnchor="middle" fill="#7dd3fc" fontSize="8">
                {activeLand === 'B' ? '📍 3D MAP PREVIEW' : 'Target Land B'}
              </text>

              <text x="160" y="34" textAnchor="middle" fill="#bae6fd" fontSize="8.5" fontWeight="700">
                {landBConsent === 'approved'
                  ? '⇄ Bidirectional (Both Lands consented)'
                  : landBConsent === 'pending'
                    ? '→ One-way live (Return B → A awaiting Land B)'
                    : '→ One-way only (Land B restricted)'}
              </text>
            </svg>

            {activeLand === 'B' && returnSec > 0 && (
              <div className="play-breadcrumb" data-testid="demo03-return-pill">
                <button type="button" className="play-btn accent sm" onClick={() => handleTeleport('A')}>
                  ← Return to Twin Palms ({returnSec}s)
                </button>
                <button type="button" className="play-btn ghost xs" onClick={() => setReturnSec(0)} aria-label="Dismiss return pill">
                  ✕
                </button>
              </div>
            )}

            <div className="demo-action-row">
              {activeLand === 'A' ? (
                <button type="button" className="play-btn primary" data-testid="demo03-teleport-btn" onClick={() => handleTeleport('B')}>
                  🌀 Teleport Viewport to Neighbor Plaza →
                </button>
              ) : (
                <button
                  type="button"
                  className="play-btn primary"
                  disabled={landBConsent !== 'approved' && returnSec <= 0}
                  onClick={() => handleTeleport('A')}
                >
                  {landBConsent === 'approved' ? '🌀 Return via Bidirectional Portal' : 'Return Portal Locked (awaiting Land B)'}
                </button>
              )}
            </div>
            <div className="play-banner info">
              {activeLand === 'B'
                ? onLandOrigin
                  ? '🏅 Started on-land IRL — eligible for the live Portal Hopper badge on your Profile shelf!'
                  : 'Remote camera preview open (zero dead ends). Start on-land IRL to earn the live Portal Hopper badge.'
                : 'On Mobile AR, jumping switches cleanly into 3D Map Preview of Neighbor Plaza with a 20s dismissible return pill.'}
            </div>
          </>
        ) : (
          <div className="demo-object-sim">
            <div className="demo-fit-box">
              <strong>🗿 Neon Boombox Trophy (1.2m × 0.8m × 0.9m)</strong>
              <span>✅ Bounding box &amp; cavity auto-fit passed (+0.4m, 0, -0.2m)</span>
              <span className="mono">🔒 Single-use replayNonce: {nonce}</span>
            </div>
            <div className="demo-radio-list">
              {[
                { id: 'keep_all', label: 'Keep All (Default)', sub: '2 Triggers + 1 Link travel with the object' },
                { id: 'keep_links_only', label: 'Keep Links Only', sub: '1 Link kept · 2 Triggers archived to JSON snapshot' },
                { id: 'strip_all', label: 'Strip All', sub: 'Bare 3D mesh · all Triggers & Links archived to JSON snapshot' }
              ].map((opt) => (
                <label key={opt.id} className={`demo-radio ${policy === opt.id ? 'is-on' : ''}`}>
                  <input type="radio" name="tp-policy" checked={policy === opt.id} onChange={() => setPolicy(opt.id)} />
                  <span>
                    <strong>{opt.label}</strong>
                    <small>{opt.sub}</small>
                  </span>
                </label>
              ))}
            </div>
            <button type="button" className="play-btn primary" data-testid="demo03-accept-move" onClick={handleAcceptMove}>
              {actorMode === 'agent' ? '🤖 Attempt Self-Approve (blocked)' : '✓ Accept & Move Object'}
            </button>
            {transportResult && (
              <div className={`play-banner ${transportResult.ok ? 'ok' : 'err'}`}>{transportResult.message}</div>
            )}
            {transportResult?.snapshot && (
              <>
                <div className="play-code-head">
                  <strong>Read-Only Archived Snapshot (restorable later)</strong>
                </div>
                <pre className="play-code">{JSON.stringify(transportResult.snapshot, null, 2)}</pre>
              </>
            )}
          </div>
        )}
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>Portal Consent &amp; Role Controls</h4>
          <label className="play-field">
            <span>Land B Return-Leg State</span>
            <select value={landBConsent} onChange={(e) => setLandBConsent(e.target.value)}>
              <option value="pending">Pending approval (One-way A → B live)</option>
              <option value="approved">Approved by Land B (Bidirectional ⇄)</option>
              <option value="restricted">Land B restricted (One-way only)</option>
            </select>
          </label>
          <label className="play-field">
            <span>Approver Persona (Object Transport tab)</span>
            <select value={actorMode} onChange={(e) => setActorMode(e.target.value)}>
              <option value="human">👤 Receiving Landholder (human)</option>
              <option value="agent">🤖 Paired AI Agent (cannot self-approve)</option>
            </select>
          </label>
          <label className="play-check">
            <input type="checkbox" checked={onLandOrigin} onChange={(e) => setOnLandOrigin(e.target.checked)} />
            <span>Simulate starting on-land IRL (for Portal Hopper badge)</span>
          </label>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── *
 * 04 · SECRET PHRASE VAULT (Magenta · Ephemeral chat cipher + on_land_unlock)
 * ─────────────────────────────────────────────────────────────────────────── */
export function SecretPhraseVaultDemo({ muted = false, resetTick = 0 }) {
  const [input, setInput] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [onLand, setOnLand] = useState(false);
  const [announceToast, setAnnounceToast] = useState(true);
  const [publicFeed, setPublicFeed] = useState([
    { id: 1, author: '@kai', text: 'Just tapped the West clue plaque — any idea about the northern sky lights?' }
  ]);
  const [whispers, setWhispers] = useState([]);

  useEffect(() => {
    if (resetTick === 0) return;
    setInput('');
    setUnlocked(false);
    setWhispers([]);
    setPublicFeed([{ id: 1, author: '@kai', text: 'Just tapped the West clue plaque — any idea about the northern sky lights?' }]);
  }, [resetTick]);

  const submitCommand = (rawValue) => {
    const clean = String(rawValue ?? input).trim();
    if (!clean) return;
    setInput('');
    if (!clean.startsWith('/')) {
      setPublicFeed((prev) => [...prev, { id: Date.now(), author: 'You (public)', text: clean }]);
      return;
    }
    const norm = clean.toLowerCase();
    if (norm === '/aurora') {
      setUnlocked(true);
      triggerActivityFeedback('success', { muted });
      setWhispers((prev) => [
        ...prev,
        { id: Date.now(), ok: true, text: '👁️ Only visible to you — Vault unsealed! Your slash command was NOT posted to public chat.' }
      ]);
      if (announceToast) {
        setPublicFeed((prev) => [
          ...prev,
          { id: Date.now() + 1, system: true, text: '✨ @explorer unsealed a hidden vault! (phrase withheld)' }
        ]);
      }
    } else {
      triggerActivityFeedback('warn', { muted });
      setWhispers((prev) => [
        ...prev,
        { id: Date.now(), ok: false, text: '👁️ Only visible to you — Nothing stirred — hint: Glowing northern sky lights starting with /a…' }
      ]);
    }
  };

  return (
    <div className="demo-split" data-testid="demo-secret-phrase-vault">
      <div className="demo-stage theme-magenta">
        <div className="demo-clue-banner">
          📜 <strong>Vault Clue Plaque:</strong> &quot;Speak the glowing northern sky lights starting with <code>/a…</code>&quot;
        </div>

        <div className="demo-chat-feed" aria-live="polite">
          {publicFeed.map((m) => (
            <div key={m.id} className={`demo-bubble ${m.system ? 'is-sys' : ''}`}>
              {!m.system && <strong>{m.author}: </strong>}
              {m.text}
            </div>
          ))}
          {whispers.map((w) => (
            <div key={w.id} className={`demo-bubble is-whisper ${w.ok ? 'ok' : ''}`}>
              {w.text}
            </div>
          ))}
        </div>

        <div className="demo-chip-row">
          <button
            type="button"
            className="play-btn accent xs"
            data-testid="demo04-try-aurora"
            onClick={() => submitCommand('/aurora')}
          >
            Try demo phrase: /aurora
          </button>
          <button type="button" className="play-btn ghost xs" onClick={() => submitCommand('/wrongguess')}>
            Try wrong guess
          </button>
        </div>
        <small className="demo-muted">Demo-only hint chip — live deploys strictly require setting your own custom phrase.</small>

        <form
          className="demo-chat-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitCommand(input);
          }}
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Type chat message or /command (sent privately)…"
            aria-label="Land chat or secret slash command"
          />
          <button type="submit" className="play-btn primary sm">Send</button>
        </form>
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>{unlocked ? '🎞️ 1991 Polaroid Street Zine' : '🔒 West-Face Old-Medium Link'}</h4>
          {unlocked ? (
            <>
              <div className="demo-polaroid">
                <div className="demo-polaroid-img">
                  <span>1991 · ARCHIVE PREVIEW</span>
                </div>
                <small>Cached Preview · ≤512px WebP · 42 KB (R2 · zero SVG)</small>
              </div>
              <div className={`play-banner ${onLand ? 'ok' : 'info'}`}>
                {onLand
                  ? '📍 On-land GPS verified — Full-Res archive URL released & Vault Keyholder badge earned!'
                  : 'Policy: on_land_unlock — Preview visible remotely; step on-land IRL to release the full-res archive URL.'}
              </div>
              <button type="button" className="play-btn primary sm" disabled={!onLand}>
                {onLand ? '🔓 Full-Res Archive Unlocked' : '🔒 Full-Res Locked (Remote)'}
              </button>
            </>
          ) : (
            <p className="demo-muted">Locked until you whisper the matching <code>/command</code>. Server mismatch errors never echo the expected command.</p>
          )}
        </div>

        <div className="demo-card">
          <h4>Simulation Toggles</h4>
          <label className="play-check">
            <input type="checkbox" checked={onLand} onChange={(e) => setOnLand(e.target.checked)} data-testid="demo04-onland-toggle" />
            <span>Simulate On-Land GPS (unlocks full-res archive)</span>
          </label>
          <label className="play-check">
            <input type="checkbox" checked={announceToast} onChange={(e) => setAnnounceToast(e.target.checked)} />
            <span>Optional anonymized public unlock toast</span>
          </label>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── *
 * 05 · NEIGHBORHOOD BUILD JAM (Solar · Submitter/Reviewer · 3-pending cap)
 * ─────────────────────────────────────────────────────────────────────────── */
const SEED_JAM_PROPOSALS = [
  {
    id: 'jp-1',
    title: 'Solar Shade Bench + Tap Trigger',
    queueType: 'trigger',
    isAgent: true,
    author: 'SculptorBot (paired with @maya)',
    status: 'pending'
  },
  {
    id: 'jp-2',
    title: 'Community Planter Moodboard Link',
    queueType: 'link',
    isAgent: false,
    author: '@devon',
    status: 'pending'
  }
];

export function NeighborhoodBuildJamDemo({ muted = false, resetTick = 0 }) {
  const [roleView, setRoleView] = useState('submit'); // 'submit' | 'review'
  const [persona, setPersona] = useState('human'); // 'human' | 'agent'
  const [hasDaoTreasury, setHasDaoTreasury] = useState(false);
  const [jamEnded, setJamEnded] = useState(false);
  const [queueFilter, setQueueFilter] = useState('all');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('trigger');
  const [proposals, setProposals] = useState(SEED_JAM_PROPOSALS);
  const [notice, setNotice] = useState('');
  const [copiedAddr, setCopiedAddr] = useState(false);

  useEffect(() => {
    if (resetTick === 0) return;
    setProposals(SEED_JAM_PROPOSALS);
    setNotice('');
    setTitle('');
    setJamEnded(false);
  }, [resetTick]);

  const myPending = proposals.filter((p) => p.mine && p.status === 'pending').length;
  const visible = useMemo(
    () =>
      proposals.filter((p) => {
        if (queueFilter === 'ai_agent') return p.isAgent;
        if (queueFilter !== 'all' && p.queueType !== queueFilter) return false;
        return true;
      }),
    [proposals, queueFilter]
  );

  const handleSubmit = (e) => {
    e.preventDefault();
    if (jamEnded) {
      setNotice('This Build Jam submission window has ended.');
      triggerActivityFeedback('warn', { muted });
      return;
    }
    if (myPending >= 3) {
      setNotice('429 BUILD_JAM_PENDING_LIMIT — max 3 pending entries per user or agent in a Build Jam.');
      triggerActivityFeedback('warn', { muted });
      return;
    }
    const clean = title.trim() || `Solar Canopy Remix #${proposals.length + 1}`;
    setProposals((prev) => [
      {
        id: `jp-${Date.now()}`,
        title: clean,
        queueType: kind,
        isAgent: persona === 'agent',
        author: persona === 'agent' ? 'DemoAgent (paired with @you)' : '@you',
        status: 'pending',
        mine: true
      },
      ...prev
    ]);
    setTitle('');
    setNotice(`Queued "${clean}" tagged to this Build Jam's activityId (${myPending + 1}/3 pending).`);
    triggerActivityFeedback('stamp', { muted });
  };

  const handleDecide = (id, decision) => {
    if (persona === 'agent') {
      setNotice('403 AGENT_APPROVAL_FORBIDDEN — switch persona to Human Landholder / DAO member to review.');
      triggerActivityFeedback('warn', { muted });
      return;
    }
    setProposals((prev) => prev.map((p) => (p.id === id ? { ...p, status: decision } : p)));
    setNotice(`Proposal ${decision === 'accepted' ? 'accepted live with Community Remix attribution!' : 'rejected.'}`);
    triggerActivityFeedback(decision === 'accepted' ? 'success' : 'tap', { muted });
  };

  return (
    <div className="demo-split" data-testid="demo-neighborhood-build-jam">
      <div className="demo-stage theme-solar">
        <div className="demo-hud-row">
          <span className="demo-pill">☀️ Theme: Solar Street Furniture</span>
          <span className="demo-pill subtle">
            {hasDaoTreasury ? '💰 0.01 ETH DAO Treasury' : '🏅 Featured Builder Badge (Non-DAO)'}
          </span>
        </div>

        <div className="play-seg" role="tablist">
          <button type="button" className={roleView === 'submit' ? 'is-on' : ''} onClick={() => setRoleView('submit')}>
            ➕ Submit Remix ({myPending}/3)
          </button>
          <button
            type="button"
            className={roleView === 'review' ? 'is-on' : ''}
            data-testid="demo05-review-tab"
            onClick={() => setRoleView('review')}
          >
            🏛️ Review Queue ({proposals.filter((p) => p.status === 'pending').length})
          </button>
        </div>

        {roleView === 'submit' ? (
          <form className="play-form" onSubmit={handleSubmit}>
            <label className="play-field">
              <span>Entry Title</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Solar Shade Bench + USB Beacon"
                maxLength={90}
              />
            </label>
            <div className="demo-chip-row">
              {['edit', 'trigger', 'link', 'activity'].map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`play-btn xs ${kind === k ? 'accent' : 'ghost'}`}
                  onClick={() => setKind(k)}
                >
                  {k === 'edit' ? '3D Model' : k}
                </button>
              ))}
            </div>
            <button type="submit" className="play-btn primary" data-testid="demo05-submit-entry">
              Submit as {persona === 'agent' ? '🤖 Paired AI Agent' : '👤 Human Contributor'}
            </button>
          </form>
        ) : (
          <div className="demo-queue-list">
            <div className="demo-chip-row">
              {[
                { key: 'all', label: 'All' },
                { key: 'ai_agent', label: '🤖 Agent' },
                { key: 'trigger', label: 'Triggers' },
                { key: 'link', label: 'Links' },
                { key: 'activity', label: 'Activities' }
              ].map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className={`play-btn xs ${queueFilter === f.key ? 'accent' : 'ghost'}`}
                  data-testid={`demo05-filter-${f.key}`}
                  onClick={() => setQueueFilter(f.key)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            {visible.map((p) => (
              <div key={p.id} className="demo-prop-item">
                <div className="demo-prop-top">
                  <strong>{p.title}</strong>
                  <span className={`demo-status is-${p.status}`}>{p.status}</span>
                </div>
                <small className="demo-muted">
                  {p.isAgent ? '🤖 ' : '👤 '}
                  {p.status === 'accepted' ? `Community Remix by ${p.author}` : `Proposed by ${p.author}`} · {p.queueType}
                </small>
                {p.status === 'pending' && (
                  <div className="demo-action-row">
                    <button type="button" className="play-btn primary xs" onClick={() => handleDecide(p.id, 'accepted')}>
                      ✓ Accept
                    </button>
                    <button type="button" className="play-btn ghost xs" onClick={() => handleDecide(p.id, 'rejected')}>
                      ✕ Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {hasDaoTreasury && (
          <div className="demo-treasury-row">
            <span>
              💰 Grant recipient:{' '}
              <a
                href={`https://explorer.testnet.chain.robinhood.com/address/${DEMO_TREASURY_RECIPIENT}`}
                target="_blank"
                rel="noreferrer"
                className="mono"
              >
                {formatAddr3Dot4(DEMO_TREASURY_RECIPIENT)}
              </a>
            </span>
            <button
              type="button"
              className="play-btn ghost xs"
              onClick={() => {
                navigator.clipboard?.writeText(DEMO_TREASURY_RECIPIENT).catch(() => {});
                setCopiedAddr(true);
                window.setTimeout(() => setCopiedAddr(false), 1500);
              }}
              aria-label="Copy recipient address"
            >
              {copiedAddr ? '✓ Copied' : '📋'}
            </button>
          </div>
        )}

        {notice && <div className="play-banner info">{notice}</div>}
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>Persona &amp; DAO Toggles</h4>
          <label className="play-field">
            <span>Acting As</span>
            <select value={persona} onChange={(e) => setPersona(e.target.value)}>
              <option value="human">👤 Human Contributor / Steward</option>
              <option value="agent">🤖 Paired AI Agent (propose-only)</option>
            </select>
          </label>
          <label className="play-check">
            <input type="checkbox" checked={hasDaoTreasury} onChange={(e) => setHasDaoTreasury(e.target.checked)} data-testid="demo05-dao-toggle" />
            <span>Active funded Land DAO Treasury (0.01 ETH vs. Badge fallback)</span>
          </label>
          <label className="play-check">
            <input type="checkbox" checked={jamEnded} onChange={(e) => setJamEnded(e.target.checked)} />
            <span>Simulate end date reached (closes new entries)</span>
          </label>
        </div>
      </div>
    </div>
  );
}
