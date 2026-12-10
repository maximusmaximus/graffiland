/**
 * Shared transactional email formatting & Cloudflare Email Sending adapters for SPRAY.LAND
 * Mainnet migration notices. Zero Node-only imports — runs on both Cloudflare Workers and Node.
 *
 * Official field differences enforced per Cloudflare Email Service specification:
 *  - Workers `send_email` binding (`env.EMAIL.send`): `from: { email, name }`, `replyTo`
 *  - REST API (`POST /accounts/{id}/email/sending/send`): `from: { address, name }`, `reply_to`
 *  - Always includes both `html` and plain-text `text` bodies.
 */
import { ROBINHOOD_NETWORKS } from './constants.mjs';
import { abbreviateEthAddress, buildExplorerUrl } from './ethAddress.mjs';

export const DEFAULT_EMAIL_FROM_ADDRESS = 'noreply@notifications.spray.land';
export const DEFAULT_EMAIL_FROM_NAME = 'SPRAY.LAND';
export const DEFAULT_SNAPSHOT_HUB_URL = 'https://snapshot.spray.land';
export const VALID_MIGRATION_PHASES = Object.freeze([
  'pre_7d',
  'pre_24h',
  'freeze',
  'migrated',
  'reminder_48h'
]);

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailAddress(email) {
  return BASIC_EMAIL_RE.test(String(email || '').trim());
}

/**
 * Resolves the canonical URL for the Mainnet Snapshot Hub (`https://snapshot.spray.land`).
 */
export function buildSnapshotHubUrl(query = '') {
  const clean = String(query || '').trim();
  if (!clean) return DEFAULT_SNAPSHOT_HUB_URL;
  return `${DEFAULT_SNAPSHOT_HUB_URL}/?q=${encodeURIComponent(clean)}`;
}

/**
 * Builds canonical deduplicated notification copy shared by in-app alerts, the Worker admin
 * endpoint, the Node migration CLI, and transactional Cloudflare Email Sending messages.
 */
