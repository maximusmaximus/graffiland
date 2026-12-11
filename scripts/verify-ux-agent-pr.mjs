#!/usr/bin/env node
/**
 * CI policy gate for autonomous UX evolution draft PRs (`agent/<slug>/ux-<suffix>`).
 * Validates branch naming, file & line caps, SPRAY.LAND path allowlist/denylist,
 * evidence receipts (`rcpt_*`) or feedback cluster refs (`clst_*`), attribution trailer,
 * and outbound PII/secret scanning over the PR title, body, commits, and full git diff.
 *
 * Usage:
 *   node scripts/verify-ux-agent-pr.mjs --base origin/main --head-ref agent/ux-weekly-bot/ux-fix-cta
 * Environment (optional, injected by .github/workflows/ux-agent-pr-gate.yml):
 *   PR_TITLE, PR_BODY, PR_LABELS (comma-separated), REPO_VISIBILITY (private|public)
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_REPO_VISIBILITY,
  SPRAYLAND_DEFAULT_PATH_ALLOWLIST,
  SPRAYLAND_GLOBAL_PATH_DENYLIST,
  evaluateFilePath,
  scanOutboundContent
} from '../shared/uxAgentPolicy.mjs';

const AGENT_BRANCH_RE = /^agent\/[a-z0-9][a-z0-9-]{2,47}\/ux-[a-z0-9][a-z0-9-]{2,48}$/;
const RECEIPT_RE = /\brcpt_[A-Za-z0-9_-]{12,}\b/g;
const CLUSTER_RE = /\bclst_[A-Za-z0-9_-]{3,}\b/g;
const ATTRIBUTION_RE = /Generated-By:\s*agent\/([a-z0-9][a-z0-9-]{2,47})\b/i;

export const DEFAULT_MAX_FILES = 6;
export const DEFAULT_MAX_LINES = 300;

/**
 * Pure validation helper (exported for unit tests).
 */
export function evaluateAgentPrSubmission({
  headRef = '',
  files = [], // Array<{ path: string, added: number, removed: number }>
  title = '',
  body = '',
  commitMessages = '',
  diffText = '',
  labels = [],
  visibility = DEFAULT_REPO_VISIBILITY,
  maxFiles = DEFAULT_MAX_FILES,
  maxLines = DEFAULT_MAX_LINES
}) {
  const errors = [];
  const warnings = [];

  if (!headRef.startsWith('agent/')) {
    return { skipped: true, ok: true, errors, warnings: ['Non-agent branch; gate skipped.'] };
  }
  if (!AGENT_BRANCH_RE.test(headRef)) {
    errors.push(`Branch "${headRef}" must match agent/<slug>/ux-<suffix> (lowercase alphanumeric + hyphens).`);
  }
  const branchSlug = headRef.split('/')[1] || '';

  const labelSet = new Set(labels.map((l) => String(l || '').trim().toLowerCase()));
  const isTier2Prototype = labelSet.has('ux-tier2-prototype');

  if (files.length === 0) {
    errors.push('PR contains zero changed files.');
  }
  if (!isTier2Prototype && files.length > maxFiles) {
    errors.push(`Changed file count (${files.length}) exceeds Tier-1 cap of ${maxFiles}.`);
  }

  let totalLines = 0;
  const grantPolicy = { pathAllowlist: [...SPRAYLAND_DEFAULT_PATH_ALLOWLIST], pathDenylist: [] };
  for (const f of files) {
    totalLines += Number(f.added || 0) + Number(f.removed || 0);
    const res = evaluateFilePath(f.path, grantPolicy, SPRAYLAND_GLOBAL_PATH_DENYLIST, 'write');
    if (!res.allowed) {
      errors.push(`Disallowed file "${f.path}": ${res.reason}`);
    }
  }
  if (!isTier2Prototype && totalLines > maxLines) {
    errors.push(`Total changed lines (${totalLines}) exceeds Tier-1 cap of ${maxLines}.`);
  }

  const receipts = [...new Set(String(body).match(RECEIPT_RE) || [])];
  const clusters = [...new Set(String(body).match(CLUSTER_RE) || [])];
  if (receipts.length === 0 && clusters.length === 0) {
    errors.push('PR body must cite at least one signed telemetry query receipt (rcpt_*) or feedback cluster ID (clst_*).');
  }

  const attrMatch = ATTRIBUTION_RE.exec(`${body}\n${commitMessages}`);
  if (!attrMatch) {
    errors.push(`Missing required attribution line "Generated-By: agent/${branchSlug || '<slug>'}".`);
  } else if (branchSlug && attrMatch[1].toLowerCase() !== branchSlug.toLowerCase()) {
    errors.push(`Attribution slug "${attrMatch[1]}" does not match branch slug "${branchSlug}".`);
  }

  const effVis = visibility === 'public' ? 'public' : 'private';
  const scan = scanOutboundContent([title, body, commitMessages, diffText].join('\n'), effVis);
  if (!scan.clean) {
    const summary = scan.findings.map((f) => `${f.category}(${f.count})`).join(', ');
    errors.push(`Outbound PII/secret scanner flagged (${effVis} mode): ${summary}`);
  }

  return {
    skipped: false,
    ok: errors.length === 0,
    stats: {
      branchSlug,
      fileCount: files.length,
      totalLines,
      receiptCount: receipts.length,
      clusterCount: clusters.length,
      visibility: effVis,
      isTier2Prototype
    },
    errors,
    warnings
  };
}

function parseNumstat(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('\t');
      const added = parts[0] === '-' ? 301 : Number(parts[0] || 0); // Fail closed on uncounted binary diffs
      const removed = parts[1] === '-' ? 0 : Number(parts[1] || 0);
      const filePath = parts.slice(2).join('\t');
      return { path: filePath, added, removed };
    });
}

function parseCliArgs(argv) {
  const opts = {
    base: 'origin/main',
    headRef: process.env.GITHUB_HEAD_REF || '',
    visibility: process.env.REPO_VISIBILITY || DEFAULT_REPO_VISIBILITY
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base' && argv[i + 1]) opts.base = argv[++i];
    else if (argv[i] === '--head-ref' && argv[i + 1]) opts.headRef = argv[++i];
    else if (argv[i] === '--visibility' && argv[i + 1]) opts.visibility = argv[++i];
  }
  return opts;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const opts = parseCliArgs(process.argv.slice(2));
  const headRef =
    opts.headRef ||
    execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!headRef.startsWith('agent/')) {
    console.log(`[ux-pr-gate] Skipped non-agent branch "${headRef}".`);
    process.exit(0);
  }
  const numstat = execFileSync('git', ['diff', '--numstat', `${opts.base}...HEAD`], { encoding: 'utf8' });
  const commits = execFileSync('git', ['log', '--format=%B', `${opts.base}..HEAD`], { encoding: 'utf8' });
  const diffText = execFileSync('git', ['diff', `${opts.base}...HEAD`], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  });
  const result = evaluateAgentPrSubmission({
    headRef,
    files: parseNumstat(numstat),
    title: process.env.PR_TITLE || '',
    body: process.env.PR_BODY || '',
    commitMessages: commits,
    diffText,
    labels: String(process.env.PR_LABELS || '').split(',').filter(Boolean),
    visibility: opts.visibility
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}
