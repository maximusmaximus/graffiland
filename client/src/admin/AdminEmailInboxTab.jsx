import React, { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi } from './adminApi.js';

const FOLDERS = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'unread', label: 'Unread' },
  { id: 'sent', label: 'Sent' },
  { id: 'archived', label: 'Archived' },
  { id: 'all', label: 'All' }
];

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function fmtBytes(n) {
  const b = Number(n || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Full send & receive @spray.land email inbox tab inside admin.spray.land.
 * Renders inbound messages as plain text by default; optional HTML preview uses an empty-sandbox
 * iframe (`sandbox=""`) with `referrerPolicy="no-referrer"` so untrusted email markup cannot run scripts.
 */
export default function AdminEmailInboxTab({
  canSend = false,
  autoRefreshSec = 30,
  flash = null,
  onUnreadChange = null
}) {
  const [summary, setSummary] = useState(null);
  const [mailbox, setMailbox] = useState('all');
  const [folder, setFolder] = useState('inbox');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [threads, setThreads] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedThreadId, setSelectedThreadId] = useState('');
  const [threadDetail, setThreadDetail] = useState(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [htmlViewIds, setHtmlViewIds] = useState(() => new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Reply state
  const [replyFrom, setReplyFrom] = useState('support@spray.land');
  const [replyTo, setReplyTo] = useState('');
  const [replyBody, setReplyBody] = useState('');
  const [sendingReply, setSendingReply] = useState(false);

  // Compose state
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeFrom, setComposeFrom] = useState('hello@spray.land');
  const [composeTo, setComposeTo] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody] = useState('');
  const [sendingCompose, setSendingCompose] = useState(false);
  const [promoteDraft, setPromoteDraft] = useState(null);
  const [promotingBusy, setPromotingBusy] = useState(false);
  const pollInFlightRef = useRef(false);
  const selectedThreadIdRef = useRef('');
  const selectedLatestMsgIdRef = useRef('');

  useEffect(() => {
    selectedThreadIdRef.current = selectedThreadId;
  }, [selectedThreadId]);

  useEffect(() => {
    const msgs = threadDetail?.messages;
    selectedLatestMsgIdRef.current = Array.isArray(msgs) && msgs.length > 0 ? msgs[msgs.length - 1].id : '';
  }, [threadDetail]);

  const loadList = useCallback(
    async ({ nextMailbox = mailbox, nextFolder = folder, nextQuery = searchQuery, silent = false } = {}) => {
      if (silent && pollInFlightRef.current) return;
      if (silent) pollInFlightRef.current = true;
      else setLoadingList(true);
      try {
        const [sumRes, listRes] = await Promise.all([
          adminApi.getInboxSummary(),
          adminApi.listInboxThreads({
            mailbox: nextMailbox,
            folder: nextFolder,
            q: nextQuery,
            limit: 60
          })
        ]);
        const nextThreads = Array.isArray(listRes?.threads) ? listRes.threads : [];
        setSummary(sumRes);
        setThreads(nextThreads);
        onUnreadChange?.(Number(sumRes?.totalUnread || 0));

        // If a new reply arrived on the currently open thread during background polling, refresh
        // its messages quietly without disturbing an in-progress reply draft.
        const activeId = selectedThreadIdRef.current;
        if (silent && activeId) {
          const match = nextThreads.find((t) => t.threadId === activeId);
          if (match?.latestMessageId && match.latestMessageId !== selectedLatestMsgIdRef.current) {
            const fresh = await adminApi.getInboxThread(activeId, { markRead: false }).catch(() => null);
            if (fresh && selectedThreadIdRef.current === activeId) {
              setThreadDetail(fresh);
            }
          }
        }
      } catch (err) {
        if (!silent) flash?.(err?.message || 'Could not load @spray.land inbox', 'err');
      } finally {
        if (silent) pollInFlightRef.current = false;
        else setLoadingList(false);
      }
    },
    [mailbox, folder, searchQuery, flash, onUnreadChange]
  );

  const openThread = useCallback(
    async (threadId) => {
      if (!threadId) return;
      setSelectedThreadId(threadId);
      setConfirmDelete(false);
      setComposeOpen(false);
      setLoadingThread(true);
      try {
        const detail = await adminApi.getInboxThread(threadId, { markRead: true });
        setThreadDetail(detail);
        setReplyFrom(detail?.mailbox || 'support@spray.land');
        setReplyTo(detail?.defaultReplyTo || '');
        setReplyBody('');
        setHtmlViewIds(new Set());
        // Refresh unread badge quietly after marking read
        adminApi
          .getInboxSummary()
          .then((s) => {
            setSummary(s);
            onUnreadChange?.(Number(s?.totalUnread || 0));
          })
          .catch(() => {});
        setThreads((prev) =>
          prev.map((t) => (t.threadId === threadId ? { ...t, unreadCount: 0 } : t))
        );
      } catch (err) {
        flash?.(err?.message || 'Could not open thread', 'err');
      } finally {
        setLoadingThread(false);
      }
    },
    [flash, onUnreadChange]
  );

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (autoRefreshSec <= 0) return undefined;
    const poll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadList({ silent: true });
    };
    const intervalMs = Math.max(15, Number(autoRefreshSec) || 30) * 1000;
    const timer = window.setInterval(poll, intervalMs);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') poll();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [autoRefreshSec, loadList]);

  const handleToggleHtml = (msgId) => {
    setHtmlViewIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const cleaned = searchInput.trim();
    setSearchQuery(cleaned);
    loadList({ nextQuery: cleaned });
  };

  const handleThreadState = async (patch, successLabel) => {
    if (!threadDetail?.threadId) return;
    try {
      await adminApi.updateInboxThread(threadDetail.threadId, patch);
      flash?.(successLabel, 'ok');
      if (patch.isArchived === true) {
        setSelectedThreadId('');
        setThreadDetail(null);
      } else {
        setThreadDetail((prev) =>
          prev
            ? {
                ...prev,
                isArchived: typeof patch.isArchived === 'boolean' ? patch.isArchived : prev.isArchived
              }
            : prev
        );
      }
      loadList();
    } catch (err) {
      flash?.(err?.message || 'Could not update thread', 'err');
    }
  };

  const handleDeleteThread = async () => {
    if (!threadDetail?.threadId) return;
    try {
      await adminApi.deleteInboxThread(threadDetail.threadId);
      flash?.('Conversation deleted permanently.', 'ok');
      setConfirmDelete(false);
      setSelectedThreadId('');
      setThreadDetail(null);
      loadList();
    } catch (err) {
      flash?.(err?.message || 'Could not delete conversation', 'err');
    }
  };

  const handleSendReply = async (e) => {
    e.preventDefault();
    if (!threadDetail || !replyBody.trim() || sendingReply) return;
    const targetMsg =
      threadDetail.lastInboundMessageId ||
      threadDetail.messages?.[threadDetail.messages.length - 1]?.id ||
      '';
    setSendingReply(true);
    try {
      const res = await adminApi.sendInboxEmail({
        fromMailbox: replyFrom,
        toAddress: replyTo.trim(),
        replyToMessageId: targetMsg,
        bodyText: replyBody.trim()
      });
      if (!res?.ok) {
        throw new Error(res?.error || 'Could not send reply');
      }
      flash?.(`Reply sent from ${replyFrom} to ${replyTo.trim()}.`, 'ok');
      setReplyBody('');
      await openThread(threadDetail.threadId);
      loadList();
    } catch (err) {
      flash?.(err?.message || 'Reply send failed', 'err');
    } finally {
      setSendingReply(false);
    }
  };

  const handleSendCompose = async (e) => {
    e.preventDefault();
    if (!composeTo.trim() || !composeSubject.trim() || !composeBody.trim() || sendingCompose) return;
    setSendingCompose(true);
    try {
      const res = await adminApi.sendInboxEmail({
        fromMailbox: composeFrom,
        toAddress: composeTo.trim(),
        subject: composeSubject.trim(),
        bodyText: composeBody.trim()
      });
      if (!res?.ok) {
        throw new Error(res?.error || 'Could not send email');
      }
      flash?.(`Email sent from ${composeFrom} to ${composeTo.trim()}.`, 'ok');
      setComposeOpen(false);
      setComposeTo('');
      setComposeSubject('');
      setComposeBody('');
      setFolder('sent');
      await loadList({ nextFolder: 'sent' });
      if (res.threadId) openThread(res.threadId);
    } catch (err) {
      flash?.(err?.message || 'Email send failed', 'err');
    } finally {
      setSendingCompose(false);
    }
  };

  const handleDownloadAttachment = async (msgId, att) => {
    try {
      await adminApi.downloadInboxAttachment(msgId, att.index, att.filename);
    } catch (err) {
      flash?.(err?.message || 'Could not download attachment', 'err');
    }
  };

  const mailboxes = summary?.mailboxes || [];

  return (
    <section className="adm-card adm-mail-root" data-testid="admin-email-inbox-tab">
      <div className="adm-card-head adm-mail-head">
        <div>
          <h2 className="adm-card-title">📬 @spray.land Email Inbox</h2>
          <p className="adm-mail-sub">
            Receive &amp; reply directly across your core domain aliases via Cloudflare Email
            Routing and Email Sending.
          </p>
        </div>
        <div className="adm-mail-head-actions">
          {summary && (
            <span className={`adm-pill mono ${summary.sendBindingConfigured ? 'teal' : 'gold'}`}>
              {summary.sendBindingConfigured ? '● EMAIL Binding Ready' : '⏳ Send Binding Offline'}
            </span>
          )}
          <button
            type="button"
            className="adm-btn sm"
            onClick={() => loadList()}
            disabled={loadingList}
          >
            {loadingList ? 'Refreshing…' : '↻ Refresh'}
          </button>
          {canSend && (
            <button
              type="button"
              className="adm-btn sm primary"
              data-testid="inbox-compose-btn"
              onClick={() => {
                setComposeOpen(true);
                setComposeFrom(mailbox !== 'all' ? mailbox : 'hello@spray.land');
              }}
            >
              ✉️ Compose
            </button>
          )}
        </div>
      </div>

      {/* Mailbox pills */}
      <div className="adm-mail-aliases" role="tablist" aria-label="@spray.land mailboxes">
        <button
          type="button"
          role="tab"
          aria-selected={mailbox === 'all'}
          className={`adm-mail-alias-btn mono${mailbox === 'all' ? ' is-active' : ''}`}
          onClick={() => {
            setMailbox('all');
            loadList({ nextMailbox: 'all' });
          }}
        >
          <span>All Mailboxes</span>
          {(summary?.totalUnread || 0) > 0 && (
            <span className="adm-mail-badge">{summary.totalUnread}</span>
          )}
        </button>
        {mailboxes.map((m) => (
          <button
            key={m.address}
            type="button"
            role="tab"
            aria-selected={mailbox === m.address}
            title={m.description}
            className={`adm-mail-alias-btn mono${mailbox === m.address ? ' is-active' : ''}`}
            onClick={() => {
              setMailbox(m.address);
              loadList({ nextMailbox: m.address });
            }}
          >
            <span>{m.address}</span>
            {m.unreadCount > 0 && <span className="adm-mail-badge">{m.unreadCount}</span>}
          </button>
        ))}
      </div>

      {/* Folders + search */}
      <div className="adm-mail-toolbar">
        <div className="adm-mail-folders">
          {FOLDERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`adm-btn sm${folder === f.id ? ' primary' : ''}`}
              onClick={() => {
                setFolder(f.id);
                loadList({ nextFolder: f.id });
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
        <form className="adm-mail-search" onSubmit={handleSearchSubmit}>
          <input
            type="search"
            className="adm-input"
            placeholder="Search sender, subject, or text…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <button type="submit" className="adm-btn sm">
            Search
          </button>
          {searchQuery && (
            <button
              type="button"
              className="adm-btn sm"
              onClick={() => {
                setSearchInput('');
                setSearchQuery('');
                loadList({ nextQuery: '' });
              }}
            >
              Clear
            </button>
          )}
        </form>
      </div>

      {/* Main split pane */}
      <div className="adm-mail-split">
        <div className="adm-mail-list" data-testid="inbox-thread-list">
          {loadingList && threads.length === 0 ? (
            <div className="adm-mail-empty mono">Loading conversations…</div>
          ) : threads.length === 0 ? (
            <div className="adm-mail-empty">
              <strong>No conversations here yet.</strong>
              <p>
                Incoming emails routed to{' '}
                <code className="mono">{mailbox === 'all' ? '*@spray.land' : mailbox}</code> will
                appear right here automatically.
              </p>
            </div>
          ) : (
            threads.map((t) => (
              <button
                key={t.threadId}
                type="button"
                className={`adm-mail-row${t.threadId === selectedThreadId ? ' is-selected' : ''}${t.unreadCount > 0 ? ' is-unread' : ''}`}
                onClick={() => openThread(t.threadId)}
              >
                <div className="adm-mail-row-top">
                  <span className="adm-mail-sender">
                    {t.unreadCount > 0 && <span className="adm-mail-dot" aria-label="Unread" />}
                    {t.counterpartyName || t.counterpartyAddress}
                    {t.messageCount > 1 && (
                      <span className="adm-mail-count mono"> ({t.messageCount})</span>
                    )}
                  </span>
                  <span className="adm-mail-time mono">{fmtTime(t.lastMessageAt)}</span>
                </div>
                <div className="adm-mail-row-subj">{t.subject}</div>
                <div className="adm-mail-row-meta">
                  <span className="adm-mail-chip mono">{t.mailbox.split('@')[0]}@</span>
                  {t.attachmentCount > 0 && (
                    <span className="adm-mail-chip mono">📎 {t.attachmentCount}</span>
                  )}
                  <span className="adm-mail-snippet">{t.snippet}</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="adm-mail-pane" data-testid="inbox-detail-pane">
          {composeOpen ? (
            <form className="adm-mail-compose" onSubmit={handleSendCompose} data-testid="inbox-compose-form">
              <div className="adm-mail-pane-head">
                <h3>New Email from @spray.land</h3>
                <button
                  type="button"
                  className="adm-btn sm"
                  onClick={() => setComposeOpen(false)}
                >
                  Cancel
                </button>
              </div>
              <label className="adm-mail-field">
                <span>From</span>
                <select
                  className="adm-input mono"
                  value={composeFrom}
                  onChange={(e) => setComposeFrom(e.target.value)}
                >
                  {mailboxes.map((m) => (
                    <option key={m.address} value={m.address}>
                      {m.displayName} &lt;{m.address}&gt;
                    </option>
                  ))}
                </select>
              </label>
              <label className="adm-mail-field">
                <span>To</span>
                <input
                  type="email"
                  required
                  className="adm-input mono"
                  placeholder="recipient@example.com"
                  value={composeTo}
                  onChange={(e) => setComposeTo(e.target.value)}
                />
              </label>
              <label className="adm-mail-field">
                <span>Subject</span>
                <input
                  type="text"
                  required
                  className="adm-input"
                  placeholder="Subject line"
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                />
              </label>
              <label className="adm-mail-field">
                <span>Message</span>
                <textarea
                  required
                  rows={9}
                  className="adm-input adm-mail-textarea"
                  placeholder="Write your reply or message…"
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                />
              </label>
              <div className="adm-mail-form-actions">
                <button
                  type="submit"
                  className="adm-btn primary"
                  disabled={sendingCompose || !summary?.sendBindingConfigured}
                >
                  {sendingCompose ? 'Sending…' : `Send from ${composeFrom}`}
                </button>
              </div>
            </form>
          ) : loadingThread ? (
            <div className="adm-mail-empty mono">Loading conversation…</div>
          ) : !threadDetail ? (
            <div className="adm-mail-empty">
              <strong>Select a conversation</strong>
              <p>Choose a thread on the left to read messages or send a threaded reply.</p>
            </div>
          ) : (
            <div className="adm-mail-thread">
              <div className="adm-mail-pane-head">
                <div>
                  <h3 style={{ margin: 0 }}>{threadDetail.subject}</h3>
                  <span className="adm-pill teal mono" style={{ marginTop: 6, display: 'inline-block' }}>
                    {threadDetail.mailbox}
                  </span>
                </div>
                {canSend && (
                  <div className="adm-mail-head-actions">
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() => handleThreadState({ isRead: false }, 'Marked unread.')}
                    >
                      Mark Unread
                    </button>
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() =>
                        handleThreadState(
                          { isArchived: !threadDetail.isArchived },
                          threadDetail.isArchived ? 'Moved back to Inbox.' : 'Archived.'
                        )
                      }
                    >
                      {threadDetail.isArchived ? 'Unarchive' : 'Archive'}
                    </button>
                    {confirmDelete ? (
                      <>
                        <button
                          type="button"
                          className="adm-btn sm danger"
                          onClick={handleDeleteThread}
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="adm-btn sm"
                          onClick={() => setConfirmDelete(false)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="adm-btn sm"
                        onClick={() => setConfirmDelete(true)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="adm-mail-messages">
                {(threadDetail.messages || []).map((m) => {
                  const showHtml = htmlViewIds.has(m.id);
                  return (
                    <article
                      key={m.id}
                      className={`adm-mail-msg is-${m.direction}`}
                    >
                      <div className="adm-mail-msg-head">
                        <div>
                          <strong>
                            {m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress}
                          </strong>
                          <div className="adm-mail-msg-to mono">
                            To: {m.toAddress}
                            {m.cc ? ` · Cc: ${m.cc}` : ''}
                            {m.replyTo && m.replyTo !== m.fromAddress ? ` · Reply-To: ${m.replyTo}` : ''}
                            {m.direction === 'outbound' && m.sentByAdmin
                              ? ` · Sent by ${m.sentByAdmin}`
                              : ''}
                          </div>
                        </div>
                        <div className="adm-mail-msg-right">
                          <span className="adm-mail-time mono">{fmtTime(m.createdAt)}</span>
                          {canSend && m.direction === 'inbound' && (
                            <button
                              type="button"
                              className="adm-btn sm"
                              disabled={promotingBusy}
                              onClick={async () => {
                                setPromotingBusy(true);
                                try {
                                  const prev = await adminApi.previewInboxUxPromotion(m.id);
                                  setPromoteDraft({
                                    messageId: m.id,
                                    opaqueRef: prev.opaqueRef,
                                    title: prev.titleRedacted,
                                    summary: prev.summaryRedacted,
                                    kind: prev.suggestedKind,
                                    severity: prev.suggestedSeverity,
                                    routes: '',
                                    mergeClusterId: '',
                                    injectionFlagDetected: prev.injectionFlagDetected,
                                    matchedSignals: prev.matchedSignals || []
                                  });
                                } catch (err) {
                                  flash?.(err?.message || 'Could not build redacted UX preview.', 'err');
                                } finally {
                                  setPromotingBusy(false);
                                }
                              }}
                            >
                              Promote to UX Cluster
                            </button>
                          )}
                          {m.hasHtml && (
                            <button
                              type="button"
                              className="adm-btn sm"
                              onClick={() => handleToggleHtml(m.id)}
                            >
                              {showHtml ? 'Plain Text' : 'HTML View'}
                            </button>
                          )}
                        </div>
                      </div>

                      {showHtml && m.bodyHtml ? (
                        <iframe
                          title={`Email HTML preview: ${m.subject}`}
                          className="adm-mail-iframe"
                          sandbox=""
                          referrerPolicy="no-referrer"
                          srcDoc={m.bodyHtml}
                        />
                      ) : (
                        <pre className="adm-mail-body">{m.bodyText || m.snippet || '(empty body)'}</pre>
                      )}

                      {promoteDraft && promoteDraft.messageId === m.id && (
                        <form
                          className="adm-card"
                          style={{ marginTop: 10, borderColor: 'var(--border-strong)', display: 'grid', gap: 8 }}
                          onSubmit={async (e) => {
                            e.preventDefault();
                            setPromotingBusy(true);
                            try {
                              const out = await adminApi.promoteInboxToUxCluster(promoteDraft.messageId, {
                                title: promoteDraft.title,
                                summary: promoteDraft.summary,
                                kind: promoteDraft.kind,
                                severity: promoteDraft.severity,
                                routes: promoteDraft.routes
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                                mergeClusterId: promoteDraft.mergeClusterId.trim()
                              });
                              flash?.(
                                out.merged
                                  ? `Merged redacted email summary into cluster ${out.clusterId}.`
                                  : `Promoted redacted summary as ${out.clusterId} (sender PII stripped).`,
                                'ok'
                              );
                              setPromoteDraft(null);
                            } catch (err) {
                              flash?.(err?.message || 'Promotion failed.', 'err');
                            } finally {
                              setPromotingBusy(false);
                            }
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 12 }}>
                              Promote Redacted Summary → UX Feedback Cluster (<span className="mono">{promoteDraft.opaqueRef}</span>)
                            </strong>
                            <button type="button" className="adm-btn sm" onClick={() => setPromoteDraft(null)}>
                              Cancel
                            </button>
                          </div>
                          {promoteDraft.injectionFlagDetected && (
                            <div className="adm-pill gold" style={{ fontSize: 11 }}>
                              Warning: possible prompt-injection patterns detected ({promoteDraft.matchedSignals.join(', ')}) — tagged untrusted.
                            </div>
                          )}
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                            Sender name, email address, wallet strings, links, GPS coordinates, and headers are stripped automatically. Verify no personal info remains before saving.
                          </div>
                          <input
                            className="adm-input"
                            required
                            value={promoteDraft.title}
                            onChange={(e) => setPromoteDraft((d) => ({ ...d, title: e.target.value }))}
                            placeholder="Redacted issue/feature title"
                          />
                          <textarea
                            className="adm-input"
                            rows={3}
                            required
                            value={promoteDraft.summary}
                            onChange={(e) => setPromoteDraft((d) => ({ ...d, summary: e.target.value }))}
                            placeholder="Redacted symptom or feature desire"
                          />
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 6 }}>
                            <select
                              className="adm-input"
                              value={promoteDraft.kind}
                              onChange={(e) => setPromoteDraft((d) => ({ ...d, kind: e.target.value }))}
                            >
                              <option value="bug">bug</option>
                              <option value="feature_request">feature_request</option>
                            </select>
                            <select
                              className="adm-input"
                              value={promoteDraft.severity}
                              onChange={(e) => setPromoteDraft((d) => ({ ...d, severity: e.target.value }))}
                            >
                              <option value="blocker">blocker</option>
                              <option value="major">major</option>
                              <option value="minor">minor</option>
                              <option value="enhancement">enhancement</option>
                            </select>
                            <input
                              className="adm-input mono"
                              value={promoteDraft.routes}
                              onChange={(e) => setPromoteDraft((d) => ({ ...d, routes: e.target.value }))}
                              placeholder="tags: ar, mobile"
                            />
                            <input
                              className="adm-input mono"
                              value={promoteDraft.mergeClusterId}
                              onChange={(e) => setPromoteDraft((d) => ({ ...d, mergeClusterId: e.target.value }))}
                              placeholder="merge into clst_… (opt)"
                            />
                          </div>
                          <div>
                            <button type="submit" className="adm-btn sm primary" disabled={promotingBusy}>
                              {promotingBusy ? 'Saving…' : 'Save Redacted Cluster'}
                            </button>
                          </div>
                        </form>
                      )}

                      {Array.isArray(m.attachments) && m.attachments.length > 0 && (
                        <div className="adm-mail-atts">
                          {m.attachments.map((att) => (
                            <button
                              key={`${m.id}-att-${att.index}`}
                              type="button"
                              className="adm-btn sm mono"
                              disabled={!att.stored}
                              onClick={() => handleDownloadAttachment(m.id, att)}
                              title={att.stored ? 'Download attachment' : 'Exceeds storage limit'}
                            >
                              📎 {att.filename} ({fmtBytes(att.sizeBytes)})
                            </button>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {canSend && (
                <form className="adm-mail-reply" onSubmit={handleSendReply} data-testid="inbox-reply-form">
                  <div className="adm-mail-reply-row">
                    <label className="adm-mail-field">
                      <span>Reply As</span>
                      <select
                        className="adm-input mono"
                        value={replyFrom}
                        onChange={(e) => setReplyFrom(e.target.value)}
                      >
                        {mailboxes.map((m) => (
                          <option key={m.address} value={m.address}>
                            {m.address}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="adm-mail-field">
                      <span>To</span>
                      <input
                        type="email"
                        required
                        className="adm-input mono"
                        value={replyTo}
                        onChange={(e) => setReplyTo(e.target.value)}
                      />
                    </label>
                  </div>
                  <textarea
                    required
                    rows={4}
                    className="adm-input adm-mail-textarea"
                    placeholder={`Reply as ${replyFrom}…`}
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                  />
                  <div className="adm-mail-form-actions">
                    <button
                      type="submit"
                      className="adm-btn primary"
                      disabled={sendingReply || !replyBody.trim() || !summary?.sendBindingConfigured}
                    >
                      {sendingReply ? 'Sending Reply…' : `↩ Send Reply as ${replyFrom}`}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
