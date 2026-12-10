import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CORE_SPRAYLAND_MAILBOXES,
  SECURITY_TXT_EXPIRES,
  buildSecurityTxt,
  deleteMailboxThread,
  getMailboxAttachmentDescriptor,
  getMailboxSummary,
  getMailboxThread,
  ingestInboundEmail,
  listMailboxThreads,
  resolveAllowedMailbox,
  sanitizeHeaderValue,
  sendMailboxEmail,
  updateMailboxThreadState
} from '../shared/adminMailboxService.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const MIGRATION_SQL = fs.readFileSync(
  path.join(REPO_ROOT, 'worker', 'migrations', '0032_admin_email_inbox.sql'),
  'utf8'
);

function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(MIGRATION_SQL);
  return {
    sqlite,
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    }
  };
}

function createMockBucket() {
  const store = new Map();
  return {
    store,
    async put(key, value, options = {}) {
      store.set(key, { value, options });
    },
    async get(key) {
      return store.get(key) ?? null;
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        store.delete(key);
      }
    }
  };
}

function makeRawStream(rawString) {
  const bytes = new TextEncoder().encode(rawString);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  });
}

function makeMultipartEmail({
  from = 'Alice Creator <alice@example.com>',
  to = 'support@spray.land',
  subject = 'Need help migrating my land',
  messageId = '<msg-1@example.com>',
  inReplyTo = '',
  references = '',
  replyTo = '',
  text = 'Hello SPRAY.LAND support!\nCan you inspect my parcel?',
  html = '<p>Hello <b>SPRAY.LAND</b> support!</p><script>alert(1)</script>',
  attachmentName = 'notes.txt',
  attachmentText = 'parcel-id: 42'
}) {
  const boundary = '----sprayland-test-boundary';
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: ${messageId}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    ...(references ? [`References: ${references}`] : []),
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    '',
    text,
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    '',
    html,
    ...(attachmentName
      ? [
          `--${boundary}`,
          `Content-Type: text/plain; name="${attachmentName}"`,
          `Content-Disposition: attachment; filename="${attachmentName}"`,
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(attachmentText, 'utf8').toString('base64')
        ]
      : []),
    `--${boundary}--`,
    ''
  ];
  return lines.join('\r\n');
}

test('resolveAllowedMailbox allows the 5 core addresses, +tag subaddressing, and EMAIL_EXTRA_MAILBOXES only', () => {
  assert.deepEqual(
    CORE_SPRAYLAND_MAILBOXES.map((m) => m.address),
    [
      'hello@spray.land',
      'support@spray.land',
      'notifications@spray.land',
      'security@spray.land',
      'legal@spray.land'
    ]
  );

  for (const addr of [
    'hello@spray.land',
    'SUPPORT@SPRAY.LAND',
    'support+mainnet@spray.land',
    'notifications+vapid@spray.land',
    'security@spray.land',
    'legal@spray.land'
  ]) {
    const resolved = resolveAllowedMailbox(addr);
    assert.ok(resolved, `Expected ${addr} to resolve`);
    assert.ok(resolved.address.endsWith('@spray.land'));
  }

  assert.equal(resolveAllowedMailbox('support+mainnet@spray.land')?.address, 'support@spray.land');
  assert.equal(resolveAllowedMailbox('unknown@spray.land'), null);
  assert.equal(resolveAllowedMailbox('max@spray.land'), null);
  assert.equal(resolveAllowedMailbox('hello@evil.example'), null);
  assert.equal(
    resolveAllowedMailbox('press@spray.land', { EMAIL_EXTRA_MAILBOXES: 'press@spray.land, bad@other.com' })?.address,
    'press@spray.land'
  );
  assert.equal(
    resolveAllowedMailbox('bad@other.com', { EMAIL_EXTRA_MAILBOXES: 'press@spray.land, bad@other.com' }),
    null
  );
  assert.equal(sanitizeHeaderValue('Hello\r\nBcc: spy@evil.example'), 'Hello Bcc: spy@evil.example');
});

