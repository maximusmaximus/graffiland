import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doesSegmentCrossCheckpoint } from '../../../../shared/checkpointGeometry.mjs';
import { computeScaledTimerSec } from '../../../../shared/activityDemoSpecs.mjs';
import { getActivityTemplate } from '../../../../shared/activityTemplates.mjs';
import { generatePresetCheckpoints } from '../../utils/checkpointPresets.js';
import { selectSpatialLodCheckpoints } from '../../utils/arCheckpointTracker.js';
import { triggerActivityFeedback } from './playAudio.js';

const SVG_SIZE = 320;
const HALF_WORLD_M = 7.0; // 14m x 14m reference Land preview

function worldToSvg(dx, dz) {
  const pad = 26;
  const span = SVG_SIZE - pad * 2;
  return {
    x: pad + ((dx + HALF_WORLD_M) / (HALF_WORLD_M * 2)) * span,
    y: pad + ((dz + HALF_WORLD_M) / (HALF_WORLD_M * 2)) * span
  };
}

function svgEventToWorld(e, svgEl) {
  const rect = svgEl.getBoundingClientRect();
  const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * SVG_SIZE;
  const py = ((e.clientY - rect.top) / Math.max(1, rect.height)) * SVG_SIZE;
  const pad = 26;
  const span = SVG_SIZE - pad * 2;
  const clamp = (v) => Math.max(-HALF_WORLD_M + 0.3, Math.min(HALF_WORLD_M - 0.3, v));
  return {
    dx: Number(clamp(((px - pad) / span) * (HALF_WORLD_M * 2) - HALF_WORLD_M).toFixed(2)),
    dz: Number(clamp(((py - pad) / span) * (HALF_WORLD_M * 2) - HALF_WORLD_M).toFixed(2))
  };
}

function metersToSvgR(m) {
  const span = SVG_SIZE - 52;
  return Math.max(8, (m / (HALF_WORLD_M * 2)) * span);
}

