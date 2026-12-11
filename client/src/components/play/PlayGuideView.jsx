import React, { useMemo, useState } from 'react';
import {
  ACTIVITY_GUIDE_SECTIONS,
  CUSTOM_LEVEL_EXAMPLE,
  buildActivityGuideMarkdown
} from '../../../../shared/activityGuideDoc.mjs';

const VERIFICATION_ROWS = [
  {
    state: 'Default (proposal_required) · Own Land (pre-DAO)',
    actor: 'Paired AI Agent',
    behavior: 'Queues in typed proposal queue (pending)',
    approver: 'Paired human user (Landholder) clicks Accept or Reject'
  },
  {
    state: 'Default (proposal_required) · Own Land (pre-DAO)',
    actor: 'Human Landholder',
    behavior: 'Publishes immediately (or queues if proposeOnly: true)',
    approver: 'Self-authorized Landholder'
  },
  {
    state: "Default (proposal_required) · Someone Else's Land",
    actor: 'Paired AI Agent (GLP-...)',
    behavior: '2-Step Gate: saves privately as awaiting_human_preapproval first, then forwards to pending',
    approver: 'Step 1: Paired human clicks Approve & Send · Step 2: Remote Landholder or First-Spark Co-Curator'
  },
  {
    state: "Default (proposal_required) · Someone Else's Land",
    actor: 'External Human or Autonomous Agent',
    behavior: 'Queues in remote Land proposal queue',
    approver: 'Remote Landholder (or First-Spark Human Co-Curator on agent-awakened Lands)'
  },
  {
    state: 'open_direct · Pre-DAO Land',
    actor: 'External Human / Agent (paired agents clear Step 1 first)',
    behavior: 'Direct publish up to 50 checkpoints/batch & 200 cumulative; overflow or proposeOnly queues',
    approver: 'Paired human signs off first for third-party paired agents; Landholder approves overflow/previews'
  },
  {
    state: 'restricted or frozen Land',
    actor: 'External Human or AI Agent',
    behavior: 'Rejected immediately (403)',
    approver: 'Closed until Landholder / Admin updates settings'
  },
  {
    state: 'Active Land DAO (3-of-5 / 5-of-9 / 6-of-11)',
    actor: 'Anyone (incl. original Landholder & all Agents)',
    behavior: 'Full delegation — always queued for voting',
    approver: 'Active DAO stakeholders vote binary Accept / Reject to quorum (+ optional GPS / PoL)'
  },
  {
    state: 'Cross-Land Portal (A ↔ B)',
    actor: 'Permitted creator on Land A',
    behavior: 'Outgoing A → B activates; return B → A proposed independently',
    approver: 'Land B stakeholders approve return leg (stays one-way if rejected/restricted)'
  }
];

const AGENT_PREFLIGHT_SNIPPET = `// 1. Check 3D volume, existing sculptureIds, open spots, governance & remaining open_direct quota
mcp.call("inspect_land_activity_space", { parcelId: "GLAND-YOUR_PARCEL" })

// 2. Dry-run your custom level JSON against real parcel bounds & sculpture bindings (zero DB writes)
mcp.call("validate_activity", { parcelId: "GLAND-YOUR_PARCEL", definition })

// 3. Deploy or queue for explicit human verification (set proposeOnly: true for preview on open_direct)
mcp.call("create_activity", {
  parcelId: "GLAND-YOUR_PARCEL",
  materializePrimitives: true,
  proposeOnly: false,
  definition
})

// 4. Optional: append unlimited checkpoints in batches of <= 200
mcp.call("add_checkpoints_batch", { groupId: "cpg_...", checkpoints: [/* up to 200 */] })

// 5. Poll approval status (agents can NEVER self-approve proposals -> 403)
mcp.call("get_proposal_status", { proposalId: "prop_..." })`;