export function buildMigrationNotificationCopy({
  phase,
  tag = 'v1.0.0-migrated',
  cutoff = '',
  snapshotUrl = DEFAULT_SNAPSHOT_HUB_URL,
  walletAddress = '',
  eligibleLands = 0,
  emptyLands = 0,
  sculptures = 0,
  landDeeds = 0,
  cameraSnapshots = 0,
  sampleTxHash = ''
}) {
  const cleanBase = String(snapshotUrl || DEFAULT_SNAPSHOT_HUB_URL).replace(/\/+$/, '');
  const shortWallet = walletAddress ? abbreviateEthAddress(walletAddress) : 'your wallet';
  const receiptUrl = walletAddress
    ? `${cleanBase}/?q=${encodeURIComponent(walletAddress)}`
    : cleanBase;
  const walletExplorerUrl = buildExplorerUrl(walletAddress, {
    kind: 'address',
    chainId: ROBINHOOD_NETWORKS.mainnet.chainId
  });
  const txExplorerUrl = buildExplorerUrl(sampleTxHash, {
    kind: 'tx',
    chainId: ROBINHOOD_NETWORKS.mainnet.chainId
  });
  const cutoffLabel = cutoff ? ` on ${cutoff}` : ' soon';
  const dedupeKey = `mainnet_migration:${tag}:${phase}`;

  if (phase === 'pre_7d') {
    const emptyNote =
      emptyLands > 0
        ? ` You have ${emptyLands} empty land${emptyLands === 1 ? '' : 's'} — place 1 piece of 3D art before cutoff so ${emptyLands === 1 ? 'it migrates' : 'they migrate'} too.`
        : '';
    return {
      dedupeKey,
      severity: 'info',
      title: 'Robinhood Chain Mainnet snapshot in 7 days',
      message: `We are snapshotting SPRAY.LAND for Robinhood Chain Mainnet (Chain ID 4663)${cutoffLabel}. Your wallet (${shortWallet}) currently has ${eligibleLands} built land${eligibleLands === 1 ? '' : 's'} and ${sculptures} artwork${sculptures === 1 ? '' : 's'} ready.${emptyNote} Verify any custom payout wallet before freeze.`,
      actionType: 'open_url',
      actionLabel: 'Check Eligibility',
      meta: {
        phase,
        tag,
        cutoff,
        receiptUrl,
        walletAddress,
        walletExplorerUrl,
        eligibleLands,
        emptyLands,
        sculptures
      }
    };
  }
  if (phase === 'pre_24h') {
    return {
      dedupeKey,
      severity: 'warning',
      title: '24 hours until Mainnet snapshot freeze',
      message: `Final call before the Robinhood Chain Mainnet snapshot${cutoffLabel}. Minting & trading will pause briefly (~15–30 min) while viewing and AR stay open. Check your ${eligibleLands} built land${eligibleLands === 1 ? '' : 's'} for ${shortWallet}.`,
      actionType: 'open_url',
      actionLabel: 'Open Snapshot Hub',
      meta: {
        phase,
        tag,
        cutoff,
        receiptUrl,
        walletAddress,
        walletExplorerUrl,
        eligibleLands,
        emptyLands,
        sculptures
      }
    };
  }
  if (phase === 'freeze') {
    return {
      dedupeKey,
      severity: 'warning',
      title: 'Mainnet snapshot in progress',
      message:
        'Minting and marketplace trades are temporarily paused while SPRAY.LAND captures the frozen genesis snapshot and migrates assets to Robinhood Chain Mainnet (4663). Browsing and AR stay online.',
      actionType: 'open_url',
      actionLabel: 'Watch Progress',
      meta: { phase, tag, receiptUrl, walletAddress, walletExplorerUrl }
    };
  }

  const summaryParts = [];
  if (eligibleLands > 0) summaryParts.push(`${eligibleLands} Land${eligibleLands === 1 ? '' : 's'}`);
  if (sculptures > 0) summaryParts.push(`${sculptures} Sculpture${sculptures === 1 ? '' : 's'}`);
  if (landDeeds > 0) summaryParts.push(`${landDeeds} Land Deed${landDeeds === 1 ? '' : 's'}`);
  if (cameraSnapshots > 0) {
    summaryParts.push(`${cameraSnapshots} Snapshot${cameraSnapshots === 1 ? '' : 's'}`);
  }
  const summaryText = summaryParts.length > 0 ? summaryParts.join(', ') : 'your SPRAY.LAND account';

  if (phase === 'reminder_48h') {
    return {
      dedupeKey,
      severity: 'info',
      title: 'View your Robinhood Chain Mainnet receipt',
      message: `Reminder: ${summaryText} migrated to Robinhood Chain Mainnet (Chain ID 4663) for wallet ${shortWallet}. Open the Snapshot Hub to view explorer proofs and add Robinhood Chain to your wallet.`,
      actionType: 'open_url',
      actionLabel: 'View Receipt',
      meta: {
        phase,
        tag,
        receiptUrl,
        walletAddress,
        walletExplorerUrl,
        txExplorerUrl,
        eligibleLands,
        sculptures,
        landDeeds,
        cameraSnapshots
      }
    };
  }

  return {
    dedupeKey,
    severity: 'success',
    title: 'Your assets are live on Robinhood Chain Mainnet!',
    message: `${summaryText} are now live on Robinhood Chain Mainnet (Chain ID 4663) at wallet ${shortWallet}. Tap to inspect your Blockscout transaction receipts and add Robinhood Chain to your wallet.`,
    actionType: 'open_url',
    actionLabel: 'View Mainnet Receipt',
    meta: {
      phase,
      tag,
      receiptUrl,
      walletAddress,
      walletExplorerUrl,
      txExplorerUrl,
      eligibleLands,
      sculptures,
      landDeeds,
      cameraSnapshots
    }
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates paired transactional HTML + plain-text email content using canonical `0x6...0Fe5`
 * abbreviated Blockscout links.
 */
export function buildMigrationEmailContent(
  copy,
  {
    recipientEmail,
    fromAddress = DEFAULT_EMAIL_FROM_ADDRESS,
    fromName = DEFAULT_EMAIL_FROM_NAME,
    replyTo = ''
  } = {}
) {
  const meta = copy?.meta || {};
  const receiptUrl = String(meta.receiptUrl || DEFAULT_SNAPSHOT_HUB_URL);
  const walletAddr = String(meta.walletAddress || '');
  const shortWallet = walletAddr ? abbreviateEthAddress(walletAddr) : '';
  const walletUrl = String(meta.walletExplorerUrl || '');
  const txUrl = String(meta.txExplorerUrl || '');
  const sampleTxHash = txUrl ? txUrl.split('/tx/')[1] || '' : '';
  const shortTx = sampleTxHash ? abbreviateEthAddress(sampleTxHash) : '';
  const subject = `SPRAY.LAND — ${copy.title}`;
  const ctaLabel = copy.actionLabel || 'Open Snapshot Hub';

  const textLines = [
    `SPRAY.LAND — ${copy.title}`,
    '',
    copy.message,
    '',
    `${ctaLabel}: ${receiptUrl}`,
    ...(walletAddr ? [`Wallet (${shortWallet}): ${walletUrl || walletAddr}`, `Full Public Address: ${walletAddr}`] : []),
    ...(txUrl ? [`Sample Mainnet Tx (${shortTx}): ${txUrl}`] : []),
    '',
    'Robinhood Chain Mainnet Network Details:',
    `- Network Name: ${ROBINHOOD_NETWORKS.mainnet.name}`,
    `- Chain ID: ${ROBINHOOD_NETWORKS.mainnet.chainId} (0x1237)`,
    `- Currency: ${ROBINHOOD_NETWORKS.mainnet.nativeCurrency}`,
    `- RPC URL: ${ROBINHOOD_NETWORKS.mainnet.rpcUrl}`,
    `- Block Explorer: ${ROBINHOOD_NETWORKS.mainnet.explorerUrl}`,
    '',
    'Public Verification Archive: https://github.com/maximusmaximus/sprayland-snapshot',
    'This is a transactional account notice regarding your SPRAY.LAND on-chain assets.'
  ];

  const walletRowHtml = walletAddr
    ? `<p style="margin:12px 0 0;font-size:13px;color:#b7c4e0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">Wallet: ${
        walletUrl
          ? `<a href="${escapeHtml(walletUrl)}" style="color:#00f5d4;text-decoration:underline;">${escapeHtml(shortWallet)}</a>`
          : escapeHtml(shortWallet)
      }</p>`
    : '';
  const txRowHtml = txUrl
    ? `<p style="margin:6px 0 0;font-size:13px;color:#b7c4e0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">Genesis Tx: <a href="${escapeHtml(txUrl)}" style="color:#00f5d4;text-decoration:underline;">${escapeHtml(shortTx || 'View on Blockscout')}</a></p>`
    : '';

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#060a14;color:#e8eefc;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:0 auto;background:#0d1426;border:1px solid #1e2a4a;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="padding:28px 26px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#00f5d4;margin-bottom:8px;">SPRAY.LAND · Robinhood Chain</div>
          <h1 style="margin:0 0 12px;font-size:22px;line-height:1.25;color:#ffffff;">${escapeHtml(copy.title)}</h1>
          <p style="margin:0;font-size:15px;line-height:1.6;color:#c8d4ee;">${escapeHtml(copy.message)}</p>
          ${walletRowHtml}
          ${txRowHtml}
          <div style="margin:22px 0;">
            <a href="${escapeHtml(receiptUrl)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#00f5d4;color:#060a14;font-size:14px;font-weight:700;text-decoration:none;">${escapeHtml(ctaLabel)} &rarr;</a>
          </div>
          <div style="padding:14px;border-radius:10px;background:#060a14;border:1px solid #1c2640;font-size:12px;line-height:1.6;color:#9aaac9;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">
            <strong style="color:#e8eefc;">Robinhood Chain Mainnet</strong><br />
            Chain ID: 4663 (0x1237) &middot; Gas: ETH<br />
            RPC: ${escapeHtml(ROBINHOOD_NETWORKS.mainnet.rpcUrl)}<br />
            Explorer: <a href="${escapeHtml(ROBINHOOD_NETWORKS.mainnet.explorerUrl)}" style="color:#00f5d4;">robinhoodchain.blockscout.com</a>
          </div>
          <p style="margin:18px 0 0;font-size:11.5px;line-height:1.5;color:#7c8cab;">
            Verify independently at <a href="https://github.com/maximusmaximus/sprayland-snapshot" style="color:#9aaac9;">maximusmaximus/sprayland-snapshot</a>.
            Transactional notice about your SPRAY.LAND on-chain assets.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    to: String(recipientEmail || '').trim(),
    fromAddress: String(fromAddress || DEFAULT_EMAIL_FROM_ADDRESS).trim(),
    fromName: String(fromName || DEFAULT_EMAIL_FROM_NAME).trim(),
    replyTo: String(replyTo || '').trim(),
    subject,
    html,
    text: textLines.join('\n'),
    headers: {
      'X-Sprayland-Migration-Tag': String(meta.tag || 'v1.0.0-migrated'),
      'X-Sprayland-Migration-Phase': String(meta.phase || 'migrated')
    }
  };
}

/**
 * Sends a single transactional email via the native Cloudflare Workers `send_email` binding.
 * Uses `{ email, name }` for `from` and camelCase `replyTo` per Workers API specification.
 */
export async function sendViaCloudflareEmailBinding(emailBinding, message) {
  if (!emailBinding || typeof emailBinding.send !== 'function') {
    return {
      ok: false,
      retryable: false,
      code: 'EMAIL_BINDING_MISSING',
      error: 'Cloudflare send_email binding (EMAIL) is not configured on this Worker.'
    };
  }
  if (!isValidEmailAddress(message?.to)) {
    return { ok: false, retryable: false, code: 'INVALID_RECIPIENT', error: 'Invalid recipient email.' };
  }
  const from = message.fromName
    ? { email: message.fromAddress, name: message.fromName }
    : message.fromAddress;
  const payload = {
    to: message.to,
    from,
    subject: message.subject,
    html: message.html,
    text: message.text,
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    ...(message.headers ? { headers: message.headers } : {})
  };
  try {
    const result = await emailBinding.send(payload);
    return { ok: true, messageId: String(result?.messageId || '') };
  } catch (err) {
    const code = String(err?.code || 'SEND_FAILED');
    const retryable = /RATE|LIMIT|TEMP|TIMEOUT|UNAVAILABLE|429|5\d\d/i.test(
      `${code} ${err?.message || ''}`
    );
    return { ok: false, retryable, code, error: String(err?.message || 'Email send failed') };
  }
}

/**
 * Sends a single transactional email via the Cloudflare Email Sending REST API.
 * Uses `{ address, name }` for `from` and snake_case `reply_to` per REST API specification.
 */
export async function sendViaCloudflareEmailRest({
  accountId,
  apiToken,
  message,
  fetchImpl = fetch
}) {
  const cleanAccount = String(accountId || '').trim();
  const cleanToken = String(apiToken || '').trim();
  if (!cleanAccount || !cleanToken) {
    return {
      ok: false,
      retryable: false,
      code: 'CLOUDFLARE_CREDS_MISSING',
      error: 'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN env vars are required for REST email sending.'
    };
  }
  if (!isValidEmailAddress(message?.to)) {
    return { ok: false, retryable: false, code: 'INVALID_RECIPIENT', error: 'Invalid recipient email.' };
  }
  const from = message.fromName
    ? { address: message.fromAddress, name: message.fromName }
    : message.fromAddress;
  const body = {
    to: message.to,
    from,
    subject: message.subject,
    html: message.html,
    text: message.text,
    ...(message.replyTo ? { reply_to: message.replyTo } : {}),
    ...(message.headers ? { headers: message.headers } : {})
  };
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccount)}/email/sending/send`;
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    const parsed = await res.json().catch(() => null);
    if (res.ok && parsed?.success !== false) {
      return {
        ok: true,
        status: res.status,
        messageId: String(parsed?.result?.message_id || parsed?.result?.id || '')
      };
    }
    const errMsg =
      parsed?.errors?.[0]?.message || parsed?.error || `Cloudflare Email API HTTP ${res.status}`;
    const errCode = String(parsed?.errors?.[0]?.code || `HTTP_${res.status}`);
    return {
      ok: false,
      retryable: res.status === 429 || res.status >= 500,
      status: res.status,
      code: errCode,
      error: String(errMsg)
    };
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      code: 'NETWORK_ERROR',
      error: String(err?.message || 'Network error calling Cloudflare Email Sending API')
    };
  }
}