function fmtMmSs(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function fmtMs(ms) {
  const safe = Math.max(0, Math.round(ms));
  const sec = Math.floor(safe / 1000);
  const tenths = Math.floor((safe % 1000) / 10);
  return `${sec}.${String(tenths).padStart(2, '0')}s`;
}

function makeDemoNonce() {
  return `cpn_${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 7)}`;
}

// ─── 06. PHYSICAL KEY RELAY ──────────────────────────────────────────────────

const TRIANGLE_RINGS = [
  { id: 'r1', label: 'North Approach', dx: 0, dz: -4.2, radiusM: 1.55, color: '#10b981' },
  { id: 'r2', label: 'East Flank', dx: 4.0, dz: 2.4, radiusM: 1.55, color: '#06b6d4' },
  { id: 'r3', label: 'West Flank', dx: -4.0, dz: 2.4, radiusM: 1.55, color: '#34d399' }
];

function buildSquareRings() {
  return generatePresetCheckpoints('square', {
    parcelVolume: { widthMeters: 14, depthMeters: 14, heightMeters: 18 },
    shape: 'cylinder',
    radiusM: 1.45
  }).map((c, idx) => ({
    id: `sq${idx + 1}`,
    label: c.label,
    dx: c.dx,
    dz: c.dz,
    radiusM: 1.45,
    color: idx % 2 === 0 ? '#10b981' : '#34d399'
  }));
}

export function PhysicalKeyRelayDemo({ muted = false, resetTick = 0 }) {
  const svgRef = useRef(null);
  const autoTimerRef = useRef(null);
  const [preset, setPreset] = useState('triangle'); // 'triangle' | 'square'
  const [rings, setRings] = useState(TRIANGLE_RINGS);
  const [actorRole, setActorRole] = useState('human'); // 'human' | 'agent'
  const [relayMode, setRelayMode] = useState('solo'); // 'solo' | 'team'
  const [activeObserver, setActiveObserver] = useState('A'); // 'A' | 'B'
  const [dwellReqMs, setDwellReqMs] = useState(0); // 0 | 1000
  const [faucetFunded, setFaucetFunded] = useState(false);

  const [pos, setPos] = useState({ dx: 0, dz: 0.4 });
  const [dragging, setDragging] = useState(false);
  const [clearedBy, setClearedBy] = useState({}); // { ringId: 'A' | 'B' }
  const [dwellState, setDwellState] = useState({ ringId: '', progress: 0 });
  const [armingSec, setArmingSec] = useState(0);
  const [ttlExpired, setTtlExpired] = useState(false);
  const [camWindowSec, setCamWindowSec] = useState(120);
  const [camScans, setCamScans] = useState([]); // [{ cam: 'A' | 'B', angle: number, fp: string }]
  const [statusMsg, setStatusMsg] = useState('Drag your beacon across all perimeter rings (or tap Auto-Sweep) to arm the camera scanner.');

  const stopAuto = useCallback(() => {
    if (autoTimerRef.current) {
      window.clearInterval(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  }, []);

  const resetProgress = useCallback(
    (nextRings = null, msg = '') => {
      stopAuto();
      if (nextRings) setRings(nextRings);
      setPos({ dx: 0, dz: 0.4 });
      setClearedBy({});
      setDwellState({ ringId: '', progress: 0 });
      setArmingSec(0);
      setTtlExpired(false);
      setCamWindowSec(120);
      setCamScans([]);
      setStatusMsg(msg || 'Drag across every perimeter ring in any order to arm the 15-minute dual-camera scanner.');
    },
    [stopAuto]
  );

  useEffect(() => {
    setPreset('triangle');
    resetProgress(TRIANGLE_RINGS);
  }, [resetTick, resetProgress]);

  useEffect(() => () => stopAuto(), [stopAuto]);

  const clearedCount = useMemo(() => {
    if (relayMode === 'team') return rings.filter((r) => Boolean(clearedBy[r.id])).length;
    return rings.filter((r) => clearedBy[r.id] === activeObserver).length;
  }, [rings, clearedBy, relayMode, activeObserver]);

  const isArmed = clearedCount >= rings.length && rings.length > 0 && armingSec > 0 && !ttlExpired;
  const quorumReached = camScans.length >= 2;

  // Countdown 15:00 arming TTL
  useEffect(() => {
    if (!isArmed || quorumReached) return undefined;
    const id = window.setInterval(() => {
      setArmingSec((prev) => {
        if (prev <= 1) {
          setTtlExpired(true);
          setCamScans([]);
          setStatusMsg('403 CONSENSUS_CHECKPOINT_GATE_EXPIRED — 15-minute arming TTL elapsed. Re-sweep rings to re-arm.');
          triggerActivityFeedback('warn', { muted });
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [isArmed, quorumReached, muted]);

  // Countdown 120s camera quorum session once first camera scans
  useEffect(() => {
    if (camScans.length !== 1) return undefined;
    const id = window.setInterval(() => {
      setCamWindowSec((prev) => {
        if (prev <= 1) {
          setCamScans([]);
          setStatusMsg('120s dual-camera consensus session expired before Cam B attested. Start a fresh scan.');
          return 120;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [camScans.length]);

  const markRingCleared = useCallback(
    (ring, observerTag) => {
      setClearedBy((prev) => {
        if (relayMode === 'team' ? prev[ring.id] : prev[ring.id] === observerTag) return prev;
        const next = { ...prev, [ring.id]: observerTag };
        const countNow =
          relayMode === 'team'
            ? rings.filter((r) => Boolean(next[r.id])).length
            : rings.filter((r) => next[r.id] === observerTag).length;
        if (countNow >= rings.length) {
          setArmingSec(900);
          setTtlExpired(false);
          setStatusMsg(
            relayMode === 'team'
              ? `${countNow}/${rings.length} rings cleared via Shared Team Relay — camera scanner ARMED for 15:00!`
              : `${countNow}/${rings.length} perimeter rings cleared by Observer ${observerTag} — camera scanner ARMED for 15:00!`
          );
          triggerActivityFeedback('success', { muted });
        } else {
          setStatusMsg(`✓ ${ring.label} cleared (${countNow}/${rings.length}) by Observer ${observerTag}.`);
          triggerActivityFeedback('stamp', { muted });
        }
        return next;
      });
    },
    [relayMode, rings, muted]
  );

  // Dwell timer when dwellReqMs > 0 and dot sits inside an uncleared ring
  useEffect(() => {
    if (dwellReqMs <= 0 || actorRole === 'agent') {
      setDwellState({ ringId: '', progress: 0 });
      return undefined;
    }
    const inside = rings.find((r) => {
      const done = relayMode === 'team' ? Boolean(clearedBy[r.id]) : clearedBy[r.id] === activeObserver;
      return !done && Math.hypot(pos.dx - r.dx, pos.dz - r.dz) <= r.radiusM;
    });
    if (!inside) {
      setDwellState({ ringId: '', progress: 0 });
      return undefined;
    }
    const startMs = Date.now();
    const id = window.setInterval(() => {
      const ratio = Math.min(1, (Date.now() - startMs) / dwellReqMs);
      setDwellState({ ringId: inside.id, progress: ratio });
      if (ratio >= 1) {
        window.clearInterval(id);
        setDwellState({ ringId: '', progress: 0 });
        markRingCleared(inside, activeObserver);
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [pos, rings, dwellReqMs, actorRole, relayMode, clearedBy, activeObserver, markRingCleared]);

  const movePlayer = useCallback(
    (nextPos) => {
      setPos(nextPos);
      if (actorRole === 'agent') {
        setStatusMsg('403 AGENT_PHYSICAL_CHECKPOINT_FORBIDDEN — AI agents cannot claim human perimeter arms or Faucet drops.');
        return;
      }
      if (dwellReqMs === 0) {
        for (const r of rings) {
          const done = relayMode === 'team' ? Boolean(clearedBy[r.id]) : clearedBy[r.id] === activeObserver;
          if (!done && Math.hypot(nextPos.dx - r.dx, nextPos.dz - r.dz) <= r.radiusM) {
            markRingCleared(r, activeObserver);
          }
        }
      }
    },
    [actorRole, dwellReqMs, rings, relayMode, clearedBy, activeObserver, markRingCleared]
  );

  const handlePresetChange = (next) => {
    setPreset(next);
    const list = next === 'square' ? buildSquareRings() : TRIANGLE_RINGS;
    resetProgress(list, `Switched starter preset to ${next === 'square' ? '4-Corner Square' : '3-Ring Triangle'}.`);
  };

  const handleAddRing = () => {
    if (rings.length >= 12) return;
    const idx = rings.length;
    const ang = (idx * 2.39996) % (Math.PI * 2);
    const dist = 2.4 + ((idx % 3) * 1.15);
    const nextRing = {
      id: `rx_${Date.now()}_${idx}`,
      label: `Station #${idx + 1}`,
      dx: Number((Math.cos(ang) * dist).toFixed(2)),
      dz: Number((Math.sin(ang) * dist).toFixed(2)),
      radiusM: 1.25,
      color: '#2dd4bf'
    };
    setRings((prev) => [...prev, nextRing]);
    setArmingSec(0);
    setCamScans([]);
    setStatusMsg(`Added ${nextRing.label} (${rings.length + 1} total — live Lands scale unbounded via 200/batch upload).`);
  };

  const handleAutoSweep = () => {
    if (actorRole === 'agent') {
      triggerActivityFeedback('warn', { muted });
      setStatusMsg('403 AGENT_PHYSICAL_CHECKPOINT_FORBIDDEN — switch to Human Observer to sweep perimeter checkpoints.');
      return;
    }
    stopAuto();
    const pending = rings.filter((r) => (relayMode === 'team' ? !clearedBy[r.id] : clearedBy[r.id] !== activeObserver));
    if (pending.length === 0) return;
    let i = 0;
    const stepMs = dwellReqMs > 0 ? 520 : 380;
    autoTimerRef.current = window.setInterval(() => {
      const target = pending[i];
      if (!target) {
        stopAuto();
        return;
      }
      const obs = relayMode === 'team' ? (i % 2 === 0 ? 'A' : 'B') : activeObserver;
      setPos({ dx: target.dx, dz: target.dz });
      markRingCleared(target, obs);
      i += 1;
    }, stepMs);
  };

  const handleCameraScan = (camId) => {
    if (actorRole === 'agent') {
      triggerActivityFeedback('warn', { muted });
      setStatusMsg('403 AGENT_PHYSICAL_CONSENSUS_DEFERRED — AI agents cannot submit human camera attestations.');
      return;
    }
    if (!isArmed) {
      triggerActivityFeedback('warn', { muted });
      setStatusMsg(
        ttlExpired
          ? '403 CONSENSUS_CHECKPOINT_GATE_EXPIRED — re-sweep perimeter rings to refresh the 15:00 TTL.'
          : `403 CONSENSUS_CHECKPOINT_GATE_LOCKED — clear all ${rings.length} perimeter rings first.`
      );
      return;
    }
    if (camScans.some((c) => c.cam === camId)) return;
    const entry =
      camId === 'A'
        ? { cam: 'A', angle: 0, fp: 'cam_8f3a…12d9', dhash: 'a4c9f12e88b0317c' }
        : { cam: 'B', angle: 72, fp: 'cam_2d7e…90b4', dhash: 'a4c9e12e88b1317e' };
    const next = [...camScans, entry];
    setCamScans(next);
    if (next.length === 1) {
      setCamWindowSec(120);
      setStatusMsg('Cam A attested (1/2). Capture a second distinct human camera angle within 120s — no reference photo upload required.');
      triggerActivityFeedback('tap', { muted });
    } else {
      setStatusMsg(
        faucetFunded
          ? 'Quorum 2/2 reached (dHash 84% ≥ 65%)! Released simulated 0.002 ETH Land Faucet drop per observer.'
          : 'Quorum 2/2 reached (dHash 84% ≥ 65%)! Land Faucet unfunded → awarded persistent Relay Verified badge.'
      );
      triggerActivityFeedback('success', { muted });
    }
  };

  const playerPt = worldToSvg(pos.dx, pos.dz);

  return (
    <div className="demo-split" data-testid="demo-physical-key-relay">
      <div className="demo-stage">
        <div className="demo-hud-row">
          <span className="demo-pill">
            Rings {clearedCount}/{rings.length}
          </span>
          <span className={`demo-pill ${isArmed ? '' : 'subtle'}`}>
            {isArmed
              ? `🟢 Scanner ARMED · ${fmtMmSs(armingSec)}`
              : ttlExpired
                ? '⏱ TTL Expired (403)'
                : '🔒 Scanner Locked'}
          </span>
          <span className="demo-pill subtle">{relayMode === 'team' ? 'Shared Team Relay' : `Solo · Obs ${activeObserver}`}</span>
        </div>

        <div className="demo-action-row">
          <div className="play-seg" role="group" aria-label="Perimeter starter preset">
            <button type="button" className={preset === 'triangle' ? 'is-on' : ''} onClick={() => handlePresetChange('triangle')}>
              △ 3-Ring Triangle
            </button>
            <button type="button" className={preset === 'square' ? 'is-on' : ''} onClick={() => handlePresetChange('square')}>
              ▢ 4-Corner Square
            </button>
          </div>
          <button type="button" className="play-btn ghost xs" onClick={handleAddRing} disabled={rings.length >= 12}>
            + Add Ring ({rings.length})
          </button>
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          className="radar-svg"
          role="application"
          aria-label="Physical Key Relay perimeter checkpoint floor plan"
          onPointerDown={(e) => {
            if (!svgRef.current) return;
            svgRef.current.setPointerCapture?.(e.pointerId);
            setDragging(true);
            movePlayer(svgEventToWorld(e, svgRef.current));
          }}
          onPointerMove={(e) => {
            if (!dragging || !svgRef.current) return;
            movePlayer(svgEventToWorld(e, svgRef.current));
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
        >
          <rect x="26" y="26" width={SVG_SIZE - 52} height={SVG_SIZE - 52} rx="12" fill="rgba(4,14,22,0.92)" stroke="#34d399" strokeOpacity="0.45" strokeWidth="2" strokeDasharray="6 4" />
          <text x="160" y="18" textAnchor="middle" fill="#6ee7b7" fontSize="10" fontWeight="700">14m × 14m LAND PERIMETER · ANY ORDER</text>
          {/* Center physical object pedestal */}
          <rect x="142" y="142" width="36" height="36" rx="8" fill="rgba(52,211,153,0.16)" stroke="#34d399" strokeWidth="1.5" />
          <text x="160" y="165" textAnchor="middle" fontSize="16">🔑</text>

          {rings.map((r) => {
            const c = worldToSvg(r.dx, r.dz);
            const rad = metersToSvgR(r.radiusM);
            const ownerTag = clearedBy[r.id];
            const isDone = relayMode === 'team' ? Boolean(ownerTag) : ownerTag === activeObserver;
            const holding = dwellState.ringId === r.id ? dwellState.progress : 0;
            const circ = 2 * Math.PI * (rad + 4);
            return (
              <g
                key={r.id}
                style={{ cursor: 'pointer' }}
                onClick={() => movePlayer({ dx: r.dx, dz: r.dz })}
              >
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={rad}
                  fill={isDone ? 'rgba(34,197,94,0.28)' : 'rgba(16,185,129,0.14)'}
                  stroke={isDone ? '#4ade80' : r.color}
                  strokeWidth={isDone ? 2.6 : 2}
                />
                {holding > 0 && (
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={rad + 4}
                    fill="none"
                    stroke="#facc15"
                    strokeWidth="3.5"
                    strokeDasharray={circ}
                    strokeDashoffset={circ * (1 - holding)}
                    transform={`rotate(-90 ${c.x} ${c.y})`}
                  />
                )}
                <text x={c.x} y={c.y + 4} textAnchor="middle" fill="#fff" fontSize="10" fontWeight="800">
                  {isDone ? `✓ ${ownerTag}` : r.label.split(' ')[0]}
                </text>
              </g>
            );
          })}

          <circle cx={playerPt.x} cy={playerPt.y} r="10" fill={actorRole === 'agent' ? '#f87171' : '#ffffff'} stroke="#060a14" strokeWidth="2.5" />
          <text x={playerPt.x} y={playerPt.y + 3.5} textAnchor="middle" fill="#060a14" fontSize="9" fontWeight="900">
            {actorRole === 'agent' ? 'AI' : activeObserver}
          </text>
        </svg>

        <div className="demo-action-row">
          <button type="button" className="play-btn primary sm" data-testid="pkr-auto-sweep-btn" onClick={handleAutoSweep}>
            ▶ Auto-Sweep Rings
          </button>
          {isArmed && (
            <button
              type="button"
              className="play-btn ghost sm"
              data-testid="pkr-expire-ttl-btn"
              onClick={() => {
                setArmingSec(0);
                setTtlExpired(true);
                setCamScans([]);
                setStatusMsg('403 CONSENSUS_CHECKPOINT_GATE_EXPIRED — 15-min arming TTL expired. Re-sweep to re-arm.');
                triggerActivityFeedback('warn', { muted });
              }}
            >
              ⏱ Simulate TTL Expire
            </button>
          )}
          <button type="button" className="play-btn ghost sm" onClick={() => resetProgress()}>
            ↺ Clear Sweep
          </button>
        </div>

        <div className={`play-banner ${actorRole === 'agent' || ttlExpired ? 'err' : quorumReached || isArmed ? 'ok' : 'info'}`}>
          {statusMsg}
        </div>
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>Gate &amp; Security Controls</h4>
          <div className="demo-control-stack">
            <label className="play-field">
              <span>Actor Role</span>
              <div className="play-seg">
                <button type="button" className={actorRole === 'human' ? 'is-on' : ''} onClick={() => setActorRole('human')}>
                  👤 Human
                </button>
                <button
                  type="button"
                  data-testid="pkr-role-agent-btn"
                  className={actorRole === 'agent' ? 'is-on' : ''}
                  onClick={() => {
                    setActorRole('agent');
                    setStatusMsg('403 AGENT_PHYSICAL_CONSENSUS_DEFERRED — AI agents can propose keys, never attest live cameras.');
                  }}
                >
                  🤖 AI Agent (403)
                </button>
              </div>
            </label>
            <label className="play-field">
              <span>Arming Rule</span>
              <div className="play-seg">
                <button
                  type="button"
                  className={relayMode === 'solo' ? 'is-on' : ''}
                  onClick={() => {
                    setRelayMode('solo');
                    resetProgress(null, 'Solo mode: each observer clears every perimeter ring within 15:00.');
                  }}
                >
                  Solo (Default)
                </button>
                <button
                  type="button"
                  data-testid="pkr-mode-team-btn"
                  className={relayMode === 'team' ? 'is-on' : ''}
                  onClick={() => {
                    setRelayMode('team');
                    resetProgress(null, 'Shared Team Relay: Observer A & B split perimeter rings within 15:00.');
                  }}
                >
                  Shared Team Relay
                </button>
              </div>
            </label>
            {relayMode === 'team' && (
              <div className="demo-action-row">
                <span className="play-hint">Walking as:</span>
                <button type="button" className={`play-btn xs ${activeObserver === 'A' ? 'primary' : 'ghost'}`} onClick={() => setActiveObserver('A')}>
                  Observer A
                </button>
                <button type="button" className={`play-btn xs ${activeObserver === 'B' ? 'primary' : 'ghost'}`} onClick={() => setActiveObserver('B')}>
                  Observer B
                </button>
              </div>
            )}
            <label className="play-field">
              <span>Per-Ring Dwell Hold (Optional)</span>
              <div className="play-seg">
                <button type="button" className={dwellReqMs === 0 ? 'is-on' : ''} onClick={() => setDwellReqMs(0)}>
                  0ms Instant
                </button>
                <button type="button" className={dwellReqMs === 1000 ? 'is-on' : ''} onClick={() => setDwellReqMs(1000)}>
                  1000ms Hold
                </button>
              </div>
            </label>
            <label className="play-check">
              <input type="checkbox" checked={faucetFunded} onChange={(e) => setFaucetFunded(e.target.checked)} />
              <span>Simulate funded Land Faucet (0.002 ETH / observer)</span>
            </label>
          </div>
        </div>

        <div className="demo-card" data-testid="pkr-scanner-card">
          <div className="demo-prop-top">
            <h4>Dual-Camera Consensus Scanner</h4>
            <span className="demo-pill subtle">{camScans.length}/2 · {camWindowSec}s</span>
          </div>
          <p className="demo-muted">
            Peer-to-peer multi-view match (no mandatory upfront reference photo). Only hashed observer IDs, hashed camera fingerprints, and scalar GPS bounds are persisted — zero raw photos.
          </p>
          <div className="demo-action-row">
            <button
              type="button"
              className="play-btn primary sm"
              data-testid="pkr-scan-a-btn"
              disabled={!isArmed || actorRole === 'agent' || camScans.some((c) => c.cam === 'A')}
              onClick={() => handleCameraScan('A')}
            >
              {camScans.some((c) => c.cam === 'A') ? '✓ Cam A Verified (0°)' : '📷 Scan Cam A (0°)'}
            </button>
            <button
              type="button"
              className="play-btn primary sm"
              data-testid="pkr-scan-b-btn"
              disabled={!isArmed || actorRole === 'agent' || camScans.some((c) => c.cam === 'B')}
              onClick={() => handleCameraScan('B')}
            >
              {camScans.some((c) => c.cam === 'B') ? '✓ Cam B Verified (+72°)' : '📷 Scan Cam B (+72°)'}
            </button>
          </div>

          {camScans.length > 0 && (
            <div className="demo-fit-box mono" style={{ fontSize: 11.5 }}>
              {camScans.map((s) => (
                <div key={s.cam} className="demo-prop-top">
                  <span>Cam {s.cam} · {s.angle}°</span>
                  <span>{s.fp}</span>
                </div>
              ))}
              {quorumReached && (
                <div className="demo-prop-top" style={{ color: '#86efac', fontWeight: 700, marginTop: 4 }}>
                  <span>Peer dHash agreement</span>
                  <span>84% ≥ 65% PASS</span>
                </div>
              )}
            </div>
          )}

          <div className="demo-unlock-box">
            <strong>Effective Reward Mode</strong>
            {faucetFunded ? (
              <span className="demo-muted">
                {quorumReached ? '🎉 Granted: ' : 'Armed reward: '}
                <strong>0.002 ETH</strong> Faucet drop per on-land observer (human IRL only).
              </span>
            ) : (
              <span className="demo-muted">
                {quorumReached ? '🏅 Awarded: ' : 'Honest unfunded fallback: '}
                <strong>Relay Verified</strong> persistent Profile badge (<code>0 ETH</code> shown when Land Faucet has no funds).
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── 07. TACTILE GRAVITY PEDESTAL ────────────────────────────────────────────

const PB_STORAGE_KEY_07 = 'sprayland_demo_07_pb_ms';

export function TactileGravityPedestalDemo({ muted = false, resetTick = 0 }) {
  const svgRef = useRef(null);
  const autoTimerRef = useRef(null);
  const [footprintM, setFootprintM] = useState(14);
  const [gpsShadowFallback, setGpsShadowFallback] = useState(false);
  const [gravityEnabled, setGravityEnabled] = useState(true);
  const [massKg, setMassKg] = useState(1.8);
  const [restitution, setRestitution] = useState(0.55);
  const [apexHeightM, setApexHeightM] = useState(1.8);
  const [showJson, setShowJson] = useState(true);

  const [pos, setPos] = useState({ dx: -5.2, dy: 0.9, dz: 4.8 });
  const [dragging, setDragging] = useState(false);
  const [passedIdx, setPassedIdx] = useState(-1); // -1 none, 0..3 cleared
  const [runStartMs, setRunStartMs] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [usedShadowThisRun, setUsedShadowThisRun] = useState(false);
  const [pbMs, setPbMs] = useState(() => {
    try {
      const v = Number(window.localStorage.getItem(PB_STORAGE_KEY_07) || 0);
      return v > 0 ? v : null;
    } catch {
      return null;
    }
  });
  const [sharedPbNote, setSharedPbNote] = useState('');
  const [copiedJson, setCopiedJson] = useState(false);
  const [statusMsg, setStatusMsg] = useState('next_only breadcrumb active: step into Gate 1 (Pedestal Dock) to reveal Gate 2.');

  const scaledTimerSec = useMemo(
    () => computeScaledTimerSec(footprintM, 90, { minSec: 45, maxSec: 300 }),
    [footprintM]
  );

  const gates = useMemo(
    () => [
      { id: 'g1', num: 1, label: 'Gate 1: Pedestal Dock', shape: 'cylinder', dx: -3.6, dy: 0, dz: 3.0, radiusM: 1.5, requireAlt: false, color: '#a78bfa' },
      { id: 'g2', num: 2, label: 'Gate 2: Mid-Arc Ring', shape: 'gate_plane', dx: -1.1, dy: 0.3, dz: 0.9, radiusM: 1.4, requireAlt: false, color: '#38bdf8' },
      { id: 'g3', num: 3, label: `Gate 3: Elevated Apex (${apexHeightM.toFixed(1)}m)`, shape: 'sphere', dx: 1.3, dy: apexHeightM, dz: -1.1, radiusM: 0.6, requireAlt: true, color: '#f472b6' },
      { id: 'g4', num: 4, label: 'Gate 4: Catch Pad', shape: 'box', dx: 3.6, dy: 0, dz: -3.0, radiusM: 1.35, requireAlt: false, color: '#22d3ee' }
    ],
    [apexHeightM]
  );

  const stopAuto = useCallback(() => {
    if (autoTimerRef.current) {
      window.clearInterval(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  }, []);

  const resetRun = useCallback(() => {
    stopAuto();
    setPos({ dx: -5.2, dy: 0.9, dz: 4.8 });
    setPassedIdx(-1);
    setRunStartMs(0);
    setElapsedMs(0);
    setUsedShadowThisRun(false);
    setSharedPbNote('');
    setStatusMsg('next_only breadcrumb active: enter Gate 1 (Pedestal Dock) to start the trajectory run.');
  }, [stopAuto]);

  useEffect(() => {
    resetRun();
  }, [resetTick, resetRun]);

  useEffect(() => () => stopAuto(), [stopAuto]);

  const completed = passedIdx >= 3;

  useEffect(() => {
    if (!runStartMs || completed) return undefined;
    const id = window.setInterval(() => {
      const nextElapsed = Date.now() - runStartMs;
      setElapsedMs(nextElapsed);
      if (nextElapsed >= scaledTimerSec * 1000) {
        window.clearInterval(id);
        setPassedIdx(-1);
        setRunStartMs(0);
        setStatusMsg(`Timed reset (${scaledTimerSec}s) expired — trajectory reset to Gate 1.`);
        triggerActivityFeedback('warn', { muted });
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [runStartMs, completed, scaledTimerSec, muted]);

  const evaluatePosition = useCallback(
    (nextPos) => {
      setPos(nextPos);
      if (completed) return;
      const targetIdx = passedIdx + 1;
      const gate = gates[targetIdx];
      if (!gate) return;
      const horizDist = Math.hypot(nextPos.dx - gate.dx, nextPos.dz - gate.dz);
      const hitRadius = gate.shape === 'sphere' ? Math.max(0.85, gate.radiusM + 0.35) : gate.radiusM;
      if (horizDist > hitRadius) return;

      if (gate.requireAlt && !gpsShadowFallback) {
        const altDiff = Math.abs(nextPos.dy - gate.dy);
        if (altDiff > gate.radiusM) {
          setStatusMsg(
            `Under Gate 3 Apex (${nextPos.dy.toFixed(1)}m vs ${gate.dy.toFixed(1)}m ± ${gate.radiusM.toFixed(1)}m) — raise the Device Height slider or enable GPS-only 2D Ground Shadow Fallback.`
          );
          return;
        }
      }

      const shadowHit = Boolean(gate.requireAlt && gpsShadowFallback);
      if (shadowHit) setUsedShadowThisRun(true);

      const now = Date.now();
      const start = runStartMs || now;
      if (!runStartMs) setRunStartMs(now);
      setPassedIdx(targetIdx);

      if (targetIdx === 3) {
        const finishMs = Math.max(400, now - start);
        setElapsedMs(finishMs);
        setStatusMsg(
          shadowHit || usedShadowThisRun
            ? `4/4 cleared via 2D Ground Shadow Fallback in ${fmtMs(finishMs)}! Move/Drag impulse fired & hidden spec link revealed (strict 3D altitude records require AR/WebXR).`
            : `4/4 trajectory gates cleared in ${fmtMs(finishMs)}! Move/Drag impulse fired & hidden spec link revealed.`
        );
        triggerActivityFeedback('success', { muted });
        if (!pbMs || finishMs < pbMs) {
          setPbMs(finishMs);
          try {
            window.localStorage.setItem(PB_STORAGE_KEY_07, String(finishMs));
          } catch {
            // ignore storage errors
          }
        }
      } else {
        setStatusMsg(
          shadowHit
            ? `✓ Gate 3 cleared via GPS-only 2D Ground Shadow ring — head to ${gates[targetIdx + 1].label}!`
            : `✓ ${gate.label} cleared — next breadcrumb revealed: ${gates[targetIdx + 1].label}.`
        );
        triggerActivityFeedback('stamp', { muted });
      }
    },
    [completed, passedIdx, gates, gpsShadowFallback, runStartMs, usedShadowThisRun, pbMs, muted]
  );

  const handleAutoWalk = () => {
    resetRun();
    const waypoints = [
      { dx: -3.6, dy: 0.9, dz: 3.0 },
      { dx: -1.1, dy: 1.15, dz: 0.9 },
      { dx: 1.3, dy: gpsShadowFallback ? 0.0 : apexHeightM, dz: -1.1 },
      { dx: 3.6, dy: 0.9, dz: -3.0 }
    ];
    let step = 0;
    const started = Date.now();
    setRunStartMs(started);
    autoTimerRef.current = window.setInterval(() => {
      const wp = waypoints[step];
      if (!wp) {
        stopAuto();
        return;
      }
      setPos(wp);
      setPassedIdx(step);
      if (step === 2 && gpsShadowFallback) setUsedShadowThisRun(true);
      if (step === 3) {
        const fin = Math.max(1200, Date.now() - started);
        setElapsedMs(fin);
        setStatusMsg(`4/4 trajectory gates cleared in ${fmtMs(fin)}! Move/Drag impulse fired & hidden spec unlocked.`);
        triggerActivityFeedback('success', { muted });
        setPbMs((prev) => {
          const nextPb = !prev || fin < prev ? fin : prev;
          try {
            window.localStorage.setItem(PB_STORAGE_KEY_07, String(nextPb));
          } catch {
            // ignore
          }
          return nextPb;
        });
      } else {
        setStatusMsg(`✓ ${gates[step].label} cleared — revealing ${gates[step + 1].label}.`);
        triggerActivityFeedback('stamp', { muted });
      }
      step += 1;
    }, 460);
  };

  const liveJson = useMemo(() => {
    const base = getActivityTemplate('tactile-gravity-pedestal');
    return JSON.stringify(
      {
        schemaVersion: base?.schemaVersion || 'spray-activity-v1',
        templateId: 'tactile-gravity-pedestal',
        resetWindowSec: scaledTimerSec,
        allowGps2dShadowFallback: gpsShadowFallback,
        apexGate: { shape: 'sphere', dy: apexHeightM, radiusM: 0.6, requireAltitudeMatch: true },
        physicsMeta: {
          gravityEnabled,
          massKg,
          restitution,
          snapSurface: 'pedestal',
          collisionMode: 'sphere'
        },
        handInteraction: { interactionMode: 'grab', twoHanded: false, hapticPulseMs: 24, fallbackInput: 'tap_or_drag' }
      },
      null,
      2
    );
  }, [scaledTimerSec, gpsShadowFallback, apexHeightM, gravityEnabled, massKg, restitution]);

  const visibleGates = gates.filter((_, idx) => idx <= passedIdx + 1);
  const playerPt = worldToSvg(pos.dx, pos.dz);
  const remainingSec = runStartMs && !completed ? Math.max(0, Math.ceil((scaledTimerSec * 1000 - elapsedMs) / 1000)) : scaledTimerSec;

  const arcSegments = useMemo(() => {
    const segs = [];
    for (let i = 0; i < visibleGates.length - 1; i += 1) {
      const a = worldToSvg(visibleGates[i].dx, visibleGates[i].dz);
      const b = worldToSvg(visibleGates[i + 1].dx, visibleGates[i + 1].dz);
      const mx = (a.x + b.x) * 0.5 - 16;
      const my = (a.y + b.y) * 0.5 - 24;
      segs.push({ id: `${i}-${i + 1}`, d: `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`, cleared: i < passedIdx });
    }
    return segs;
  }, [visibleGates, passedIdx]);

  return (
    <div className="demo-split" data-testid="demo-tactile-gravity-pedestal">
      <div className="demo-stage">
        <div className="demo-hud-row">
          <span className="demo-pill">Gates {passedIdx + 1}/4 · next_only</span>
          <span className="demo-pill subtle">⏱ {remainingSec}s ({footprintM}m Land)</span>
          {gpsShadowFallback && (
            <span className="demo-pill warn-pill" data-testid="tgp-shadow-badge">
              GPS-only · 2D Shadow Fallback
            </span>
          )}
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          className="radar-svg"
          role="application"
          aria-label="Tactile Gravity Pedestal ordered 4-gate trajectory pad"
          onPointerDown={(e) => {
            if (!svgRef.current) return;
            svgRef.current.setPointerCapture?.(e.pointerId);
            setDragging(true);
            const pt = svgEventToWorld(e, svgRef.current);
            evaluatePosition({ ...pos, dx: pt.dx, dz: pt.dz });
          }}
          onPointerMove={(e) => {
            if (!dragging || !svgRef.current) return;
            const pt = svgEventToWorld(e, svgRef.current);
            evaluatePosition({ ...pos, dx: pt.dx, dz: pt.dz });
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
        >
          <rect x="26" y="26" width={SVG_SIZE - 52} height={SVG_SIZE - 52} rx="12" fill="rgba(14,10,28,0.94)" stroke="#a78bfa" strokeOpacity="0.45" strokeWidth="2" />
          <text x="160" y="18" textAnchor="middle" fill="#c4b5fd" fontSize="10" fontWeight="700">ORDERED 4-GATE PARABOLIC TRAJECTORY (NEXT_ONLY)</text>

          {/* Dashed violet parabolic guide arc */}
          {arcSegments.map((seg) => (
            <path
              key={seg.id}
              d={seg.d}
              fill="none"
              stroke={seg.cleared ? '#4ade80' : '#a78bfa'}
              strokeWidth="2.8"
              strokeDasharray="6 5"
              strokeLinecap="round"
            />
          ))}

          {visibleGates.map((g, idx) => {
            const c = worldToSvg(g.dx, g.dz);
            const isDone = idx <= passedIdx;
            const isNext = idx === passedIdx + 1;
            const r = metersToSvgR(g.shape === 'sphere' ? 1.15 : g.radiusM);
            return (
              <g key={g.id} style={{ cursor: 'pointer' }} onClick={() => evaluatePosition({ ...pos, dx: g.dx, dz: g.dz })}>
                {g.shape === 'sphere' && gpsShadowFallback && !isDone && (
                  <circle cx={c.x} cy={c.y} r={r + 8} fill="rgba(250,204,21,0.12)" stroke="#facc15" strokeWidth="2" strokeDasharray="4 3" />
                )}
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={r}
                  fill={isDone ? 'rgba(34,197,94,0.28)' : isNext ? 'rgba(167,139,250,0.28)' : 'rgba(148,163,184,0.1)'}
                  stroke={isDone ? '#4ade80' : g.color}
                  strokeWidth={isNext ? 3 : 2}
                />
                <text x={c.x} y={c.y + 4} textAnchor="middle" fill="#fff" fontSize="10" fontWeight="800">
                  {isDone ? `✓ G${g.num}` : `G${g.num}`}
                </text>
                {g.shape === 'sphere' && (
                  <text x={c.x} y={c.y + r + 13} textAnchor="middle" fill={gpsShadowFallback ? '#fde047' : '#f9a8d4'} fontSize="9.5" fontWeight="700">
                    {gpsShadowFallback ? '2D Shadow (0m)' : `↑ ${apexHeightM.toFixed(1)}m orb`}
                  </text>
                )}
              </g>
            );
          })}

          <circle cx={playerPt.x} cy={playerPt.y} r="9" fill="#ffffff" stroke="#060a14" strokeWidth="2.5" />
        </svg>

        <div className="play-field-grid">
          <label className="play-range">
            <span>Device Height (dy): <strong>{pos.dy.toFixed(1)}m</strong> {passedIdx === 1 && !gpsShadowFallback ? `(lift to ~${apexHeightM.toFixed(1)}m for Gate 3)` : ''}</span>
            <input
              type="range"
              min={0}
              max={3}
              step={0.1}
              value={pos.dy}
              onChange={(e) => evaluatePosition({ ...pos, dy: Number(e.target.value) })}
            />
          </label>
          <label className="play-range">
            <span>Land Footprint Width: <strong>{footprintM}m → {scaledTimerSec}s timer</strong></span>
            <input type="range" min={10} max={50} step={2} value={footprintM} onChange={(e) => setFootprintM(Number(e.target.value))} />
          </label>
        </div>

        <label className="play-check">
          <input
            type="checkbox"
            data-testid="tgp-shadow-toggle"
            checked={gpsShadowFallback}
            onChange={(e) => setGpsShadowFallback(e.target.checked)}
          />
          <span>Simulate GPS-only phone (enable 2D Ground Shadow-Ring fallback on Gate 3 Apex Orb)</span>
        </label>

        <div className="demo-action-row">
          <button type="button" className="play-btn primary sm" data-testid="tgp-auto-walk-btn" onClick={handleAutoWalk}>
            ▶ Auto-Walk Sim
          </button>
          <button type="button" className="play-btn ghost sm" onClick={resetRun}>
            ↺ Reset Run
          </button>
        </div>

        <div className={`play-banner ${completed ? 'ok' : 'info'}`}>{statusMsg}</div>

        {completed && (
          <div className="demo-unlock-box" data-testid="tgp-completion-card">
            <div className="demo-prop-top">
              <strong>🏅 Move/Drag Impulse Fired · Hidden Link Unlocked</strong>
              {pbMs && <span className="demo-pill subtle">Private PB: {fmtMs(pbMs)}</span>}
            </div>
            <p className="demo-muted">
              Personal Bests stay <strong>private</strong> by default (zero automatic chat spam).
            </p>
            <div className="demo-action-row">
              <a
                href="https://spray.land/primitives.md#27-spatial-checkpoints"
                target="_blank"
                rel="noreferrer"
                className="play-btn accent xs"
              >
                🔗 Open /primitives.md#27 Spec
              </a>
              <button
                type="button"
                className="play-btn ghost xs"
                data-testid="tgp-share-pb-btn"
                onClick={() => setSharedPbNote(`Shared PB (${fmtMs(pbMs || elapsedMs)}) to Land Chat (simulated opt-in message).`)}
              >
                💬 Share PB to Land Chat
              </button>
            </div>
            {sharedPbNote && <span className="play-hint" style={{ color: '#86efac' }}>✓ {sharedPbNote}</span>}
          </div>
        )}
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>Live <code>physicsMeta</code> &amp; Apex Tuning</h4>
          <label className="play-check">
            <input type="checkbox" checked={gravityEnabled} onChange={(e) => setGravityEnabled(e.target.checked)} />
            <span><code>gravityEnabled</code> ({gravityEnabled ? 'true' : 'false'})</span>
          </label>
          <label className="play-range">
            <span><code>massKg</code>: <strong>{massKg.toFixed(1)} kg</strong></span>
            <input type="range" min={0.2} max={10} step={0.2} value={massKg} onChange={(e) => setMassKg(Number(e.target.value))} />
          </label>
          <label className="play-range">
            <span><code>restitution</code> (bounce): <strong>{restitution.toFixed(2)}</strong></span>
            <input type="range" min={0} max={0.98} step={0.02} value={restitution} onChange={(e) => setRestitution(Number(e.target.value))} />
          </label>
          <label className="play-range">
            <span>Gate 3 <code>apexHeightM</code> (default 1.8m): <strong>{apexHeightM.toFixed(1)} m</strong></span>
            <input type="range" min={1.2} max={3.0} step={0.1} value={apexHeightM} onChange={(e) => setApexHeightM(Number(e.target.value))} />
          </label>
          <div className="play-code-head">
            <button type="button" className="play-btn ghost xs" onClick={() => setShowJson((v) => !v)}>
              {showJson ? 'Hide JSON' : 'Inspect spray-activity-v1 JSON'}
            </button>
            <button
              type="button"
              className="play-btn ghost xs"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(liveJson);
                  setCopiedJson(true);
                  window.setTimeout(() => setCopiedJson(false), 1600);
                } catch {
                  // ignore
                }
              }}
            >
              {copiedJson ? '✓ Copied' : 'Copy JSON'}
            </button>
          </div>
          {showJson && <pre className="play-code tall">{liveJson}</pre>}
        </div>

        <div className="demo-card">
          <h4>Swappable Interface Parity (<code>spray-primitives-v1</code>)</h4>
          <div className="demo-parity-grid">
            <div className="play-subcard">
              <strong>📱 Mobile AR</strong>
              <span className="play-hint">Live now · Tap/drag fallback + GPS 2D shadow ring.</span>
            </div>
            <div className="play-subcard">
              <strong>🥽 WebXR Headset</strong>
              <span className="play-hint">Reads exact <code>physicsMeta</code> &amp; <code>grab</code> hook.</span>
            </div>
            <div className="play-subcard">
              <strong>🕶️ Smart Glasses</strong>
              <span className="play-hint">Renders <code>next_only</code> dashed arc + audio chimes.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── 08. LAND CIRCUIT RUN ────────────────────────────────────────────────────

const STAGE1_ARCHES = [
  { id: 'a1', sortOrder: 0, label: 'Arch 1: Start', shape: 'gate_plane', dx: -3.5, dy: 0, dz: -3.0, widthM: 2.8, depthM: 0.5, heightM: 3.0, yawDeg: 0, oneWay: true, color: '#00f0ff', dirLabel: '↓' },
  { id: 'a2', sortOrder: 1, label: 'Arch 2: South', shape: 'gate_plane', dx: -1.5, dy: 0, dz: 3.5, widthM: 2.8, depthM: 0.5, heightM: 3.0, yawDeg: 90, oneWay: true, color: '#38bdf8', dirLabel: '→' },
  { id: 'a3', sortOrder: 2, label: 'Arch 3: East', shape: 'gate_plane', dx: 3.5, dy: 0, dz: 1.5, widthM: 2.8, depthM: 0.5, heightM: 3.0, yawDeg: 180, oneWay: true, color: '#818cf8', dirLabel: '↑' },
  { id: 'a4', sortOrder: 3, label: 'Arch 4: Chicane', shape: 'gate_plane', dx: 1.5, dy: 0, dz: -3.5, widthM: 2.8, depthM: 0.5, heightM: 3.0, yawDeg: -90, oneWay: true, color: '#f472b6', dirLabel: '←' }
];

const STAGE2_GATES = [
  { id: 'b1', sortOrder: 0, label: 'Boost Arch', shape: 'gate_plane', dx: 0, dy: 0, dz: -0.9, widthM: 3.0, depthM: 0.5, heightM: 3.2, yawDeg: 0, oneWay: true, color: '#f59e0b', dirLabel: '↓' },
  { id: 'b2', sortOrder: 1, label: 'Finish Pad (800ms)', shape: 'box', dx: 0, dy: 0, dz: 2.4, widthM: 2.6, depthM: 2.6, heightM: 3.0, yawDeg: 0, dwellMs: 800, color: '#22c55e', dirLabel: '🏁' }
];

const SEED_LEADERBOARD = [
  { rank: 1, displayName: '@neonstride', anonymized: false, stage1Ms: 14200, stage2Ms: 4100, totalMs: 18300 },
  { rank: 2, displayName: 'Runner #2', anonymized: true, stage1Ms: 15800, stage2Ms: 4450, totalMs: 20250 },
  { rank: 3, displayName: '@pixelrunner', anonymized: false, stage1Ms: 17100, stage2Ms: 4920, totalMs: 22020 },
  { rank: 4, displayName: 'Runner #4', anonymized: true, stage1Ms: 19400, stage2Ms: 5310, totalMs: 24710 }
];

const FINISH_DWELL_MS = 800;

export function LandCircuitRunDemo({ muted = false, resetTick = 0 }) {
  const svgRef = useRef(null);
  const prevPosRef = useRef({ dx: -3.5, dz: -5.2 });
  const autoTimerRef = useRef(null);
  const dwellTimerRef = useRef(null);

  const [stage, setStage] = useState(1); // 1 | 2 | 3 (finished)
  const [stage1Cleared, setStage1Cleared] = useState(0); // 0..4
  const [boostCleared, setBoostCleared] = useState(false);
  const [pos, setPos] = useState({ dx: -3.5, dz: -5.2 });
  const [dragging, setDragging] = useState(false);
  const [wrongWayFlash, setWrongWayFlash] = useState('');
  const [dwellProgress, setDwellProgress] = useState(0);
  const [footprintM, setFootprintM] = useState(14);
  const [stageStartMs, setStageStartMs] = useState(0);
  const [stage1Ms, setStage1Ms] = useState(0);
  const [stage2Ms, setStage2Ms] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);

  // Offline passNonce retry queue
  const [offlineDip, setOfflineDip] = useState(false);
  const [nonceQueue, setNonceQueue] = useState([]);
  const [flushedCount, setFlushedCount] = useState(0);

  // Pattern generator & Spatial LOD preview
  const [patternKind, setPatternKind] = useState('course'); // 'course' | 'ring' | 'spiral' | 'grid'
  const [patternCount, setPatternCount] = useState(60);

  const [statusMsg, setStatusMsg] = useState('Cross Arch 1 heading South (↓) to start Stage 1. Reverse entries flash "↩ Wrong way".');

  const stage1LimitSec = useMemo(() => computeScaledTimerSec(footprintM, 120, { minSec: 45, maxSec: 360 }), [footprintM]);
  const stage2LimitSec = useMemo(() => computeScaledTimerSec(footprintM, 60, { minSec: 30, maxSec: 180 }), [footprintM]);

  const stopTimers = useCallback(() => {
    if (autoTimerRef.current) {
      window.clearInterval(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    if (dwellTimerRef.current) {
      window.clearInterval(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  }, []);

  const resetCircuit = useCallback(() => {
    stopTimers();
    setStage(1);
    setStage1Cleared(0);
    setBoostCleared(false);
    const startPt = { dx: -3.5, dz: -5.2 };
    setPos(startPt);
    prevPosRef.current = startPt;
    setWrongWayFlash('');
    setDwellProgress(0);
    setStageStartMs(0);
    setStage1Ms(0);
    setStage2Ms(0);
    setCooldownSec(0);
    setStatusMsg('Cross Arch 1 heading South (↓) to start Stage 1 Qualifying Loop.');
  }, [stopTimers]);

  useEffect(() => {
    setPatternKind('course');
    setOfflineDip(false);
    setNonceQueue([]);
    setFlushedCount(0);
    resetCircuit();
  }, [resetTick, resetCircuit]);

  useEffect(() => () => stopTimers(), [stopTimers]);

  const enqueuePass = useCallback(
    (label) => {
      if (offlineDip) {
        setNonceQueue((prev) => [...prev, { nonce: makeDemoNonce(), label, queuedAt: new Date().toLocaleTimeString() }]);
      } else {
        setFlushedCount((c) => c + 1);
      }
    },
    [offlineDip]
  );

  // Flush queued nonces automatically when connection returns
  useEffect(() => {
    if (!offlineDip && nonceQueue.length > 0) {
      const count = nonceQueue.length;
      setNonceQueue([]);
      setFlushedCount((c) => c + count);
      setStatusMsg(`📡 Reconnected — flushed ${count} offline passNonce crossing(s) cleanly with replay protection.`);
      triggerActivityFeedback('stamp', { muted });
    }
  }, [offlineDip, nonceQueue.length, muted]);

  // 15s repeatable lap cooldown countdown
  useEffect(() => {
    if (cooldownSec <= 0) return undefined;
    const id = window.setInterval(() => {
      setCooldownSec((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSec]);

  const triggerWrongWay = useCallback(
    (label) => {
      setWrongWayFlash(`↩ Wrong way on ${label}`);
      setStatusMsg(`↩ Wrong way — ${label} is a one-way gate arch. Follow the directional arrow.`);
      triggerActivityFeedback('warn', { muted });
      window.setTimeout(() => setWrongWayFlash(''), 1800);
    },
    [muted]
  );

  const finishStage2 = useCallback(() => {
    if (dwellTimerRef.current) {
      window.clearInterval(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    const s2 = stageStartMs ? Math.max(1200, Date.now() - stageStartMs) : 3400;
    setStage2Ms(s2);
    setDwellProgress(1);
    setStage(3);
    setCooldownSec(15);
    enqueuePass('Finish Pad (800ms)');
    setStatusMsg('🏁 FINISH! Chained Stage 1 → Stage 2 cleared. 15s repeatable lap cooldown started.');
    triggerActivityFeedback('success', { muted });
  }, [stageStartMs, enqueuePass, muted]);

  // 800ms dwell ring inside Finish Pad once Boost Arch is cleared
  useEffect(() => {
    if (stage !== 2 || !boostCleared || patternKind !== 'course') {
      if (dwellTimerRef.current) {
        window.clearInterval(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
      if (stage !== 3) setDwellProgress(0);
      return undefined;
    }
    const pad = STAGE2_GATES[1];
    const inside = Math.abs(pos.dx - pad.dx) <= pad.widthM / 2 && Math.abs(pos.dz - pad.dz) <= pad.depthM / 2;
    if (!inside) {
      setDwellProgress(0);
      return undefined;
    }
    const startMs = Date.now();
    dwellTimerRef.current = window.setInterval(() => {
      const ratio = Math.min(1, (Date.now() - startMs) / FINISH_DWELL_MS);
      setDwellProgress(ratio);
      if (ratio >= 1) finishStage2();
    }, 40);
    return () => {
      if (dwellTimerRef.current) {
        window.clearInterval(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
    };
  }, [pos, stage, boostCleared, patternKind, finishStage2]);

  const moveRunner = useCallback(
    (nextPt) => {
      const prevPt = prevPosRef.current;
      setPos(nextPt);
      prevPosRef.current = nextPt;
      if (patternKind !== 'course' || stage === 3) return;

      if (stage === 1) {
        const expected = STAGE1_ARCHES[stage1Cleared];
        if (!expected) return;
        const res = doesSegmentCrossCheckpoint(prevPt, nextPt, expected, { toleranceM: 0.35 });
        if (res.wrongDirection) {
          triggerWrongWay(expected.label);
          return;
        }
        if (res.crossed) {
          const now = Date.now();
          const started = stageStartMs || now;
          if (!stageStartMs) setStageStartMs(now);
          enqueuePass(expected.label);
          const nextCleared = stage1Cleared + 1;
          setStage1Cleared(nextCleared);
          if (nextCleared >= STAGE1_ARCHES.length) {
            setStage1Ms(Math.max(1500, now - started));
            setStage(2);
            setStageStartMs(now);
            setStatusMsg(`⚡ Stage 1 cleared! unlock_checkpoint_group opened Stage 2 (${stage2LimitSec}s timed sprint). Cross Boost Arch ↓.`);
            triggerActivityFeedback('success', { muted });
          } else {
            setStatusMsg(`✓ ${expected.label} split recorded (${nextCleared}/4). Head to ${STAGE1_ARCHES[nextCleared].label} ${STAGE1_ARCHES[nextCleared].dirLabel}.`);
            triggerActivityFeedback('stamp', { muted });
          }
        }
      } else if (stage === 2 && !boostCleared) {
        const boost = STAGE2_GATES[0];
        const res = doesSegmentCrossCheckpoint(prevPt, nextPt, boost, { toleranceM: 0.35 });
        if (res.wrongDirection) {
          triggerWrongWay(boost.label);
          return;
        }
        if (res.crossed) {
          setBoostCleared(true);
          enqueuePass(boost.label);
          setStatusMsg('⚡ Boost Arch cleared! Hold inside the checkered Finish Pad for 800ms.');
          triggerActivityFeedback('stamp', { muted });
        }
      }
    },
    [patternKind, stage, stage1Cleared, boostCleared, stageStartMs, stage2LimitSec, enqueuePass, triggerWrongWay, muted]
  );

  const handleTestReverse = () => {
    setPatternKind('course');
    const target = stage === 1 ? STAGE1_ARCHES[Math.min(stage1Cleared, 3)] : STAGE2_GATES[0];
    triggerWrongWay(target.label);
  };

  const handleAutoWalk = () => {
    setPatternKind('course');
    resetCircuit();
    const steps = [
      { type: 's1', idx: 1, pt: { dx: -3.5, dz: -2.0 }, label: 'Arch 1: Start' },
      { type: 's1', idx: 2, pt: { dx: -0.4, dz: 3.5 }, label: 'Arch 2: South' },
      { type: 's1', idx: 3, pt: { dx: 3.5, dz: 0.4 }, label: 'Arch 3: East' },
      { type: 's1_done', idx: 4, pt: { dx: 0.4, dz: -3.5 }, label: 'Arch 4: Chicane' },
      { type: 'boost', pt: { dx: 0, dz: 0.2 }, label: 'Boost Arch' },
      { type: 'pad', pt: { dx: 0, dz: 2.4 }, label: 'Finish Pad (800ms)' }
    ];
    let i = 0;
    const t0 = Date.now();
    setStageStartMs(t0);
    autoTimerRef.current = window.setInterval(() => {
      const s = steps[i];
      if (!s) {
        stopTimers();
        return;
      }
      setPos(s.pt);
      prevPosRef.current = s.pt;
      if (s.type === 's1') {
        setStage1Cleared(s.idx);
        enqueuePass(s.label);
        setStatusMsg(`✓ ${s.label} (${s.idx}/4) cleared.`);
        triggerActivityFeedback('stamp', { muted });
      } else if (s.type === 's1_done') {
        setStage1Cleared(4);
        setStage1Ms(Math.max(1800, Date.now() - t0));
        setStage(2);
        setStageStartMs(Date.now());
        enqueuePass(s.label);
        setStatusMsg(`⚡ Stage 1 cleared! Stage 2 unlocked (${stage2LimitSec}s window).`);
        triggerActivityFeedback('success', { muted });
      } else if (s.type === 'boost') {
        setBoostCleared(true);
        enqueuePass(s.label);
        setStatusMsg('⚡ Boost Arch cleared — holding 800ms on Finish Pad…');
        triggerActivityFeedback('stamp', { muted });
      } else if (s.type === 'pad') {
        stopTimers();
        // Let the live 800ms dwell effect animate 0% -> 100% cleanly!
      }
      i += 1;
    }, 420);
  };

  const generatedPattern = useMemo(() => {
    if (patternKind === 'course') return { all: [...STAGE1_ARCHES, ...STAGE2_GATES], lod: [...STAGE1_ARCHES, ...STAGE2_GATES] };
    const all = generatePresetCheckpoints(patternKind, {
      count: patternCount,
      parcelVolume: { widthMeters: 14, depthMeters: 14, heightMeters: 18 },
      shape: 'cylinder',
      radiusM: 0.65
    }).map((c, idx) => ({ ...c, id: `pat_${idx}` }));
    const lod = selectSpatialLodCheckpoints(all, pos, {
      passedIds: new Set(),
      visibility: 'visible',
      completionMode: 'all_ordered'
    });
    return { all, lod };
  }, [patternKind, patternCount, pos]);

  const lodIdSet = useMemo(() => new Set(generatedPattern.lod.map((c) => c.id)), [generatedPattern.lod]);
  const runnerPt = worldToSvg(pos.dx, pos.dz);
  const padSvg = worldToSvg(0, 2.4);
  const dwellCirc = 2 * Math.PI * 30;

  return (
    <div className="demo-split" data-testid="demo-land-circuit-run">
      <div className="demo-stage">
        <div className="demo-hud-row">
          <span className="demo-pill">
            {patternKind !== 'course'
              ? `Pattern: ${patternKind.toUpperCase()} (${generatedPattern.all.length})`
              : stage === 1
                ? `Stage 1 · ${stage1Cleared}/4 (${stage1LimitSec}s)`
                : stage === 2
                  ? `Stage 2 · ${boostCleared ? 'Hold Pad 800ms' : 'Boost Arch'} (${stage2LimitSec}s)`
                  : '🏁 Circuit Complete'}
          </span>
          <span className="demo-pill subtle" data-testid="lcr-lod-pill">
            Spatial LOD {generatedPattern.lod.length}/19 mounted
          </span>
          {wrongWayFlash && (
            <span className="demo-pill warn-pill" data-testid="lcr-wrong-way-pill">
              {wrongWayFlash}
            </span>
          )}
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          className="radar-svg"
          role="application"
          aria-label="Land Circuit Run spatial checkpoint track"
          onPointerDown={(e) => {
            if (!svgRef.current) return;
            svgRef.current.setPointerCapture?.(e.pointerId);
            setDragging(true);
            moveRunner(svgEventToWorld(e, svgRef.current));
          }}
          onPointerMove={(e) => {
            if (!dragging || !svgRef.current) return;
            moveRunner(svgEventToWorld(e, svgRef.current));
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
        >
          <rect x="26" y="26" width={SVG_SIZE - 52} height={SVG_SIZE - 52} rx="12" fill="rgba(4,12,24,0.95)" stroke={wrongWayFlash ? '#facc15' : '#38bdf8'} strokeOpacity={wrongWayFlash ? 0.95 : 0.45} strokeWidth={wrongWayFlash ? 3 : 2} />
          <text x="160" y="18" textAnchor="middle" fill="#7dd3fc" fontSize="10" fontWeight="700">
            {patternKind === 'course'
              ? stage === 1
                ? 'STAGE 1: ONE-WAY QUALIFYING LOOP (1 → 2 → 3 → 4)'
                : 'STAGE 2: BOOST ARCH → CHECKERED FINISH PAD (800ms)'
              : `${patternKind.toUpperCase()} GENERATOR · HIGHLIGHTED = ACTIVE LOD ≤19`}
          </text>

          {patternKind === 'course' ? (
            <>
              {STAGE1_ARCHES.map((a, idx) => {
                const c = worldToSvg(a.dx, a.dz);
                const done = stage > 1 || idx < stage1Cleared;
                const active = stage === 1 && idx === stage1Cleared;
                const halfW = metersToSvgR(a.widthM) * 0.5;
                // Place arch labels outward in screen space so vertical gates (A2/A4) never clip the 800ms finish pad
                const labelPos =
                  a.yawDeg === 90
                    ? { x: c.x - 10, y: c.y + 3.5, anchor: 'end' }
                    : a.yawDeg === -90
                      ? { x: c.x + 10, y: c.y + 3.5, anchor: 'start' }
                      : a.yawDeg === 180
                        ? { x: c.x, y: c.y + 16, anchor: 'middle' }
                        : { x: c.x, y: c.y - 10, anchor: 'middle' };
                return (
                  <g key={a.id} opacity={stage > 1 ? 0.32 : 1}>
                    <g transform={`translate(${c.x} ${c.y}) rotate(${-a.yawDeg})`}>
                      <line x1={-halfW} y1={0} x2={halfW} y2={0} stroke={done ? '#4ade80' : active ? '#00f0ff' : a.color} strokeWidth={active ? 6 : 4} strokeLinecap="round" />
                      <polygon points="0,12 -6,3 6,3" fill={done ? '#4ade80' : a.color} />
                    </g>
                    <text x={labelPos.x} y={labelPos.y} textAnchor={labelPos.anchor} fill="#e2e8f0" fontSize="9.5" fontWeight="800">
                      {done ? `✓ ${idx + 1}` : `A${idx + 1} ${a.dirLabel}`}
                    </text>
                  </g>
                );
              })}

              {/* Stage 2 Boost Arch + Checkered Finish Pad */}
              <g opacity={stage >= 2 ? 1 : 0.25}>
                {(() => {
                  const bc = worldToSvg(0, -0.9);
                  const hw = metersToSvgR(3.0) * 0.5;
                  return (
                    <g transform={`translate(${bc.x} ${bc.y})`}>
                      <line x1={-hw} y1={0} x2={hw} y2={0} stroke={boostCleared ? '#4ade80' : '#f59e0b'} strokeWidth="6" strokeLinecap="round" />
                      <polygon points="0,12 -6,3 6,3" fill={boostCleared ? '#4ade80' : '#f59e0b'} />
                      <text x="0" y="-9" textAnchor="middle" fill="#fde68a" fontSize="9.5" fontWeight="800">
                        {boostCleared ? '✓ BOOST' : 'BOOST ↓'}
                      </text>
                    </g>
                  );
                })()}
                <rect
                  x={padSvg.x - 24}
                  y={padSvg.y - 24}
                  width="48"
                  height="48"
                  rx="8"
                  fill={stage === 3 ? 'rgba(34,197,94,0.34)' : 'rgba(34,197,94,0.14)'}
                  stroke="#22c55e"
                  strokeWidth="2.5"
                  strokeDasharray={stage === 3 ? undefined : '5 3'}
                />
                {dwellProgress > 0 && (
                  <circle
                    cx={padSvg.x}
                    cy={padSvg.y}
                    r="30"
                    fill="none"
                    stroke="#facc15"
                    strokeWidth="4"
                    strokeDasharray={dwellCirc}
                    strokeDashoffset={dwellCirc * (1 - dwellProgress)}
                    transform={`rotate(-90 ${padSvg.x} ${padSvg.y})`}
                  />
                )}
                <text x={padSvg.x} y={padSvg.y + 4} textAnchor="middle" fill="#fff" fontSize="11" fontWeight="900">
                  {stage === 3 ? '🏁 DONE' : dwellProgress > 0 ? `${Math.round(dwellProgress * 100)}%` : '800ms'}
                </text>
              </g>
            </>
          ) : (
            generatedPattern.all.map((cp) => {
              const p = worldToSvg(cp.dx, cp.dz);
              const inLod = lodIdSet.has(cp.id);
              return (
                <circle
                  key={cp.id}
                  cx={p.x}
                  cy={p.y}
                  r={inLod ? 4.8 : 2.1}
                  fill={inLod ? '#00f0ff' : '#475569'}
                  fillOpacity={inLod ? 0.92 : 0.45}
                />
              );
            })
          )}

          <circle cx={runnerPt.x} cy={runnerPt.y} r="8.5" fill="#ffffff" stroke="#060a14" strokeWidth="2.5" />
        </svg>

        <div className="demo-action-row">
          <button type="button" className="play-btn primary sm" data-testid="lcr-auto-walk-btn" onClick={handleAutoWalk}>
            ▶ Auto-Walk Sim
          </button>
          <button type="button" className="play-btn ghost sm" data-testid="lcr-reverse-btn" onClick={handleTestReverse}>
            ↩ Reverse Crossing
          </button>
          <button type="button" className="play-btn ghost sm" onClick={resetCircuit}>
            ↺ Reset{cooldownSec > 0 ? ` (${cooldownSec}s cd)` : ''}
          </button>
        </div>

        <label className="play-range">
          <span>Land Footprint: <strong>{footprintM}m → Stage 1: {stage1LimitSec}s · Stage 2: {stage2LimitSec}s</strong></span>
          <input type="range" min={10} max={50} step={2} value={footprintM} onChange={(e) => setFootprintM(Number(e.target.value))} />
        </label>

        <div className={`play-banner ${wrongWayFlash ? 'warn' : stage === 3 ? 'ok' : 'info'}`}>{statusMsg}</div>
      </div>

      <div className="demo-sidebar">
        <div className="demo-card">
          <h4>Pattern Generators &amp; Spatial LOD</h4>
          <p className="demo-muted">
            Preview one-click bulk generators (auto-chunked at 200/batch on live Lands). Drag on the track to watch Spatial LOD mount at most <code>19</code> meshes (closest 16 + next 3 ordered).
          </p>
          <div className="play-seg">
            {['course', 'ring', 'spiral', 'grid'].map((k) => (
              <button
                key={k}
                type="button"
                data-testid={`lcr-pattern-${k}`}
                className={patternKind === k ? 'is-on' : ''}
                onClick={() => setPatternKind(k)}
              >
                {k === 'course' ? '2-Stage' : k[0].toUpperCase() + k.slice(1)}
              </button>
            ))}
          </div>
          {patternKind !== 'course' && (
            <div className="demo-action-row">
              {[12, 60, 240].map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  className={`play-btn xs ${patternCount === cnt ? 'primary' : 'ghost'}`}
                  onClick={() => setPatternCount(cnt)}
                >
                  {cnt} gates
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="demo-card">
          <div className="demo-prop-top">
            <h4>Offline <code>passNonce</code> Queue</h4>
            <span className="demo-pill subtle">{nonceQueue.length} queued · {flushedCount} synced</span>
          </div>
          <label className="play-check">
            <input
              type="checkbox"
              data-testid="lcr-offline-toggle"
              checked={offlineDip}
              onChange={(e) => setOfflineDip(e.target.checked)}
            />
            <span>Simulate offline signal dip (buffer crossings locally)</span>
          </label>
          {nonceQueue.length > 0 && (
            <div className="demo-fit-box mono" style={{ fontSize: 11 }}>
              {nonceQueue.slice(-4).map((q) => (
                <div key={q.nonce} className="demo-prop-top">
                  <span>{q.label}</span>
                  <span>{q.nonce}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="demo-card" data-testid="lcr-leaderboard-card">
          <div className="demo-prop-top">
            <h4>Top-10 IRL Leaderboard</h4>
            <span className="demo-pill subtle">Opt-in · Public / Anon</span>
          </div>
          <div className="demo-lb-list">
            {SEED_LEADERBOARD.map((row) => (
              <div key={row.rank} className="demo-lb-row">
                <span className="mono">#{row.rank}</span>
                <strong>{row.displayName}</strong>
                <span className="play-hint">{row.anonymized ? 'private' : 'public'}</span>
                <span className="mono" style={{ marginLeft: 'auto', color: '#7dd3fc' }}>{fmtMs(row.totalMs)}</span>
              </div>
            ))}
            {stage === 3 && (
              <div className="demo-lb-row is-sim">
                <span className="mono">SIM</span>
                <strong>You (demo only)</strong>
                <span className="play-hint">not ranked IRL</span>
                <span className="mono" style={{ marginLeft: 'auto' }}>{fmtMs(stage1Ms + stage2Ms)}</span>
              </div>
            )}
          </div>
          <p className="play-hint">
            Live boards show <code>@handle</code> for public profiles and <code>Runner #N</code> for private profiles. <code>preview_sim</code>, 2D GPS shadow runs, and AI agents are excluded.
          </p>
        </div>
      </div>
    </div>
  );
}
