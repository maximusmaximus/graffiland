import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { resolveApiUrl } from '../utils/api.js';
import { setDefaultChainContext } from '../utils/chainLinks.js';
import { copyToClipboard } from '../utils/clipboard.js';
import BrandLogo from './BrandLogo.jsx';
import EthAddressBadge from './EthAddressBadge.jsx';

const TIER_OPTIONS = [
  { id: 'built', label: 'Built Lands (Default)', hint: 'Permanent IRL + any active land with art' },
  { id: 'permanent', label: 'Permanent IRL Only', hint: 'Human IRL art-minted lands with no timer' },
  { id: 'all-active', label: 'All Active Lands', hint: 'Includes empty unbuilt pre-claimed lands' }
];

const TIER_META = {
  permanent_irl: { label: 'Permanent IRL', color: '#ff3e7f', badgeClass: 'is-perm' },
  built_active: { label: 'Built Active', color: '#00f5d4', badgeClass: 'is-built' },
  empty_unbuilt: { label: 'Empty Unbuilt', color: '#ffd166', badgeClass: 'is-empty' },
  excluded: { label: 'Excluded', color: '#64748b', badgeClass: 'is-excl' }
};

const ASSET_TYPE_LABELS = {
  sculpture: 'Sculpture (GLAND)',
  land_deed: 'Land Deed (SLAND)',
  camera_snapshot: 'Snapshot (SSNAP)',
  land_awakening: 'IRL Awakening'
};

function fmtNum(val) {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US');
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short'
  });
}

