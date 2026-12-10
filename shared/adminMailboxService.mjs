/**
 * Shared backend service for SPRAY.LAND's Cloudflare Email Routing + Email Sending admin inbox
 * (`hello@`, `support@`, `notifications@`, `security@`, `legal@spray.land` inside `admin.spray.land`).
 *
 * Zero Node-only imports (runs identically on Cloudflare Workers D1/R2 and Node SQLite).
 * Stores threaded metadata in D1 (`admin_email_messages`) and binary attachments / raw `.eml`
 * backups in R2 (`email-inbox/...`) so deployments stay compatible with `wrangler versions upload`.
 */
import PostalMime from 'postal-mime';

export const EMAIL_DOMAIN = 'spray.land';
export const SECURITY_TXT_EXPIRES = '2027-12-01T00:00:00.000Z';

/**
 * Generates an RFC 9116 security disclosure document pointing to `security@spray.land`.
 */
export function buildSecurityTxt(publicOrigin = `https://${EMAIL_DOMAIN}`) {
  const origin = String(publicOrigin || `https://${EMAIL_DOMAIN}`).replace(/\/+$/, '');
  return [
    `Contact: mailto:security@${EMAIL_DOMAIN}`,
    `Expires: ${SECURITY_TXT_EXPIRES}`,
    'Preferred-Languages: en',
    `Canonical: ${origin}/.well-known/security.txt`,
    ''
  ].join('\n');
}

export const CORE_SPRAYLAND_MAILBOXES = Object.freeze([
  {
    address: 'hello@spray.land',
    label: 'Hello',
    displayName: 'SPRAY.LAND',
    description: 'General inquiries, creators & partnerships'
  },
  {
    address: 'support@spray.land',
    label: 'Support',
    displayName: 'SPRAY.LAND Support',
    description: 'User help, wallets & Mainnet migration'
  },
  {
    address: 'notifications@spray.land',
    label: 'Notifications',
    displayName: 'SPRAY.LAND',
    description: 'Web Push VAPID contact & automated notice replies'
  },
  {
    address: 'security@spray.land',
    label: 'Security',
    displayName: 'SPRAY.LAND Security',
    description: 'Vulnerability & security disclosures'
  },
  {
    address: 'legal@spray.land',
    label: 'Legal',
    displayName: 'SPRAY.LAND Legal',
    description: 'Terms, privacy & DMCA takedowns'
  }
]);

const BASIC_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_RAW_EML_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENTS_BYTES = 15 * 1024 * 1024;
const MAX_ATTACHMENT_COUNT = 10;
const MAX_TEXT_CHARS = 200_000;
const MAX_HTML_CHARS = 400_000;

function randomId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Strips CR/LF control characters to defend outbound SMTP headers against injection.
 */