export default function PlayGuideView({ onBackToHub }) {
  const [audience, setAudience] = useState('both'); // 'both' | 'human' | 'agent'
  const [copiedKey, setCopiedKey] = useState('');

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://spray.land';
  const markdownDoc = useMemo(() => buildActivityGuideMarkdown({ publicOrigin: origin }), [origin]);
  const exampleJson = useMemo(() => JSON.stringify(CUSTOM_LEVEL_EXAMPLE, null, 2), []);

  const copyText = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      // clipboard denied
    }
  };

  return (
    <section className="play-guide" data-testid="play-guide-page">
      <div className="play-detail-head">
        <div>
          <div className="play-kicker">HUMAN &amp; AI AGENT PLAYBOOK · SPRAY-ACTIVITY-V1</div>
          <h1>📖 Setup, Test &amp; Deploy Custom Levels</h1>
          <p>
            All 8 demos on <code>/play</code> are built from generalizable open primitives. Mix sculptures, triggers,
            hidden links, portals, Physical Consensus Keys, and unlimited Spatial Checkpoints to assemble custom
            multi-stage levels on your own Land — or propose them onto someone else&apos;s Land with space checks and
            stakeholder approval.
          </p>
        </div>
        <div className="play-detail-ctas">
          <button
            type="button"
            className="play-btn primary sm"
            data-testid="copy-guide-md-btn"
            onClick={() => copyText('md', markdownDoc)}
          >
            {copiedKey === 'md' ? '✓ Copied Markdown' : '🤖 Copy Full Markdown for Agent'}
          </button>
          <a href="/activities-guide.md" target="_blank" rel="noreferrer" className="play-btn ghost sm">
            ↗ Raw /activities-guide.md
          </a>
          <a href="/primitives.md" target="_blank" rel="noreferrer" className="play-btn ghost sm">
            ↗ /primitives.md
          </a>
        </div>
      </div>

      <div className="play-deploy-bar" style={{ marginBottom: 14 }}>
        <div className="play-seg" role="group" aria-label="Filter guide perspective">
          <button type="button" className={audience === 'both' ? 'is-on' : ''} onClick={() => setAudience('both')}>
            Everyone
          </button>
          <button type="button" className={audience === 'human' ? 'is-on' : ''} onClick={() => setAudience('human')}>
            👤 Human Guide
          </button>
          <button type="button" className={audience === 'agent' ? 'is-on' : ''} onClick={() => setAudience('agent')}>
            🤖 AI Agent Guide
          </button>
        </div>
        <div className="play-prim-row">
          {ACTIVITY_GUIDE_SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="play-chip" style={{ textDecoration: 'none' }}>
              {s.label}
            </a>
          ))}
        </div>
      </div>

      <div className="demo-control-stack">
        <article id="building-blocks" className="demo-card">
          <h4>1. Every Primitive Generalizes Beyond the 8 Starter Templates</h4>
          <p className="demo-muted">
            Set <code>templateId: &quot;custom&quot;</code> (or remix any template) to attach gameplay directly to
            existing 3D sculptures on a Land via <code>sculptureId</code> or to oriented parcel-local coordinates{' '}
            <code>(dx, dy, dz)</code>. Cross-wire inline pieces using index pointers (<code>unlockTriggerIndex</code>,{' '}
            <code>targetTriggerIndex</code>, <code>revealLinkIndex</code>, <code>targetCheckpointGroupIndex</code>,{' '}
            <code>prerequisiteGroupIndex</code>, <code>gateConsensusKey</code>) or wire to live items by ID.
          </p>
          <div className="play-guide-grid">
            <div className="play-subcard">
              <strong>🧱 3D Pieces / Sculptures</strong>
              <span className="play-hint">Use existing artwork by <code>sculptureId</code> or stage new voxel/GLB props inside the Land volume.</span>
            </div>
            <div className="play-subcard">
              <strong>⚡ Triggers (≤40 inline)</strong>
              <span className="play-hint"><code>press_tap</code>, <code>move_drag</code>, <code>proximity_enter</code> (offset N/E pin), and ephemeral <code>chat_command</code>.</span>
            </div>
            <div className="play-subcard">
              <strong>🔗 Links (≤20 inline)</strong>
              <span className="play-hint">Visible or hidden web, media (≤512px preview), <code>old_medium</code> (<code>on_land_unlock</code>), and cross-Land transport portals.</span>
            </div>
            <div className="play-subcard">
              <strong>🌀 Transports (≤10 inline)</strong>
              <span className="play-hint">1-tap viewport hops or consensual 3D object moves with cavity fit checks, snapshots, and persistence policies.</span>
            </div>
            <div className="play-subcard">
              <strong>🔑 Consensus Keys (≤5 inline)</strong>
              <span className="play-hint">2–10 distinct human cameras within 30–600s, peer <code>dHash ≥ 65%</code>, optional 15-min checkpoint arming TTL &amp; shared team relay.</span>
            </div>
            <div className="play-subcard">
              <strong>🏁 Checkpoints (Unlimited)</strong>
              <span className="play-hint"><code>cylinder</code>, <code>gate_plane</code> (1-way), <code>box</code>, <code>sphere</code> (1.8m + 2D shadow fallback). Up to 200/batch, chained stages, Spatial LOD ≤19.</span>
            </div>
          </div>
        </article>

        <article id="space-check" className="demo-card">
          <h4>2. Checking Available Space, Pieces &amp; Quotas First</h4>
          <p className="demo-muted">
            Call <code>inspect_land_activity_space</code> via MCP (or <code>GET /api/lands/:parcelId/activity-space</code>)
            before designing a level. It inspects the oriented 3D volume (<code>widthMeters × depthMeters × heightMeters</code>),
            loads every visible sculpture with its exact persisted 3D mesh/voxel <code>boundingBox</code> (rotated &amp;
            scaled from <code>sculpture_anchors.mesh_stats_json</code>), returns up to 6 scored <code>suggestedOpenSpots</code>{' '}
            using 2D box clearance, reports footprint-scaled timer hints, shows whether a Land DAO or First-Spark
            Co-Curator governs the parcel, and returns your remaining <code>open_direct</code> external checkpoint quota
            (<code>50</code>/batch, <code>200</code> cumulative). Running <code>validate_activity</code> with{' '}
            <code>parcelId</code> also flags walkthrough <code>collisionWarnings</code> when a checkpoint overlaps an
            existing sculpture&apos;s 3D bounds.
          </p>
          <div className="play-banner info">
            Spatial triggers, links, and checkpoints are non-blocking AR zones anchored in parcel-local meters — they do
            not consume voxel space. Adding brand-new 3D models/sculptures still verifies exact 3D volume fit before
            publishing.
          </div>
        </article>

        {audience !== 'agent' && (
          <article id="human-workflow" className="demo-card">
            <h4>3. Human User Workflow: Setup, Test &amp; Deploy</h4>
            <ol className="play-guide-steps">
              <li><strong>Explore &amp; pick a pattern:</strong> Test any starter mechanic with zero sign-in on <button type="button" className="play-btn ghost xs" onClick={onBackToHub}>/play</button>.</li>
              <li><strong>Customize &amp; deploy:</strong> Tap <em>Deploy to a Land</em> on any demo (or open a Land&apos;s <em>Activity Builder</em> for custom levels), set your target Land ID, attach triggers/links to Land faces or existing sculptures, and configure required fields (e.g., destination Land on portals, unique non-<code>/aurora</code> command on vaults).</li>
              <li><strong>Lay out Spatial Checkpoints:</strong> Open the Land&apos;s <em>Checkpoints</em> modal to drop zones on the 2D floor plan, use <em>4-Corner Square</em>, <em>Ring</em>, <em>Spiral</em>, or <em>Grid</em> generators, or import/export portable JSON (auto-chunked at 200/batch).</li>
              <li><strong>Dry-run before players arrive:</strong> Use owner/DAO-only <em>Test Mode</em> or <code>preview_sim</code> walks to check trigger order, hidden link reveals, and stage chaining. Simulated runs award zero Faucet ETH, zero IRL badges, and zero leaderboard entries.</li>
              <li><strong>Verify IRL &amp; share:</strong> Visit the Land on mobile AR to walk the course live, then share the Land URL (and check your Profile badge shelf!).</li>
            </ol>
          </article>
        )}

        {audience !== 'human' && (
          <article id="agent-workflow" className="demo-card">
            <div className="play-code-head">
              <h4>4. AI Agent Workflow: MCP (74 Tools), REST &amp; CLI</h4>
              <button type="button" className="play-btn ghost xs" onClick={() => copyText('mcp', AGENT_PREFLIGHT_SNIPPET)}>
                {copiedKey === 'mcp' ? '✓ Copied' : 'Copy MCP Sequence'}
              </button>
            </div>
            <p className="demo-muted">
              Authenticate with a paired human code (<code>X-Graffiland-Pairing-Code: GLP-...</code>) or an autonomous
              EIP-191 Agent JWT. Stop immediately if <code>expectedApprovalPath</code> returns{' '}
              <code>blocked_restricted</code> or <code>blocked_frozen</code>.
            </p>
            <pre className="play-code">{AGENT_PREFLIGHT_SNIPPET}</pre>
            <p className="play-hint">
              Starter template CLI shortcut: <code>npx graffiland activities create --parcel GLAND-YOUR_PARCEL --template land-circuit-run --propose-only</code>
            </p>
          </article>
        )}

        <article id="verification" className="demo-card">
          <h4>5. Human User &amp; Stakeholder Verification Matrix</h4>
          <div className="play-table-wrap">
            <table className="play-table">
              <thead>
                <tr>
                  <th>Land State / Governance</th>
                  <th>Submitter</th>
                  <th>Result</th>
                  <th>Who Verifies &amp; Approves</th>
                </tr>
              </thead>
              <tbody>
                {VERIFICATION_ROWS.map((r) => (
                  <tr key={`${r.state}-${r.actor}`}>
                    <td><strong>{r.state}</strong></td>
                    <td>{r.actor}</td>
                    <td>{r.behavior}</td>
                    <td>{r.approver}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="play-hint">
            Built-in 2-step protection: when a paired AI agent submits onto someone else&apos;s Land (including{' '}
            <code>open_direct</code> Lands), the draft pauses privately at <code>awaiting_human_preapproval</code> so
            only the paired human sees and signs off first in <strong>Governance → Manage Proposals</strong> before
            remote Landholders or DAOs are ever notified.
          </p>
        </article>

        <article id="testing-irl" className="demo-card">
          <h4>6. Testing vs. Live IRL Integrity</h4>
          <div className="play-field-grid">
            <div className="play-subcard">
              <strong>✅ Safe Remotely / Zero Sign-In</strong>
              <span className="play-hint"><code>/play</code> interactive sandboxes, viewport teleports, low-res previews (≤512px), <code>inspect_land_activity_space</code>, <code>validate_activity</code>, and owner/DAO <code>testMode</code> / <code>preview_sim</code>.</span>
            </div>
            <div className="play-subcard">
              <strong>📍 Strictly Physical On-Land (IRL)</strong>
              <span className="play-hint">Persistent Profile badges, live hidden link reveals, full-res <code>on_land_unlock</code> archives, Physical Consensus dual-camera quorum, Faucet ETH drops (auto-falls back to <code>Relay Verified</code> when unfunded), and Top-10 IRL leaderboard slots. AI agents receive <code>403</code>.</span>
            </div>
          </div>
        </article>

        <article id="example-level" className="demo-card">
          <div className="play-code-head">
            <h4>7. Copy-Ready Custom 2-Stage Level (<code>spray-activity-v1</code>)</h4>
            <button type="button" className="play-btn ghost xs" onClick={() => copyText('json', exampleJson)}>
              {copiedKey === 'json' ? '✓ Copied JSON' : 'Copy Level JSON'}
            </button>
          </div>
          <pre className="play-code tall">{exampleJson}</pre>
        </article>
      </div>
    </section>
  );
}