function formatCountdown(targetIso, nowMs) {
  const ts = Date.parse(String(targetIso || ''));
  if (!Number.isFinite(ts)) return '';
  const diff = ts - nowMs;
  if (diff <= 0) return 'Snapshot window reached';
  const totalSec = Math.floor(diff / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m ${s}s`;
}

function getInitialQueryParam() {
  if (typeof window === 'undefined') return '';
  try {
    const sp = new URLSearchParams(window.location.search);
    return String(sp.get('q') || sp.get('wallet') || sp.get('parcel') || '').trim();
  } catch {
    return '';
  }
}

/**
 * Dedicated Mainnet Snapshot Hub served at https://snapshot.spray.land (and /snapshot).
 * Shows live Robinhood Chain Testnet (46630) readiness & eligibility today and automatically
 * promotes live Robinhood Chain Mainnet (4663) blockchain + platform usage stats upon cutover.
 */
export default function SnapshotPage({ initialData = null }) {
  const [data, setData] = useState(initialData);
  const [loading, setLoading] = useState(!initialData);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [tier, setTier] = useState(initialData?.selectedTier || 'built');
  const [contractTab, setContractTab] = useState('mainnet');
  const [lookupInput, setLookupInput] = useState(() => initialData?.lookup?.query || getInitialQueryParam());
  const [activeQuery, setActiveQuery] = useState(() => initialData?.lookup?.query || getInitialQueryParam());
  const [walletStatus, setWalletStatus] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const flashCopy = useCallback(async (key, text) => {
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? '' : curr));
    }, 1800);
  }, []);

  const fetchSnapshot = useCallback(async ({ nextTier, nextQuery, silent = false } = {}) => {
    const useTier = nextTier || tier;
    const useQuery = nextQuery !== undefined ? nextQuery : activeQuery;
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (useTier && useTier !== 'built') qs.set('tier', useTier);
      if (useQuery) qs.set('q', useQuery);
      const url = resolveApiUrl(`/api/public/snapshot${qs.toString() ? `?${qs.toString()}` : ''}`);
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const payload = await res.json();
      setData(payload);
      const activeNet =
        payload.activeNetwork === 'mainnet' ? payload.networks?.mainnet : payload.networks?.testnet;
      if (activeNet) setDefaultChainContext({ network: activeNet });
      if (typeof document !== 'undefined') {
        document.title = payload.mainnet?.live
          ? 'SPRAY.LAND — Robinhood Chain Mainnet Live & Snapshot'
          : 'SPRAY.LAND — Mainnet Snapshot Hub';
      }
    } catch (err) {
      setError(err?.message || 'Unable to load live snapshot stats right now.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tier, activeQuery]);

  useEffect(() => {
    if (initialData) {
      const activeNet =
        initialData.activeNetwork === 'mainnet'
          ? initialData.networks?.mainnet
          : initialData.networks?.testnet;
      if (activeNet) setDefaultChainContext({ network: activeNet });
      return;
    }
    fetchSnapshot({ nextTier: tier, nextQuery: activeQuery });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!data?.targetSnapshotAt) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [data?.targetSnapshotAt]);

  const handleSelectTier = (nextTier) => {
    setTier(nextTier);
    if (!initialData) {
      fetchSnapshot({ nextTier, nextQuery: activeQuery, silent: true });
    }
  };

  const handleLookupSubmit = (e) => {
    e.preventDefault();
    const cleaned = lookupInput.trim();
    setActiveQuery(cleaned);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (cleaned) url.searchParams.set('q', cleaned);
      else url.searchParams.delete('q');
      url.searchParams.delete('wallet');
      url.searchParams.delete('parcel');
      window.history.replaceState({}, '', url.toString());
    }
    if (!initialData) {
      fetchSnapshot({ nextTier: tier, nextQuery: cleaned, silent: true });
    }
  };

  const handleClearLookup = () => {
    setLookupInput('');
    setActiveQuery('');
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('q');
      url.searchParams.delete('wallet');
      url.searchParams.delete('parcel');
      window.history.replaceState({}, '', url.toString());
    }
    if (!initialData) {
      fetchSnapshot({ nextTier: tier, nextQuery: '', silent: true });
    }
  };

  const handleAddRobinhoodMainnet = async () => {
    const net = data?.networks?.mainnet || {
      chainId: 4663,
      name: 'Robinhood Chain',
      rpcUrl: 'https://rpc.mainnet.chain.robinhood.com',
      explorerUrl: 'https://robinhoodchain.blockscout.com',
      nativeCurrency: 'ETH'
    };
    const eth = typeof window !== 'undefined' ? window.ethereum : null;
    if (!eth?.request) {
      await flashCopy('rpc-fallback', net.rpcUrl);
      setWalletStatus('No browser wallet detected — copied Mainnet RPC URL (Chain ID 4663).');
      return;
    }
    try {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: `0x${Number(net.chainId).toString(16)}`,
            chainName: net.name,
            nativeCurrency: { name: 'Ether', symbol: net.nativeCurrency || 'ETH', decimals: 18 },
            rpcUrls: [net.rpcUrl],
            blockExplorerUrls: [net.explorerUrl]
          }
        ]
      });
      setWalletStatus('Robinhood Chain Mainnet (4663) added to your wallet.');
    } catch (err) {
      setWalletStatus(err?.message || 'Wallet prompt dismissed.');
    }
  };

  const isMainnetLive = Boolean(data?.mainnet?.live);
  const tn = data?.testnet;
  const mn = data?.mainnet;
  const usage = data?.usage;
  const activeTierPreview = data?.tierPreviews?.[tier] || data?.tierPreviews?.built || null;
  const countdown = data?.targetSnapshotAt ? formatCountdown(data.targetSnapshotAt, nowMs) : '';

  const totalTierParcels = useMemo(() => {
    if (!tn?.tierCounts) return 0;
    return (
      (tn.tierCounts.permanent_irl || 0) +
      (tn.tierCounts.built_active || 0) +
      (tn.tierCounts.empty_unbuilt || 0) +
      (tn.tierCounts.excluded || 0)
    );
  }, [tn]);

  const weeklyMax = useMemo(() => {
    const rows = usage?.weeklyGrowth || [];
    return rows.reduce((mx, r) => Math.max(mx, r.artworks || 0, r.lands || 0), 1);
  }, [usage]);

  const contractRows =
    contractTab === 'testnet' ? data?.contracts?.testnet || [] : data?.contracts?.mainnet || [];

  const verifyCmd = [
    'git clone https://github.com/maximusmaximus/sprayland-snapshot.git',
    'cd sprayland-snapshot',
    `node scripts/verify-snapshot.mjs snapshots/${isMainnetLive ? 'mainnet-genesis' : 'testnet-preview'}`
  ].join('\n');

  const mainnetStatsSection = data ? (
    <section
      className={`snap-section${isMainnetLive ? ' is-featured-mainnet' : ''}`}
      data-testid="snapshot-mainnet-section"
    >
      <div className="snap-section-head">
        <div>
          <span className="snap-eyebrow">Robinhood Chain Mainnet · Chain ID 4663 (0x1237)</span>
          <h2>
            {isMainnetLive
              ? 'Live Mainnet Blockchain Stats'
              : 'Mainnet Readiness & Live Chain Feed'}
          </h2>
        </div>
        <div className="snap-head-meta mono">
          <span className={`snap-dot ${data.networks?.mainnet?.rpc?.reachable ? 'is-up' : 'is-dim'}`} />
          {data.networks?.mainnet?.rpc?.blockNumber != null
            ? `Block #${fmtNum(data.networks.mainnet.rpc.blockNumber)}`
            : 'RPC standby'}
          {data.networks?.mainnet?.rpc?.gasPriceGwei != null
            ? ` · ${data.networks.mainnet.rpc.gasPriceGwei} gwei`
            : ''}
        </div>
      </div>

      {!isMainnetLive && (
        <p className="snap-subnote">
          These cards switch automatically to live Mainnet totals the moment cutover completes
          (<code>ROBINHOOD_NETWORK = mainnet</code>), alongside the frozen Testnet Genesis baseline.
        </p>
      )}

      <div className="snap-kpi-grid">
        <div className="snap-kpi">
          <span className="snap-kpi-label">Latest Block (4663)</span>
          <strong className="snap-kpi-value mono">
            {mn.latestBlockNumber != null ? `#${fmtNum(mn.latestBlockNumber)}` : '—'}
          </strong>
          <span className="snap-kpi-sub">
            {mn.genesisBlockNumber
              ? `Genesis block #${fmtNum(mn.genesisBlockNumber)}`
              : 'Arbitrum Orbit Ethereum L2'}
          </span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Contracts Deployed</span>
          <strong className="snap-kpi-value mono">
            {mn.contractsDeployed} / {mn.contractsTotal}
          </strong>
          <span className="snap-kpi-sub">{mn.contractsVerified} verified on Blockscout</span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Sculptures (GLAND)</span>
          <strong className="snap-kpi-value mono">{fmtNum(mn.sculpturesTotal)}</strong>
          <span className="snap-kpi-sub">
            {fmtNum(mn.genesisSculpturesMigrated)} genesis · +{fmtNum(mn.postGenesisSculpturesMinted)} new
          </span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Land Deeds (SLAND)</span>
          <strong className="snap-kpi-value mono">{fmtNum(mn.landDeedsTotal)}</strong>
          <span className="snap-kpi-sub">{fmtNum(mn.landAwakeningsAnchored)} IRL awakenings anchored</span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Camera Snapshots (SSNAP)</span>
          <strong className="snap-kpi-value mono">{fmtNum(mn.cameraSnapshotsTotal)}</strong>
          <span className="snap-kpi-sub">{fmtNum(mn.genesisSnapshotsMigrated)} migrated at genesis</span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Transfers &amp; Volume</span>
          <strong className="snap-kpi-value mono">{fmtNum(mn.totalOnChainTransfers)}</strong>
          <span className="snap-kpi-sub">{mn.marketplaceVolumeEth} ETH volume · {mn.activeDaos} DAOs</span>
        </div>
      </div>

      {isMainnetLive && tn && (
        <div className="snap-compare-strip">
          <div className="snap-compare-item">
            <span className="snap-kpi-label">Sculptures vs. Genesis</span>
            <strong className="mono">
              {fmtNum(mn.genesisSculpturesMigrated)} → {fmtNum(mn.sculpturesTotal)}{' '}
              <span className="snap-delta">+{fmtNum(mn.postGenesisSculpturesMinted)}</span>
            </strong>
          </div>
          <div className="snap-compare-item">
            <span className="snap-kpi-label">Genesis Cutover Date</span>
            <strong className="mono">{fmtDate(mn.genesisAt)}</strong>
          </div>
          <div className="snap-compare-item">
            <span className="snap-kpi-label">Gas Price</span>
            <strong className="mono">
              {mn.gasPriceGwei != null ? `${mn.gasPriceGwei} gwei` : '—'}
            </strong>
          </div>
        </div>
      )}
    </section>
  ) : null;

  const testnetStatsSection = data && tn ? (
    <section className="snap-section" data-testid="snapshot-testnet-section">
      <div className="snap-section-head">
        <div>
          <span className="snap-eyebrow">Robinhood Chain Testnet · Chain ID 46630</span>
          <h2>{isMainnetLive ? 'Testnet Genesis Archive Baseline' : 'Live Testnet Snapshot Stats'}</h2>
        </div>
        <div className="snap-head-meta mono">
          <span className={`snap-dot ${data.networks?.testnet?.rpc?.reachable ? 'is-up' : 'is-dim'}`} />
          {data.networks?.testnet?.rpc?.blockNumber != null
            ? `Block #${fmtNum(data.networks.testnet.rpc.blockNumber)}`
            : 'RPC standby'}
        </div>
      </div>

      <div className="snap-tier-switcher" role="group" aria-label="Snapshot inclusion tier preview">
        {TIER_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`snap-tier-btn${tier === opt.id ? ' is-active' : ''}`}
            data-testid={`snapshot-tier-btn-${opt.id}`}
            onClick={() => handleSelectTier(opt.id)}
          >
            <span>{opt.label}</span>
            <small>{opt.hint}</small>
          </button>
        ))}
      </div>

      <div className="snap-kpi-grid">
        <div className="snap-kpi is-accent">
          <span className="snap-kpi-label">Eligible Lands ({tier})</span>
          <strong className="snap-kpi-value mono">
            {fmtNum(activeTierPreview?.eligibleParcels)}
          </strong>
          <span className="snap-kpi-sub">
            of {fmtNum(tn.totalParcels)} scanned · {fmtNum(tn.agentStewardLands)} agent-stewarded
          </span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Eligible Sculptures</span>
          <strong className="snap-kpi-value mono">
            {fmtNum(activeTierPreview?.eligibleSculptures)}
          </strong>
          <span className="snap-kpi-sub">
            {fmtNum(activeTierPreview?.eligibleSculpturesOnChain)} on-chain +{' '}
            {fmtNum(activeTierPreview?.eligibleSculpturesPreChainWithIpfs)} pre-chain (IPFS ready)
          </span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Total Active Artworks</span>
          <strong className="snap-kpi-value mono">{fmtNum(tn.activeSculptures)}</strong>
          <span className="snap-kpi-sub">
            {fmtNum(tn.artworkBreakdown.customGlb)} custom GLB ·{' '}
            {fmtNum(tn.artworkBreakdown.catalogGlb)} catalog ·{' '}
            {fmtNum(tn.artworkBreakdown.voxel)} voxel ({fmtNum(tn.artworkBreakdown.totalVoxels)} blocks)
          </span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Land Deeds &amp; Snapshots</span>
          <strong className="snap-kpi-value mono">
            {fmtNum(tn.eligibleLandDeeds)} / {fmtNum(tn.eligibleCameraSnapshots)}
          </strong>
          <span className="snap-kpi-sub">
            {fmtNum(tn.landDeeds)} total deeds · {fmtNum(tn.cameraSnapshots)} total snapshots
          </span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Unique Recipient Wallets</span>
          <strong className="snap-kpi-value mono">
            {fmtNum(activeTierPreview?.uniqueWallets)}
          </strong>
          <span className="snap-kpi-sub">Includes artists, stewards &amp; holders</span>
        </div>
        <div className="snap-kpi">
          <span className="snap-kpi-label">Est. Genesis Replay</span>
          <strong className="snap-kpi-value mono">{fmtNum(tn.totalReplayTransactions)} txs</strong>
          <span className="snap-kpi-sub">
            Buffer: ≥ {tn.recommendedRelayerEthBuffer} ETH (6 contracts + replay)
          </span>
        </div>
      </div>

      {/* Tier distribution bar */}
      <div className="snap-tier-bar-card">
        <div className="snap-tier-bar" role="img" aria-label="Land eligibility distribution">
          {Object.entries(TIER_META).map(([key, meta]) => {
            const count = tn.tierCounts?.[key] || 0;
            const pct = totalTierParcels > 0 ? (count / totalTierParcels) * 100 : 0;
            if (pct <= 0) return null;
            return (
              <span
                key={key}
                className="snap-tier-seg"
                style={{ width: `${pct}%`, background: meta.color }}
                title={`${meta.label}: ${count} (${pct.toFixed(1)}%)`}
              />
            );
          })}
        </div>
        <div className="snap-tier-legend">
          {Object.entries(TIER_META).map(([key, meta]) => (
            <span key={key} className="snap-legend-item">
              <span className="snap-legend-swatch" style={{ background: meta.color }} />
              <span>{meta.label}:</span>
              <strong className="mono">{fmtNum(tn.tierCounts?.[key] || 0)}</strong>
            </span>
          ))}
        </div>
        {tn.openMarketplaceListings + tn.openLandListings > 0 && (
          <div className="snap-inline-warn">
            ⚠️ {fmtNum(tn.openMarketplaceListings)} open sculpture listing(s) and{' '}
            {fmtNum(tn.openLandListings)} open land deed listing(s) will be expired cleanly during
            the freeze window before Mainnet cutover.
          </div>
        )}
      </div>
    </section>
  ) : null;

  return (
    <div className="snap-page" data-testid="snapshot-portal-page">
      <header className="snap-topbar">
        <div className="snap-topbar-inner">
          <a href="https://spray.land" className="snap-brand-link">
            <BrandLogo variant="lockup" height={24} />
            <span className="snap-host-tag mono">snapshot</span>
          </a>
          <nav className="snap-nav" aria-label="Snapshot Hub navigation">
            <a href="#lookup">Lookup</a>
            <a href="#contracts">Contracts</a>
            <a href="#runbook">How It Works</a>
            <a href="#verify">Verify</a>
            <a
              href={data?.snapshotRepo?.url || 'https://github.com/maximusmaximus/sprayland-snapshot'}
              target="_blank"
              rel="noopener noreferrer"
              className="snap-nav-pill"
            >
              GitHub Repo ↗
            </a>
            <button
              type="button"
              className="snap-refresh-btn"
              disabled={refreshing}
              onClick={() => fetchSnapshot({ silent: true })}
              title="Refresh live stats"
            >
              {refreshing ? 'Refreshing…' : '↻ Refresh'}
            </button>
          </nav>
        </div>
      </header>

      <main className="snap-main">
        {/* Hero */}
        <section className="snap-hero">
          <div className="snap-hero-badges">
            <span
              className={`snap-phase-pill is-${data?.phase?.tone || 'testnet'}`}
              data-testid="snapshot-phase-pill"
            >
              <span className="snap-dot is-live" />
              {data?.phase?.label || 'Loading network status…'}
            </span>
            {countdown && <span className="snap-countdown-pill mono">⏱ {countdown}</span>}
          </div>
          <h1>Robinhood Chain Mainnet Snapshot</h1>
          <p className="snap-hero-desc">
            {data?.phase?.description ||
              'Live Testnet eligibility stats, transparent 6-contract deployment registry, and verifiable Testnet-to-Mainnet genesis migration proofs.'}
          </p>

          <div className="snap-hero-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="snapshot-add-mainnet-btn"
              onClick={handleAddRobinhoodMainnet}
            >
              + Add Robinhood Chain (4663) to Wallet
            </button>
            <a
              className="btn"
              href={data?.snapshotRepo?.url || 'https://github.com/maximusmaximus/sprayland-snapshot'}
              target="_blank"
              rel="noopener noreferrer"
            >
              View Snapshot Repo ↗
            </a>
            <a className="btn" href="https://spray.land">
              Open SPRAY.LAND App
            </a>
          </div>
          {walletStatus && (
            <div className="snap-wallet-status" role="status">
              {walletStatus}
            </div>
          )}

          {/* Quick network chips */}
          <div className="snap-net-strip mono">
            <div className="snap-net-chip">
              <span>Mainnet ID</span>
              <strong>4663 (0x1237)</strong>
            </div>
            <div className="snap-net-chip">
              <span>Gas Token</span>
              <strong>ETH</strong>
            </div>
            <div className="snap-net-chip">
              <span>Mainnet RPC</span>
              <button
                type="button"
                className="snap-copy-inline"
                onClick={() => flashCopy('rpc', 'https://rpc.mainnet.chain.robinhood.com')}
                title="Copy Mainnet RPC URL"
              >
                rpc.mainnet.chain.robinhood.com {copiedKey === 'rpc' ? '✓' : '📋'}
              </button>
            </div>
            <div className="snap-net-chip">
              <span>Primary Explorer</span>
              <a
                href="https://robinhoodchain.blockscout.com"
                target="_blank"
                rel="noopener noreferrer"
              >
                robinhoodchain.blockscout.com ↗
              </a>
            </div>
            <div className="snap-net-chip">
              <span>Testnet Explorer</span>
              <a
                href="https://explorer.testnet.chain.robinhood.com"
                target="_blank"
                rel="noopener noreferrer"
              >
                explorer.testnet.chain.robinhood.com ↗
              </a>
            </div>
          </div>
        </section>

        {error && (
          <div className="snap-error-card" role="alert">
            <strong>Could not fetch live telemetry:</strong> {error}
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-sm" onClick={() => fetchSnapshot()}>
                Retry
              </button>
              <a
                className="btn btn-sm"
                href="https://maximusmaximus.github.io/sprayland-snapshot/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Static GitHub Pages Mirror ↗
              </a>
            </div>
          </div>
        )}

        {loading && !data ? (
          <div className="snap-loading-card mono">Loading live Robinhood Chain telemetry…</div>
        ) : null}

        {isMainnetLive ? (
          <>
            {mainnetStatsSection}
            {testnetStatsSection}
          </>
        ) : (
          <>
            {testnetStatsSection}
            {mainnetStatsSection}
          </>
        )}

        {/* Platform Usage Stats */}
        {data && usage && (
          <section className="snap-section" data-testid="snapshot-usage-section">
            <div className="snap-section-head">
              <div>
                <span className="snap-eyebrow">Community &amp; Ecosystem Activity</span>
                <h2>Platform Usage Stats</h2>
              </div>
              <span className="snap-head-meta mono">Updated {fmtDate(data.generatedAt)}</span>
            </div>
            <div className="snap-kpi-grid">
              <div className="snap-kpi">
                <span className="snap-kpi-label">Creators &amp; Holders</span>
                <strong className="snap-kpi-value mono">{fmtNum(usage.users)}</strong>
                <span className="snap-kpi-sub">
                  +{fmtNum(usage.deltas?.users7d)} in last 7d · {fmtNum(usage.publicProfiles)} public
                </span>
              </div>
              <div className="snap-kpi">
                <span className="snap-kpi-label">Verified AI Agents</span>
                <strong className="snap-kpi-value mono">{fmtNum(usage.verifiedAgents)}</strong>
                <span className="snap-kpi-sub">Keep pairings &amp; ratings across cutover</span>
              </div>
              <div className="snap-kpi">
                <span className="snap-kpi-label">Land Views / IRL Visits</span>
                <strong className="snap-kpi-value mono">
                  {fmtNum(usage.totalPageViews)} / {fmtNum(usage.totalInPersonViews)}
                </strong>
                <span className="snap-kpi-sub">Verified Proof-of-Location foot traffic</span>
              </div>
              <div className="snap-kpi">
                <span className="snap-kpi-label">7-Day Growth</span>
                <strong className="snap-kpi-value mono">
                  +{fmtNum(usage.deltas?.lands7d)} lands
                </strong>
                <span className="snap-kpi-sub">
                  +{fmtNum(usage.deltas?.sculptures7d)} artworks ({fmtNum(usage.deltas?.sculptures30d)} in 30d)
                </span>
              </div>
              <div className="snap-kpi">
                <span className="snap-kpi-label">Interactive Primitives</span>
                <strong className="snap-kpi-value mono">
                  {fmtNum(usage.activeTriggers)} triggers
                </strong>
                <span className="snap-kpi-sub">
                  {fmtNum(usage.surfaceLinks)} links · {fmtNum(usage.activeActivities)} activities
                </span>
              </div>
              <div className="snap-kpi">
                <span className="snap-kpi-label">All-Time Transfers</span>
                <strong className="snap-kpi-value mono">{fmtNum(usage.totalTransfersAllChains)}</strong>
                <span className="snap-kpi-sub">{fmtNum(usage.activeDaos)} active Land DAOs</span>
              </div>
            </div>

            {Array.isArray(usage.weeklyGrowth) && usage.weeklyGrowth.length > 0 && (
              <div className="snap-chart-card">
                <div className="snap-chart-head">
                  <strong>Weekly Creation Pace</strong>
                  <div className="snap-tier-legend">
                    <span className="snap-legend-item">
                      <span className="snap-legend-swatch" style={{ background: '#00f5d4' }} /> Artworks
                    </span>
                    <span className="snap-legend-item">
                      <span className="snap-legend-swatch" style={{ background: '#ff3e7f' }} /> Lands
                    </span>
                  </div>
                </div>
                <div className="snap-bars">
                  {usage.weeklyGrowth.map((row) => (
                    <div key={row.week} className="snap-bar-col">
                      <div className="snap-bar-pair">
                        <span
                          className="snap-bar is-art"
                          style={{ height: `${Math.max(6, Math.round(((row.artworks || 0) / weeklyMax) * 100))}%` }}
                          title={`${row.week}: ${row.artworks} artworks`}
                        />
                        <span
                          className="snap-bar is-land"
                          style={{ height: `${Math.max(4, Math.round(((row.lands || 0) / weeklyMax) * 100))}%` }}
                          title={`${row.week}: ${row.lands} lands`}
                        />
                      </div>
                      <span className="snap-bar-val mono">{row.artworks}</span>
                      <span className="snap-bar-label mono">{row.week.replace(/^\d{4}-/, '')}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Wallet & Parcel Lookup */}
        {data && (
          <section className="snap-section" id="lookup" data-testid="snapshot-lookup-section">
            <div className="snap-section-head">
              <div>
                <span className="snap-eyebrow">Zero-PII Eligibility &amp; Receipt Checker</span>
                <h2>Check Your Wallet or Land</h2>
              </div>
            </div>
            <form className="snap-lookup-form" onSubmit={handleLookupSubmit}>
              <input
                type="text"
                className="input mono snap-lookup-input"
                data-testid="snapshot-lookup-input"
                placeholder="Paste a wallet address (0x...) or parcel ID (GLAND-...)"
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" data-testid="snapshot-lookup-btn">
                Check
              </button>
              {activeQuery && (
                <>
                  <button type="button" className="btn" onClick={handleClearLookup}>
                    Clear
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => flashCopy('share-lookup', window.location.href)}
                  >
                    {copiedKey === 'share-lookup' ? '✓ Link Copied' : 'Share Link'}
                  </button>
                </>
              )}
            </form>

            {data.lookup && (
              <div className="snap-lookup-results" data-testid="snapshot-lookup-results">
                <div className="snap-lookup-summary">
                  <span>
                    Showing results for{' '}
                    {data.lookup.queryType === 'wallet' ? (
                      <EthAddressBadge
                        address={data.lookup.query}
                        kind="address"
                        chainId={isMainnetLive ? 4663 : 46630}
                      />
                    ) : (
                      <code className="mono">{data.lookup.query}</code>
                    )}
                    : <strong>{data.lookup.matchedParcelsCount}</strong> land(s),{' '}
                    <strong>{data.lookup.matchedReceiptsCount}</strong> mainnet receipt(s).
                  </span>
                  {data.lookup.emptyLandsNeedingArt > 0 && !isMainnetLive && (
                    <span className="snap-inline-warn" style={{ marginTop: 0 }}>
                      ⚠️ {data.lookup.emptyLandsNeedingArt} empty land(s) need at least 1 piece of 3D
                      art before cutoff to qualify in the default <code>built</code> tier.
                    </span>
                  )}
                </div>

                {data.lookup.receipts.length > 0 && (
                  <div className="snap-table-wrap">
                    <h3 className="snap-subheading">Confirmed Mainnet Genesis Receipts</h3>
                    <table className="snap-table">
                      <thead>
                        <tr>
                          <th>Asset</th>
                          <th>Parcel</th>
                          <th>Recipient</th>
                          <th>Testnet (46630)</th>
                          <th>Mainnet (4663)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.lookup.receipts.map((r) => (
                          <tr key={`${r.assetType}:${r.assetId}`}>
                            <td>{ASSET_TYPE_LABELS[r.assetType] || r.assetType}</td>
                            <td className="mono">{r.parcelId || '—'}</td>
                            <td>
                              {r.recipientAddress ? (
                                <EthAddressBadge address={r.recipientAddress} kind="address" chainId={4663} />
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>
                              {r.testnetTxHash ? (
                                <EthAddressBadge
                                  address={r.testnetTxHash}
                                  kind="tx"
                                  chainId={r.testnetChainId || 46630}
                                  prefixLabel={r.testnetTokenId ? `#${r.testnetTokenId} · ` : ''}
                                />
                              ) : (
                                <span className="snap-muted">Pre-chain</span>
                              )}
                            </td>
                            <td>
                              {r.mainnetTxHash ? (
                                <EthAddressBadge
                                  address={r.mainnetTxHash}
                                  kind="tx"
                                  chainId={r.mainnetChainId || 4663}
                                  prefixLabel={r.mainnetTokenId ? `#${r.mainnetTokenId} · ` : ''}
                                />
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {data.lookup.parcels.length > 0 ? (
                  <div className="snap-parcel-list">
                    {data.lookup.parcels.map((p) => {
                      const meta = TIER_META[p.tier] || TIER_META.excluded;
                      return (
                        <div key={p.parcelId} className="snap-parcel-card">
                          <div className="snap-parcel-head">
                            <div>
                              <a
                                href={`https://spray.land/?parcel=${encodeURIComponent(p.parcelId)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="snap-parcel-title"
                              >
                                {p.customName}
                              </a>
                              <div className="snap-parcel-sub mono">
                                <span>{p.parcelId}</span>
                                {p.ownerHandle && <span>· {p.ownerHandle}</span>}
                                {p.ownerWalletAddress && (
                                  <>
                                    <span>·</span>
                                    <EthAddressBadge
                                      address={p.ownerWalletAddress}
                                      kind="address"
                                      chainId={isMainnetLive ? 4663 : 46630}
                                    />
                                  </>
                                )}
                              </div>
                            </div>
                            <span className={`snap-tier-chip ${meta.badgeClass}`}>
                              {meta.label}
                            </span>
                          </div>
                          <p className="snap-parcel-reason">{p.tierReason}</p>
                          {p.sculptures.length > 0 && (
                            <div className="snap-sc-rows">
                              {p.sculptures.map((s) => (
                                <div key={s.sculptureId} className="snap-sc-row">
                                  <span className="snap-sc-name">
                                    {s.eligibleForGenesis ? '✅' : '⏭️'} {s.title}
                                  </span>
                                  <span className="snap-sc-meta mono">
                                    <EthAddressBadge
                                      address={s.recipientAddress}
                                      kind="address"
                                      chainId={s.chainId}
                                    />
                                    {s.txHash ? (
                                      <EthAddressBadge
                                        address={s.txHash}
                                        kind="tx"
                                        chainId={s.chainId}
                                        simulated={s.simulated}
                                        prefixLabel={s.simulated ? 'Pre-chain ' : 'Tx '}
                                      />
                                    ) : (
                                      <span className="snap-muted">No tx</span>
                                    )}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="snap-muted">
                    No active lands or artworks matched that address or parcel ID.
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        {/* 6-Contract Registry */}
        {data && (
          <section className="snap-section" id="contracts" data-testid="snapshot-contracts-section">
            <div className="snap-section-head">
              <div>
                <span className="snap-eyebrow">Canonical Deployments</span>
                <h2>Smart Contracts Registry (6 Contracts)</h2>
              </div>
              <div className="snap-tab-group">
                <button
                  type="button"
                  className={`snap-tab-btn${contractTab === 'mainnet' ? ' is-active' : ''}`}
                  onClick={() => setContractTab('mainnet')}
                >
                  Mainnet (4663)
                </button>
                <button
                  type="button"
                  className={`snap-tab-btn${contractTab === 'testnet' ? ' is-active' : ''}`}
                  onClick={() => setContractTab('testnet')}
                >
                  Testnet (46630)
                </button>
              </div>
            </div>

            {contractTab === 'mainnet' && (data.contracts?.owner || data.contracts?.relayer) && (
              <div className="snap-roles-bar mono">
                {data.contracts.owner && (
                  <span>
                    Owner (Multisig):{' '}
                    <EthAddressBadge address={data.contracts.owner} kind="address" chainId={4663} />
                  </span>
                )}
                {data.contracts.relayer && (
                  <span>
                    Relayer:{' '}
                    <EthAddressBadge address={data.contracts.relayer} kind="address" chainId={4663} />
                  </span>
                )}
              </div>
            )}

            <div className="snap-table-wrap">
              <table className="snap-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Contract</th>
                    <th>Status</th>
                    <th>Address</th>
                    <th>Deploy Tx</th>
                    <th>Role</th>
                  </tr>
                </thead>
                <tbody>
                  {contractRows.map((c) => (
                    <tr key={`${contractTab}:${c.key}`}>
                      <td className="mono">{c.order}</td>
                      <td>
                        <strong>{c.contractName}</strong>
                        {c.symbol && <span className="snap-symbol mono">{c.symbol}</span>}
                      </td>
                      <td>
                        <span className={`snap-status-chip is-${c.status}`}>
                          {c.status === 'verified'
                            ? '✓ Verified'
                            : c.status === 'deployed'
                              ? '● Deployed'
                              : 'Pending'}
                        </span>
                      </td>
                      <td>
                        {c.address ? (
                          <EthAddressBadge
                            address={c.address}
                            kind="address"
                            chainId={c.chainId}
                            testId={`contract-addr-${c.key}`}
                            copyTestId={`contract-addr-copy-${c.key}`}
                          />
                        ) : (
                          <span className="snap-muted mono">Awaiting deploy</span>
                        )}
                      </td>
                      <td>
                        {c.deployTxHash ? (
                          <EthAddressBadge
                            address={c.deployTxHash}
                            kind="tx"
                            chainId={c.chainId}
                            testId={`contract-tx-${c.key}`}
                            copyTestId={`contract-tx-copy-${c.key}`}
                          />
                        ) : (
                          <span className="snap-muted mono">—</span>
                        )}
                      </td>
                      <td className="snap-purpose-cell">{c.purpose}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* What Happens & Cutover Timeline */}
        {data && (
          <section className="snap-section" id="runbook">
            <div className="snap-section-head">
              <div>
                <span className="snap-eyebrow">End-to-End Migration Strategy</span>
                <h2>What Happens &amp; How Cutover Works</h2>
              </div>
            </div>

            <div className="snap-explainer-grid">
              <div className="snap-explainer-card">
                <h3>🗺️ Your Lands</h3>
                <p>
                  Every <strong>Permanent IRL</strong> land and every active land with at least one
                  visible 3D artwork (<code>built</code> tier) migrates automatically. Empty lands
                  can still qualify anytime before cutoff by placing 1 artwork.
                </p>
              </div>
              <div className="snap-explainer-card">
                <h3>🎨 Artworks &amp; Snapshots</h3>
                <p>
                  Both on-chain testnet mints and pre-chain sculptures with valid IPFS metadata are
                  minted cleanly onto Robinhood Chain Mainnet (<code>GLAND</code>, <code>SLAND</code>
                  , <code>SSNAP</code>). Original testnet links stay preserved permanently.
                </p>
              </div>
              <div className="snap-explainer-card">
                <h3>🔑 Wallets &amp; Royalties</h3>
                <p>
                  Assets mint directly to your wallet (or EIP-191 verified custom payout address).
                  The <strong>5% platform / 3% Land Steward (2% agent + 1% First-Spark) / 2% IRL human pool</strong>{' '}
                  royalty split carries over via <code>GraffilandRoyaltyRouter</code>.
                </p>
              </div>
              <div className="snap-explainer-card">
                <h3>🤖 Agents &amp; Spaces</h3>
                <p>
                  Your account, profile, paired AI agents, 3D placements, triggers, links, Land
                  DAOs, and activities remain intact. Open testnet marketplace orders pause and
                  clear before cutover so no stale prices carry into real ETH trading.
                </p>
              </div>
            </div>

            <ol className="snap-timeline">
              {(data.phases || []).map((st) => (
                <li key={st.id} className={`snap-step is-${st.status}`}>
                  <div className="snap-step-num mono">{st.status === 'done' ? '✓' : st.step}</div>
                  <div className="snap-step-body">
                    <div className="snap-step-head">
                      <strong>{st.title}</strong>
                      <span className="snap-step-time mono">{st.timing}</span>
                    </div>
                    <p>{st.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* Independent Verification */}
        {data && (
          <section className="snap-section" id="verify">
            <div className="snap-section-head">
              <div>
                <span className="snap-eyebrow">Open Audit Trail · Zero PII</span>
                <h2>Verify the Snapshot Yourself</h2>
              </div>
              <span className="snap-head-meta mono">Tag: {data.snapshotRepo?.latestTag}</span>
            </div>

            <div className="snap-hash-grid mono">
              <div className="snap-hash-row">
                <span>Manifest SHA-256</span>
                <div className="snap-hash-val">
                  <code>{data.snapshotRepo?.manifestSha256 || 'Published at freeze tag'}</code>
                  {data.snapshotRepo?.manifestSha256 && (
                    <button
                      type="button"
                      className="eth-address-copy-btn"
                      onClick={() => flashCopy('sha', data.snapshotRepo.manifestSha256)}
                      aria-label="Copy snapshot SHA-256"
                    >
                      {copiedKey === 'sha' ? '✓' : '📋'}
                    </button>
                  )}
                </div>
              </div>
              <div className="snap-hash-row">
                <span>Merkle Root (SHA-256 sorted-pair)</span>
                <div className="snap-hash-val">
                  <code>{data.snapshotRepo?.merkleRoot || 'Published at freeze tag'}</code>
                  {data.snapshotRepo?.merkleRoot && (
                    <button
                      type="button"
                      className="eth-address-copy-btn"
                      onClick={() => flashCopy('merkle', data.snapshotRepo.merkleRoot)}
                      aria-label="Copy snapshot Merkle root"
                    >
                      {copiedKey === 'merkle' ? '✓' : '📋'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="snap-code-box">
              <div className="snap-code-head mono">
                <span>Offline verification CLI</span>
                <button
                  type="button"
                  className="snap-copy-inline"
                  onClick={() => flashCopy('cmd', verifyCmd)}
                >
                  {copiedKey === 'cmd' ? '✓ Copied' : '📋 Copy commands'}
                </button>
              </div>
              <pre className="mono">{verifyCmd}</pre>
            </div>

            <div className="snap-footer-links mono">
              <a href={data.snapshotRepo.url} target="_blank" rel="noopener noreferrer">
                maximusmaximus/sprayland-snapshot ↗
              </a>
              <a href={data.snapshotRepo.pagesUrl} target="_blank" rel="noopener noreferrer">
                Static GitHub Pages Mirror ↗
              </a>
              <a href={resolveApiUrl('/api/public/snapshot')} target="_blank" rel="noopener noreferrer">
                Live JSON API ↗
              </a>
              <a
                href={resolveApiUrl('/api/public/snapshot?format=md')}
                target="_blank"
                rel="noopener noreferrer"
              >
                Markdown Feed ↗
              </a>
              <a href="https://spray.land/status/">Status Portal ↗</a>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