test('ingestInboundEmail rejects unknown recipients with 550 5.1.1', async () => {
  const db = createTestDb();
  let rejectedReason = '';
  const res = await ingestInboundEmail(db, {
    from: 'sender@example.com',
    to: 'nobody@spray.land',
    raw: makeRawStream('Subject: hi\r\n\r\nbody'),
    setReject(reason) {
      rejectedReason = reason;
    }
  });
  assert.equal(res.accepted, false);
  assert.equal(res.reason, 'unknown_mailbox');
  assert.match(rejectedReason, /^550 5\.1\.1/);
  const rows = await db.all('SELECT id FROM admin_email_messages');
  assert.equal(rows.length, 0);
});

test('ingestInboundEmail parses MIME, stores raw .eml + attachment in R2, threads replies, and isolates unrelated senders', async () => {
  const db = createTestDb();
  const bucket = createMockBucket();

  const forwardedCalls = [];
  const first = await ingestInboundEmail(
    db,
    {
      from: 'alice@example.com',
      to: 'support+mainnet@spray.land',
      raw: makeRawStream(makeMultipartEmail({ messageId: '<msg-1@example.com>' })),
      async forward(target) {
        forwardedCalls.push(target);
        throw new Error('simulated forward failure must not fail ingest');
      }
    },
    { env: { EMAIL_FORWARD_TO: 'ops-backup@example.com' }, mediaBucket: bucket, nowMs: 1_700_000_000_000 }
  );

  assert.equal(first.accepted, true);
  assert.equal(first.mailbox, 'support@spray.land');
  assert.equal(first.attachmentCount, 1);
  assert.equal(forwardedCalls[0], 'ops-backup@example.com');
  assert.equal(first.forwardedTo, '');
  assert.equal(bucket.store.size, 2); // raw .eml + notes.txt

  // Archive the thread, then deliver an In-Reply-To follow-up (should re-open / un-archive thread)
  await updateMailboxThreadState(db, first.threadId, { isArchived: true });
  const second = await ingestInboundEmail(
    db,
    {
      from: 'alice@example.com',
      to: 'support@spray.land',
      raw: makeRawStream(
        makeMultipartEmail({
          messageId: '<msg-2@example.com>',
          inReplyTo: '<msg-1@example.com>',
          subject: 'Different subject line',
          text: 'Following up with screenshot.',
          attachmentName: ''
        })
      )
    },
    { mediaBucket: bucket, nowMs: 1_700_000_010_000 }
  );
  assert.equal(second.threadId, first.threadId);

  // Subject fallback for same sender without In-Reply-To joins same thread
  const third = await ingestInboundEmail(
    db,
    {
      from: 'alice@example.com',
      to: 'support@spray.land',
      raw: makeRawStream(
        makeMultipartEmail({
          messageId: '<msg-3@example.com>',
          subject: 'Re: Need help migrating my land',
          text: 'One more detail.',
          attachmentName: ''
        })
      )
    },
    { mediaBucket: bucket, nowMs: 1_700_000_020_000 }
  );
  assert.equal(third.threadId, first.threadId);

  // Unrelated sender using the exact same subject without In-Reply-To gets a separate thread
  const bob = await ingestInboundEmail(
    db,
    {
      from: 'bob@example.com',
      to: 'support@spray.land',
      raw: makeRawStream(
        makeMultipartEmail({
          from: 'Bob <bob@example.com>',
          messageId: '<bob-1@example.com>',
          subject: 'Need help migrating my land',
          text: 'Unrelated ticket from Bob.',
          attachmentName: ''
        })
      )
    },
    { mediaBucket: bucket, nowMs: 1_700_000_030_000 }
  );
  assert.notEqual(bob.threadId, first.threadId);

  // Summary, listing, read tracking, attachment descriptor, and deletion
  const summaryBefore = await getMailboxSummary(db, { env: { EMAIL: { send: async () => ({}) } } });
  assert.equal(summaryBefore.sendBindingConfigured, true);
  assert.equal(summaryBefore.totalUnread, 4);
  assert.equal(summaryBefore.totalThreads, 2);

  const searchBob = await listMailboxThreads(db, { mailbox: 'support@spray.land', folder: 'inbox', q: 'bob' });
  assert.equal(searchBob.threads.length, 1);
  assert.equal(searchBob.threads[0].threadId, bob.threadId);

  const detail = await getMailboxThread(db, first.threadId, { markRead: true });
  assert.equal(detail.isArchived, false);
  assert.equal(detail.messages.length, 3);
  assert.equal(detail.messages.every((m) => m.isRead), true);

  const summaryAfterRead = await getMailboxSummary(db);
  assert.equal(summaryAfterRead.totalUnread, 1);

  const att = await getMailboxAttachmentDescriptor(db, first.id, 0);
  assert.ok(att);
  assert.equal(att.filename, 'notes.txt');
  assert.ok(bucket.store.has(att.r2Key));

  const del = await deleteMailboxThread(db, first.threadId, { mediaBucket: bucket });
  assert.equal(del.deleted, 3);
  assert.equal(bucket.store.has(att.r2Key), false);
});