export function sanitizeHeaderValue(value, maxLen = 512) {
  return String(value ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Extracts a bare lowercase email address from an envelope or RFC 5322 address string.
 */
export function normalizeEmailAddress(raw) {
  const clean = String(raw || '').trim();
  const angle = clean.match(/<([^<>]+)>/);
  const candidate = (angle ? angle[1] : clean).trim().toLowerCase();
  return BASIC_EMAIL_RE.test(candidate) ? candidate : '';
}

/**
 * Returns the full allowlist of `@spray.land` mailboxes (5 core + optional `EMAIL_EXTRA_MAILBOXES`).
 */
export function getConfiguredMailboxes(env = {}) {
  const map = new Map(CORE_SPRAYLAND_MAILBOXES.map((m) => [m.address, m]));
  const extras = String(env?.EMAIL_EXTRA_MAILBOXES || '')
    .split(',')
    .map((s) => normalizeEmailAddress(s))
    .filter((addr) => addr && addr.endsWith(`@${EMAIL_DOMAIN}`));
  for (const addr of extras) {
    if (map.has(addr)) continue;
    const local = addr.split('@')[0];
    map.set(addr, {
      address: addr,
      label: local.charAt(0).toUpperCase() + local.slice(1),
      displayName: `SPRAY.LAND (${local})`,
      description: 'Custom domain alias'
    });
  }
  return Array.from(map.values());
}

/**
 * Resolves an incoming recipient address against the active allowlist (supporting `+tag` subaddressing).
 */
export function resolveAllowedMailbox(rawRecipient, env = {}) {
  const norm = normalizeEmailAddress(rawRecipient);
  if (!norm) return null;
  const [localPart, domain] = norm.split('@');
  if (domain !== EMAIL_DOMAIN) return null;
  const baseLocal = localPart.split('+')[0];
  const canonical = `${baseLocal}@${domain}`;
  const mailboxes = getConfiguredMailboxes(env);
  return mailboxes.find((m) => m.address === canonical) || null;
}

/**
 * Strips leading `Re:`, `Fwd:`, `Fw:` prefixes for subject-based fallback threading.
 */
export function normalizeThreadSubject(subject) {
  return sanitizeHeaderValue(subject || '', 300)
    .replace(/^(?:\s*(?:re|fwd?|aw|sv)\s*(?:\[\d+\])?:\s*)+/i, '')
    .trim()
    .toLowerCase();
}

function makeSnippet(text, html = '') {
  const base =
    String(text || '').trim() ||
    String(html || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
  return base.replace(/\s+/g, ' ').trim().slice(0, 220);
}

function sanitizeFilename(name, idx) {
  const clean = String(name || `attachment-${idx + 1}`)
    .replace(/[\\/\0\r\n]+/g, '_')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim()
    .slice(0, 120);
  return clean || `attachment-${idx + 1}`;
}

function parseReferencesList(rawRefs) {
  const clean = String(rawRefs || '').trim();
  if (!clean) return [];
  const matches = clean.match(/<[^<>\s]+>/g);
  if (matches) return matches.map((s) => s.trim());
  return clean
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-12);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderPlainTextAsSafeEmailHtml(text) {
  const paragraphs = String(text || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 12px;line-height:1.55;">${escapeHtml(p).replace(/\n/g, '<br />')}</p>`)
    .join('');
  return `<!doctype html><html lang="en"><body style="margin:0;padding:18px;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#111827;background:#ffffff;">${paragraphs || '<p></p>'}</body></html>`;
}

async function resolveThreadId(db, { mailbox, inReplyTo, referencesHeader, subjectNorm, senderAddress = '' }) {
  const refIds = [];
  const cleanReply = sanitizeHeaderValue(inReplyTo, 300);
  if (cleanReply) refIds.push(cleanReply);
  for (const r of parseReferencesList(referencesHeader).reverse()) {
    if (!refIds.includes(r)) refIds.push(r);
  }
  for (const mid of refIds.slice(0, 8)) {
    const row = await db.get(
      'SELECT thread_id FROM admin_email_messages WHERE mailbox = ? AND message_id = ? LIMIT 1',
      [mailbox, mid]
    );
    if (row?.thread_id) return String(row.thread_id);
  }
  if (subjectNorm && subjectNorm !== '(no subject)') {
    const cleanSender = normalizeEmailAddress(senderAddress);
    const row = cleanSender
      ? await db.get(
          `SELECT thread_id FROM admin_email_messages
           WHERE mailbox = ? AND subject_norm = ? AND (from_address = ? OR to_address = ?)
           ORDER BY created_at_ms DESC LIMIT 1`,
          [mailbox, subjectNorm, cleanSender, cleanSender]
        )
      : await db.get(
          `SELECT thread_id FROM admin_email_messages
           WHERE mailbox = ? AND subject_norm = ?
           ORDER BY created_at_ms DESC LIMIT 1`,
          [mailbox, subjectNorm]
        );
    if (row?.thread_id) return String(row.thread_id);
  }
  return randomId('thr');
}

function formatMessageRow(row) {
  if (!row) return null;
  let attachments = [];
  try {
    const parsed = JSON.parse(row.attachments_json || '[]');
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    attachments = [];
  }
  return {
    id: row.id,
    threadId: row.thread_id,
    mailbox: row.mailbox,
    direction: row.direction,
    fromAddress: row.from_address,
    fromName: row.from_name || '',
    toAddress: row.to_address,
    replyTo: row.reply_to || '',
    cc: row.cc || '',
    subject: row.subject || '(no subject)',
    snippet: row.snippet || '',
    bodyText: row.body_text || '',
    bodyHtml: row.body_html || '',
    hasHtml: Boolean(row.body_html),
    messageId: row.message_id || '',
    inReplyTo: row.in_reply_to || '',
    referencesHeader: row.references_header || '',
    attachments,
    rawR2Key: row.raw_r2_key || '',
    rawSizeBytes: Number(row.raw_size_bytes || 0),
    isRead: Number(row.is_read || 0) === 1,
    isArchived: Number(row.is_archived || 0) === 1,
    status: row.status || 'received',
    sentByAdmin: row.sent_by_admin || '',
    forwardedTo: row.forwarded_to || '',
    createdAt: row.created_at,
    createdAtMs: Number(row.created_at_ms || 0)
  };
}

/**
 * Buffers a Cloudflare Email Routing `ForwardableEmailMessage` once, parses it via `postal-mime`,
 * saves metadata to D1 and raw `.eml` + attachments to R2, and rejects unconfigured recipients.
 */
export async function ingestInboundEmail(db, message, { env = {}, mediaBucket = null, nowMs = Date.now() } = {}) {
  const envelopeTo = normalizeEmailAddress(message?.to);
  const mailboxMeta = resolveAllowedMailbox(envelopeTo, env);
  if (!mailboxMeta) {
    message?.setReject?.('550 5.1.1 Mailbox does not exist');
    return { accepted: false, reason: 'unknown_mailbox', to: envelopeTo };
  }

  // Buffer message.raw exactly once (ForwardableEmailMessage.raw is a single-use ReadableStream).
  const rawBuffer =
    message.raw instanceof ArrayBuffer
      ? message.raw
      : ArrayBuffer.isView(message.raw)
        ? message.raw.buffer.slice(message.raw.byteOffset, message.raw.byteOffset + message.raw.byteLength)
        : await new Response(message.raw).arrayBuffer();

  const rawBytes = rawBuffer.byteLength;
  const parsed = await PostalMime.parse(rawBuffer);

  const envelopeFrom = normalizeEmailAddress(message?.from);
  const headerFrom = normalizeEmailAddress(parsed?.from?.address || '');
  const fromAddress = envelopeFrom || headerFrom || 'unknown@invalid';
  const fromName = sanitizeHeaderValue(parsed?.from?.name || '', 160);
  const replyToHeader =
    normalizeEmailAddress(parsed?.replyTo?.[0]?.address || message?.headers?.get?.('reply-to') || '') || '';
  const ccList = Array.isArray(parsed?.cc)
    ? parsed.cc.map((c) => normalizeEmailAddress(c?.address)).filter(Boolean).join(', ').slice(0, 600)
    : '';

  const subject = sanitizeHeaderValue(
    parsed?.subject || message?.headers?.get?.('subject') || '(no subject)',
    300
  );
  const subjectNorm = normalizeThreadSubject(subject);
  const bodyText = String(parsed?.text || '').slice(0, MAX_TEXT_CHARS);
  const bodyHtml = String(parsed?.html || '').slice(0, MAX_HTML_CHARS);
  const snippet = makeSnippet(bodyText, bodyHtml);
  const messageId =
    sanitizeHeaderValue(parsed?.messageId || message?.headers?.get?.('message-id') || '', 300) ||
    `<${randomId('in')}@${EMAIL_DOMAIN}>`;
  const inReplyTo = sanitizeHeaderValue(
    parsed?.inReplyTo || message?.headers?.get?.('in-reply-to') || '',
    300
  );
  const referencesHeader = sanitizeHeaderValue(
    parsed?.references || message?.headers?.get?.('references') || '',
    1800
  );

  const id = randomId('eml');
  const threadId = await resolveThreadId(db, {
    mailbox: mailboxMeta.address,
    inReplyTo,
    referencesHeader,
    subjectNorm,
    senderAddress: fromAddress
  });

  // Store raw MIME archive in R2 when within size budget
  let rawR2Key = '';
  if (mediaBucket && typeof mediaBucket.put === 'function' && rawBytes > 0 && rawBytes <= MAX_RAW_EML_BYTES) {
    rawR2Key = `email-inbox/raw/${id}.eml`;
    await mediaBucket
      .put(rawR2Key, rawBuffer, {
        httpMetadata: { contentType: 'message/rfc822' }
      })
      .catch(() => {
        rawR2Key = '';
      });
  }

  // Persist binary attachments in R2 separately from D1 metadata
  const storedAttachments = [];
  let totalAttBytes = 0;
  const rawAttachments = Array.isArray(parsed?.attachments) ? parsed.attachments : [];
  for (let i = 0; i < rawAttachments.length && storedAttachments.length < MAX_ATTACHMENT_COUNT; i += 1) {
    const att = rawAttachments[i];
    const content = att?.content;
    const byteLen =
      content instanceof ArrayBuffer
        ? content.byteLength
        : ArrayBuffer.isView(content)
          ? content.byteLength
          : typeof content === 'string'
            ? new TextEncoder().encode(content).byteLength
            : 0;
    const filename = sanitizeFilename(att?.filename, i);
    const mimeType = sanitizeHeaderValue(att?.mimeType || 'application/octet-stream', 120);
    let r2Key = '';
    if (
      mediaBucket &&
      typeof mediaBucket.put === 'function' &&
      byteLen > 0 &&
      byteLen <= MAX_ATTACHMENT_BYTES &&
      totalAttBytes + byteLen <= MAX_TOTAL_ATTACHMENTS_BYTES
    ) {
      r2Key = `email-inbox/att/${id}/${i}-${filename}`;
      try {
        await mediaBucket.put(r2Key, content, {
          httpMetadata: { contentType: mimeType }
        });
        totalAttBytes += byteLen;
      } catch {
        r2Key = '';
      }
    }
    storedAttachments.push({
      index: storedAttachments.length,
      filename,
      mimeType,
      sizeBytes: byteLen,
      stored: Boolean(r2Key),
      r2Key
    });
  }

  // Optional non-blocking copy forwarding when operator sets verified EMAIL_FORWARD_TO
  const forwardTo = normalizeEmailAddress(env?.EMAIL_FORWARD_TO || '');
  let forwardedTo = '';
  if (forwardTo && typeof message?.forward === 'function') {
    try {
      await message.forward(forwardTo, new Headers({ 'X-Original-Recipient': envelopeTo || mailboxMeta.address }));
      forwardedTo = forwardTo;
    } catch {
      forwardedTo = '';
    }
  }

  const createdAt = new Date(nowMs).toISOString();
  await db.run(
    `INSERT INTO admin_email_messages (
      id, thread_id, mailbox, direction, from_address, from_name, to_address, reply_to, cc,
      subject, subject_norm, snippet, body_text, body_html, message_id, in_reply_to,
      references_header, attachments_json, raw_r2_key, raw_size_bytes, is_read, is_archived,
      status, sent_by_admin, forwarded_to, created_at, created_at_ms
    ) VALUES (?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'received', '', ?, ?, ?)`,
    [
      id,
      threadId,
      mailboxMeta.address,
      fromAddress,
      fromName,
      envelopeTo || mailboxMeta.address,
      replyToHeader,
      ccList,
      subject,
      subjectNorm,
      snippet,
      bodyText,
      bodyHtml,
      messageId,
      inReplyTo,
      referencesHeader,
      JSON.stringify(storedAttachments),
      rawR2Key,
      rawBytes,
      forwardedTo,
      createdAt,
      nowMs
    ]
  );

  // Un-archive thread if a new inbound reply arrives
  await db.run(
    'UPDATE admin_email_messages SET is_archived = 0 WHERE thread_id = ? AND is_archived = 1',
    [threadId]
  );

  return {
    accepted: true,
    id,
    threadId,
    mailbox: mailboxMeta.address,
    fromAddress,
    subject,
    attachmentCount: storedAttachments.length,
    forwardedTo
  };
}

/**
 * Returns configured `@spray.land` mailboxes with live unread & total counts plus readiness flags.
 */
export async function getMailboxSummary(db, { env = {} } = {}) {
  const configured = getConfiguredMailboxes(env);
  const rows = await db.all(
    `SELECT
       mailbox,
       COUNT(*) AS total_messages,
       COUNT(DISTINCT thread_id) AS total_threads,
       SUM(CASE WHEN direction = 'inbound' AND is_read = 0 AND is_archived = 0 THEN 1 ELSE 0 END) AS unread_count,
       SUM(CASE WHEN is_archived = 0 THEN 1 ELSE 0 END) AS active_count,
       MAX(created_at_ms) AS last_message_at_ms
     FROM admin_email_messages
     GROUP BY mailbox`
  );
  const byMailbox = new Map((rows || []).map((r) => [String(r.mailbox).toLowerCase(), r]));
  let totalUnread = 0;
  let totalThreads = 0;
  const mailboxes = configured.map((m) => {
    const stat = byMailbox.get(m.address);
    const unreadCount = Number(stat?.unread_count || 0);
    const threadCount = Number(stat?.total_threads || 0);
    totalUnread += unreadCount;
    totalThreads += threadCount;
    return {
      ...m,
      unreadCount,
      threadCount,
      totalMessages: Number(stat?.total_messages || 0),
      lastMessageAt: stat?.last_message_at_ms ? new Date(Number(stat.last_message_at_ms)).toISOString() : ''
    };
  });
  return {
    domain: EMAIL_DOMAIN,
    sendBindingConfigured: Boolean(env?.EMAIL && typeof env.EMAIL.send === 'function'),
    forwardCopyTo: normalizeEmailAddress(env?.EMAIL_FORWARD_TO || ''),
    totalUnread,
    totalThreads,
    mailboxes
  };
}

/**
 * Lists deduplicated conversation threads ordered by most recent message.
 */
export async function listMailboxThreads(
  db,
  { mailbox = 'all', folder = 'inbox', q = '', limit = 50, env = {} } = {}
) {
  const cappedLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const cleanMailbox = String(mailbox || 'all').trim().toLowerCase();
  const cleanFolder = ['inbox', 'sent', 'unread', 'archived', 'all'].includes(String(folder || '').toLowerCase())
    ? String(folder).toLowerCase()
    : 'inbox';
  const cleanQ = String(q || '').trim().toLowerCase();

  const where = [];
  const params = [];
  if (cleanMailbox && cleanMailbox !== 'all') {
    const resolved = resolveAllowedMailbox(cleanMailbox, env);
    if (!resolved) {
      return { threads: [], mailbox: cleanMailbox, folder: cleanFolder };
    }
    where.push('mailbox = ?');
    params.push(resolved.address);
  }
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    where.push(
      '(LOWER(from_address) LIKE ? OR LOWER(from_name) LIKE ? OR LOWER(to_address) LIKE ? OR LOWER(subject) LIKE ? OR LOWER(snippet) LIKE ?)'
    );
    params.push(like, like, like, like, like);
  }

  const sql = `
    SELECT id, thread_id, mailbox, direction, from_address, from_name, to_address,
           subject, snippet, attachments_json, is_read, is_archived, created_at, created_at_ms
    FROM admin_email_messages
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at_ms DESC
    LIMIT 600
  `;
  const rows = (await db.all(sql, params)) || [];
  const threadMap = new Map();
  for (const r of rows) {
    const tid = String(r.thread_id);
    let attCount = 0;
    try {
      const a = JSON.parse(r.attachments_json || '[]');
      attCount = Array.isArray(a) ? a.length : 0;
    } catch {
      attCount = 0;
    }
    const existing = threadMap.get(tid);
    const isUnreadInbound = r.direction === 'inbound' && Number(r.is_read || 0) === 0;
    const isArchived = Number(r.is_archived || 0) === 1;
    if (!existing) {
      threadMap.set(tid, {
        threadId: tid,
        latestMessageId: r.id,
        mailbox: r.mailbox,
        subject: r.subject || '(no subject)',
        snippet: r.snippet || '',
        latestDirection: r.direction,
        counterpartyAddress: r.direction === 'inbound' ? r.from_address : r.to_address,
        counterpartyName: r.direction === 'inbound' ? r.from_name || '' : '',
        messageCount: 1,
        unreadCount: isUnreadInbound ? 1 : 0,
        hasInbound: r.direction === 'inbound',
        hasOutbound: r.direction === 'outbound',
        allArchived: isArchived,
        attachmentCount: attCount,
        lastMessageAt: r.created_at,
        lastMessageAtMs: Number(r.created_at_ms || 0)
      });
    } else {
      existing.messageCount += 1;
      if (isUnreadInbound) existing.unreadCount += 1;
      if (r.direction === 'inbound') {
        existing.hasInbound = true;
        if (!existing.counterpartyName && r.from_name) existing.counterpartyName = r.from_name;
      }
      if (r.direction === 'outbound') existing.hasOutbound = true;
      if (!isArchived) existing.allArchived = false;
      existing.attachmentCount += attCount;
    }
  }

  let threads = Array.from(threadMap.values());
  if (cleanFolder === 'inbox') threads = threads.filter((t) => !t.allArchived && t.hasInbound);
  else if (cleanFolder === 'sent') threads = threads.filter((t) => !t.allArchived && t.hasOutbound);
  else if (cleanFolder === 'unread') threads = threads.filter((t) => !t.allArchived && t.unreadCount > 0);
  else if (cleanFolder === 'archived') threads = threads.filter((t) => t.allArchived);

  threads.sort((a, b) => b.lastMessageAtMs - a.lastMessageAtMs);
  return {
    mailbox: cleanMailbox || 'all',
    folder: cleanFolder,
    threads: threads.slice(0, cappedLimit)
  };
}

/**
 * Loads all messages in a thread chronologically and optionally marks inbound messages read.
 */
export async function getMailboxThread(db, threadId, { markRead = true } = {}) {
  const cleanId = String(threadId || '').trim();
  if (!cleanId) return null;
  const rows = (await db.all(
    'SELECT * FROM admin_email_messages WHERE thread_id = ? ORDER BY created_at_ms ASC',
    [cleanId]
  )) || [];
  if (rows.length === 0) return null;
  if (markRead && rows.some((r) => r.direction === 'inbound' && Number(r.is_read || 0) === 0)) {
    await db.run(
      "UPDATE admin_email_messages SET is_read = 1 WHERE thread_id = ? AND direction = 'inbound' AND is_read = 0",
      [cleanId]
    );
    for (const r of rows) {
      if (r.direction === 'inbound') r.is_read = 1;
    }
  }
  const messages = rows.map(formatMessageRow);
  const lastInbound = [...messages].reverse().find((m) => m.direction === 'inbound') || null;
  return {
    threadId: cleanId,
    mailbox: messages[0].mailbox,
    subject: messages[0].subject,
    isArchived: messages.every((m) => m.isArchived),
    defaultReplyTo: lastInbound ? lastInbound.replyTo || lastInbound.fromAddress : messages[messages.length - 1].toAddress,
    lastInboundMessageId: lastInbound?.id || '',
    messages
  };
}

/**
 * Updates read or archived flags on an entire thread.
 */
export async function updateMailboxThreadState(db, threadId, { isRead = undefined, isArchived = undefined } = {}) {
  const cleanId = String(threadId || '').trim();
  if (!cleanId) return { updated: false };
  const sets = [];
  const params = [];
  if (typeof isRead === 'boolean') {
    sets.push('is_read = ?');
    params.push(isRead ? 1 : 0);
  }
  if (typeof isArchived === 'boolean') {
    sets.push('is_archived = ?');
    params.push(isArchived ? 1 : 0);
  }
  if (sets.length === 0) return { updated: false };
  params.push(cleanId);
  await db.run(`UPDATE admin_email_messages SET ${sets.join(', ')} WHERE thread_id = ?`, params);
  return { updated: true, threadId: cleanId };
}

/**
 * Deletes a conversation thread from D1 and best-effort deletes raw `.eml` & attachments from R2.
 */
export async function deleteMailboxThread(db, threadId, { mediaBucket = null } = {}) {
  const cleanId = String(threadId || '').trim();
  if (!cleanId) return { deleted: 0 };
  const rows = (await db.all(
    'SELECT id, raw_r2_key, attachments_json FROM admin_email_messages WHERE thread_id = ?',
    [cleanId]
  )) || [];
  if (rows.length === 0) return { deleted: 0 };
  if (mediaBucket && typeof mediaBucket.delete === 'function') {
    const keys = [];
    for (const r of rows) {
      if (r.raw_r2_key) keys.push(r.raw_r2_key);
      try {
        for (const att of JSON.parse(r.attachments_json || '[]')) {
          if (att?.r2Key) keys.push(att.r2Key);
        }
      } catch {
        // ignore malformed json
      }
    }
    if (keys.length > 0) {
      await mediaBucket.delete(keys).catch(() => {});
    }
  }
  await db.run('DELETE FROM admin_email_messages WHERE thread_id = ?', [cleanId]);
  return { deleted: rows.length, threadId: cleanId };
}

/**
 * Looks up a stored attachment descriptor so the Worker can stream it safely with `Content-Disposition: attachment`.
 */
export async function getMailboxAttachmentDescriptor(db, messageId, attachmentIndex) {
  const cleanId = String(messageId || '').trim();
  const idx = Number(attachmentIndex);
  if (!cleanId || !Number.isInteger(idx) || idx < 0) return null;
  const row = await db.get(
    'SELECT id, attachments_json FROM admin_email_messages WHERE id = ? LIMIT 1',
    [cleanId]
  );
  if (!row) return null;
  try {
    const list = JSON.parse(row.attachments_json || '[]');
    const item = Array.isArray(list) ? list[idx] : null;
    if (!item || !item.r2Key) return null;
    return {
      filename: sanitizeFilename(item.filename, idx),
      mimeType: sanitizeHeaderValue(item.mimeType || 'application/octet-stream', 120),
      r2Key: String(item.r2Key)
    };
  } catch {
    return null;
  }
}

/**
 * Sends a brand-new email or threaded RFC 2822 reply *from* an allowlisted `@spray.land` address
 * using the native Cloudflare Workers `send_email` binding (`from: { email, name }`, `replyTo`).
 */
export async function sendMailboxEmail(
  db,
  {
    env = {},
    fromMailbox,
    toAddress,
    subject = '',
    bodyText = '',
    replyToMessageId = '',
    sentByAdmin = '',
    nowMs = Date.now()
  }
) {
  const emailBinding = env?.EMAIL;
  if (!emailBinding || typeof emailBinding.send !== 'function') {
    return {
      ok: false,
      status: 503,
      code: 'EMAIL_BINDING_MISSING',
      error: 'Cloudflare send_email binding (EMAIL) is not configured on this Worker.'
    };
  }

  let original = null;
  if (replyToMessageId) {
    original = await db.get('SELECT * FROM admin_email_messages WHERE id = ? LIMIT 1', [
      String(replyToMessageId).trim()
    ]);
    if (!original) {
      return { ok: false, status: 404, code: 'ORIGINAL_NOT_FOUND', error: 'Message to reply to was not found.' };
    }
  }

  const mailboxMeta = resolveAllowedMailbox(fromMailbox || original?.mailbox || '', env);
  if (!mailboxMeta) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_FROM_MAILBOX',
      error: `Sender must be an authorized @${EMAIL_DOMAIN} mailbox.`
    };
  }

  const cleanTo = normalizeEmailAddress(
    toAddress || (original ? original.reply_to || original.from_address : '')
  );
  if (!cleanTo) {
    return { ok: false, status: 400, code: 'INVALID_RECIPIENT', error: 'Enter a valid recipient email address.' };
  }

  const cleanText = String(bodyText || '').trim();
  if (!cleanText) {
    return { ok: false, status: 400, code: 'EMPTY_BODY', error: 'Message body cannot be empty.' };
  }
  if (cleanText.length > MAX_TEXT_CHARS) {
    return { ok: false, status: 400, code: 'BODY_TOO_LONG', error: 'Message body exceeds maximum length.' };
  }

  let cleanSubject = sanitizeHeaderValue(subject, 300);
  if (!cleanSubject && original) {
    const origSubj = sanitizeHeaderValue(original.subject || '(no subject)', 280);
    cleanSubject = /^re:/i.test(origSubj) ? origSubj : `Re: ${origSubj}`;
  }
  if (!cleanSubject) {
    return { ok: false, status: 400, code: 'EMPTY_SUBJECT', error: 'Subject cannot be empty.' };
  }

  const headers = {};
  let inReplyTo = '';
  let referencesHeader = '';
  if (original?.message_id) {
    inReplyTo = sanitizeHeaderValue(original.message_id, 300);
    const prevRefs = parseReferencesList(original.references_header);
    if (!prevRefs.includes(inReplyTo)) prevRefs.push(inReplyTo);
    referencesHeader = sanitizeHeaderValue(prevRefs.slice(-12).join(' '), 1800);
    headers['In-Reply-To'] = inReplyTo;
    headers.References = referencesHeader;
  }

  const html = renderPlainTextAsSafeEmailHtml(cleanText);
  let providerMessageId = '';
  try {
    const result = await emailBinding.send({
      to: cleanTo,
      from: { email: mailboxMeta.address, name: mailboxMeta.displayName },
      replyTo: mailboxMeta.address,
      subject: cleanSubject,
      text: cleanText,
      html,
      ...(Object.keys(headers).length > 0 ? { headers } : {})
    });
    providerMessageId = sanitizeHeaderValue(result?.messageId || '', 300);
  } catch (err) {
    const code = String(err?.code || 'SEND_FAILED');
    return {
      ok: false,
      status: 502,
      code,
      error: String(err?.message || 'Cloudflare Email Sending rejected the message.')
    };
  }

  const id = randomId('eml');
  const subjectNorm = normalizeThreadSubject(cleanSubject);
  const threadId = original?.thread_id
    ? String(original.thread_id)
    : randomId('thr');
  const storedMessageId = providerMessageId
    ? providerMessageId.startsWith('<')
      ? providerMessageId
      : `<${providerMessageId}>`
    : `<${id}@${EMAIL_DOMAIN}>`;
  const createdAt = new Date(nowMs).toISOString();

  await db.run(
    `INSERT INTO admin_email_messages (
      id, thread_id, mailbox, direction, from_address, from_name, to_address, reply_to, cc,
      subject, subject_norm, snippet, body_text, body_html, message_id, in_reply_to,
      references_header, attachments_json, raw_r2_key, raw_size_bytes, is_read, is_archived,
      status, sent_by_admin, forwarded_to, created_at, created_at_ms
    ) VALUES (?, ?, ?, 'outbound', ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, '[]', '', 0, 1, 0, 'sent', ?, '', ?, ?)`,
    [
      id,
      threadId,
      mailboxMeta.address,
      mailboxMeta.address,
      mailboxMeta.displayName,
      cleanTo,
      mailboxMeta.address,
      cleanSubject,
      subjectNorm,
      makeSnippet(cleanText),
      cleanText,
      html,
      storedMessageId,
      inReplyTo,
      referencesHeader,
      sanitizeHeaderValue(sentByAdmin, 160),
      createdAt,
      nowMs
    ]
  );

  const saved = await db.get('SELECT * FROM admin_email_messages WHERE id = ? LIMIT 1', [id]);
  return {
    ok: true,
    status: 200,
    messageId: storedMessageId,
    threadId,
    message: formatMessageRow(saved)
  };
}