test('sendMailboxEmail validates inputs, uses Cloudflare Workers send_email shape, and stores threaded replies', async () => {
  const db = createTestDb();
  const missing = await sendMailboxEmail(db, {
    env: {},
    fromMailbox: 'hello@spray.land',
    toAddress: 'user@example.com',
    subject: 'Hi',
    bodyText: 'Test'
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 503);

  const sentPayloads = [];
  const env = {
    EMAIL: {
      async send(payload) {
        sentPayloads.push(payload);
        return { messageId: 'cf-out-123@spray.land' };
      }
    }
  };

  const badFrom = await sendMailboxEmail(db, {
    env,
    fromMailbox: 'spoof@spray.land',
    toAddress: 'user@example.com',
    subject: 'Hi',
    bodyText: 'Test'
  });
  assert.equal(badFrom.ok, false);
  assert.equal(badFrom.status, 400);

  const badTo = await sendMailboxEmail(db, {
    env,
    fromMailbox: 'hello@spray.land',
    toAddress: 'not-an-email',
    subject: 'Hi',
    bodyText: 'Test'
  });
  assert.equal(badTo.ok, false);
  assert.equal(badTo.status, 400);

  // Inbound message to reply to
  const inbound = await ingestInboundEmail(
    db,
    {
      from: 'creator@example.com',
      to: 'hello@spray.land',
      raw: makeRawStream(
        makeMultipartEmail({
          from: 'Creator <creator@example.com>',
          to: 'hello@spray.land',
          replyTo: 'reply-here@example.com',
          subject: 'Partnership idea',
          messageId: '<orig-99@example.com>',
          attachmentName: ''
        })
      )
    },
    { nowMs: 1_700_000_100_000 }
  );

  const reply = await sendMailboxEmail(db, {
    env,
    fromMailbox: 'hello@spray.land',
    replyToMessageId: inbound.id,
    bodyText: 'Thanks for reaching out!\nLet us chat.',
    sentByAdmin: 'admin@spray.land',
    nowMs: 1_700_000_200_000
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.threadId, inbound.threadId);
  assert.equal(sentPayloads.length, 1);
  assert.deepEqual(sentPayloads[0].from, { email: 'hello@spray.land', name: 'SPRAY.LAND' });
  assert.equal(sentPayloads[0].to, 'reply-here@example.com');
  assert.equal(sentPayloads[0].replyTo, 'hello@spray.land');
  assert.equal(sentPayloads[0].subject, 'Re: Partnership idea');
  assert.equal(sentPayloads[0].headers['In-Reply-To'], '<orig-99@example.com>');
  assert.equal(sentPayloads[0].headers.References, '<orig-99@example.com>');
  assert.match(sentPayloads[0].html, /Thanks for reaching out!/);

  // Fresh compose with CRLF header injection attempt stripped
  const compose = await sendMailboxEmail(db, {
    env,
    fromMailbox: 'security@spray.land',
    toAddress: 'researcher@example.com',
    subject: 'Disclosure received\r\nCc: leak@evil.example',
    bodyText: 'We confirmed your report.',
    sentByAdmin: 'admin@spray.land',
    nowMs: 1_700_000_300_000
  });
  assert.equal(compose.ok, true);
  assert.notEqual(compose.threadId, inbound.threadId);
  assert.equal(sentPayloads[1].subject, 'Disclosure received Cc: leak@evil.example');

  const sentFolder = await listMailboxThreads(db, { folder: 'sent' });
  assert.equal(sentFolder.threads.length, 2);
});

test('admin email inbox UI enforces sandboxed iframe preview and schemas stay mirrored', () => {
  const tabSource = fs.readFileSync(
    path.join(REPO_ROOT, 'client', 'src', 'admin', 'AdminEmailInboxTab.jsx'),
    'utf8'
  );
  assert.equal(/dangerouslySetInnerHTML/.test(tabSource), false);
  assert.match(tabSource, /<iframe[\s\S]*sandbox=""[\s\S]*referrerPolicy="no-referrer"/);

  const portalSource = fs.readFileSync(
    path.join(REPO_ROOT, 'client', 'src', 'admin', 'AdminPortalApp.jsx'),
    'utf8'
  );
  assert.match(portalSource, /import AdminEmailInboxTab from '\.\/AdminEmailInboxTab\.jsx';/);
  assert.match(portalSource, /<AdminEmailInboxTab/);

  const workerSchema = fs.readFileSync(path.join(REPO_ROOT, 'worker', 'schema.sql'), 'utf8');
  const serverDb = fs.readFileSync(path.join(REPO_ROOT, 'server', 'db.mjs'), 'utf8');
  const canaryWorkflow = fs.readFileSync(
    path.join(REPO_ROOT, '.github', 'workflows', 'cd-canary.yml'),
    'utf8'
  );
  assert.match(workerSchema, /CREATE TABLE IF NOT EXISTS admin_email_messages/);
  assert.match(serverDb, /CREATE TABLE IF NOT EXISTS admin_email_messages/);
  assert.match(canaryWorkflow, /0032_admin_email_inbox\.sql/);
  assert.match(portalSource, /visibilitychange/);
  assert.match(portalSource, /autoRefreshSec=\{autoRefreshSec\}/);
  assert.match(tabSource, /loadList\(\{ silent: true \}\)/);
});

test('buildSecurityTxt matches RFC 9116, static public file, and Worker route', () => {
  const txt = buildSecurityTxt('https://spray.land/');
  assert.match(txt, /^Contact: mailto:security@spray\.land$/m);
  assert.match(txt, new RegExp(`^Expires: ${SECURITY_TXT_EXPIRES.replace(/\./g, '\\.')}$`, 'm'));
  assert.match(txt, /^Preferred-Languages: en$/m);
  assert.match(txt, /^Canonical: https:\/\/spray\.land\/\.well-known\/security\.txt$/m);
  assert.equal(txt.endsWith('\n'), true);
  assert.ok(Number.isFinite(Date.parse(SECURITY_TXT_EXPIRES)));

  const staticTxt = fs
    .readFileSync(path.join(REPO_ROOT, 'client', 'public', '.well-known', 'security.txt'), 'utf8')
    .replace(/\r\n/g, '\n');
  assert.equal(staticTxt, txt);

  const workerSrc = fs.readFileSync(path.join(REPO_ROOT, 'worker', 'src', 'index.js'), 'utf8');
  assert.match(workerSrc, /pathname === '\/\.well-known\/security\.txt'/);
  assert.match(workerSrc, /buildSecurityTxt\(discoveryOrigin\)/);
});
