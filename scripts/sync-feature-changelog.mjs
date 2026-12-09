#!/usr/bin/env node
/**
 * Automatically scans merged commits on the current branch (above BASELINE_PR)
 * and updates `shared/generatedChangelog.mjs` with clean, plain-English, zero-jargon
 * changelog entries and auto-discovered Feature Rating milestones.
 *
 * Runs automatically during `npm run build:pages` and on every push/merge to `main`
 * via CI/CD so new features ALWAYS appear on https://new.spray.land and automatically
 * adjust user Feature Rating scores out of 100 until users try the new features.
 *
 * Usage:
 *   node scripts/sync-feature-changelog.mjs --write
 *   node scripts/sync-feature-changelog.mjs --check
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'shared', 'generatedChangelog.mjs');

// Curated stories in shared/featureCatalog.mjs already cover PRs up through #308.
// Every user-facing PR merged after #308 is automatically translated & added here!
export const BASELINE_PR = 308;

const SKIP_TYPE_RE = /^(chore|ci|docs|test|tests|refactor|build|style|perf|revert)(\([^)]*\))?:/i;
const INTERNAL_NOISE_RE =
  /\b(d1 migration|backfill script|eslint|prettier|dependabot|lockfile|bump |gh action|workflow|flake|flaky|test wait|unit test|jsdom|playwright|wrangler|ci\/cd|typecheck)\b/i;

const TECHNICAL_REPLACEMENTS = [
  [/\bPR\s*#?\d+\b/gi, ''],
  [/\(#\d+\)/g, ''],
  [/\bD1\b/g, 'cloud'],
  [/\bSQLite\b/gi, 'saved'],
  [/\bMCP\b/g, 'AI'],
  [/\bWeb Push\b/gi, 'phone & browser'],
  [/\bW3C\b/gi, ''],
  [/\bOG\b/g, 'social preview'],
  [/\bHUD\b/g, 'screen'],
  [/\bUI\/UX\b/gi, 'experience'],
  [/\bUI\b/g, 'view'],
  [/\bAR\b/g, 'AR'],
  [/\bGLB\/OBJ\b/gi, '3D model'],
  [/\bInfoTip\b/gi, 'info tip'],
  [/\bmodal\b/gi, 'window'],
  [/\bpopover\b/gi, 'popup'],
  [/\btooltip\b/gi, 'tip'],
  [/\bendpoint\b/gi, 'feature'],
  [/\bslug\b/gi, 'link'],
  [/\bparcel\b/gi, 'Land'],
  [/\bsteward\b/gi, 'owner'],
  [/\bcopy-link\b/gi, 'share-link'],
  [/\s{2,}/g, ' ']
];

const TOPIC_RULES = [
  {
    re: /\b(gov|governance|dao|ballot|vote|proposal|quorum|co-curator|treasury)\b/i,
    emoji: '🏛️',
    badge: 'Governance',
    category: 'governance',
    visual: 'dao',
    ctaLabel: 'Governance',
    ctaPath: '/?open=governance'
  },
  {
    re: /\b(activity|activities|game|hunt|quest|trigger|interactive|play)\b/i,
    emoji: '🎮',
    badge: 'Interactive',
    category: 'interactive',
    visual: 'activities',
    ctaLabel: 'Activities',
    ctaPath: '/?open=activities'
  },
  {
    re: /\b(key|consensus|attest|scan.*together|unlock)\b/i,
    emoji: '🔑',
    badge: 'Governance',
    category: 'governance',
    visual: 'keys',
    ctaLabel: 'Governance',
    ctaPath: '/?open=governance'
  },
  {
    re: /\b(transport|portal|move.*between|transfer)\b/i,
    emoji: '🚀',
    badge: 'Interactive',
    category: 'interactive',
    visual: 'transport',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map'
  },
  {
    re: /\b(snapshot|photo|screenshot|camera)\b/i,
    emoji: '📸',
    badge: 'Creating',
    category: 'creating',
    visual: 'snapshot',
    ctaLabel: 'Snapshot',
    ctaPath: '/?open=snapshot'
  },
  {
    re: /\b(chat|message|lounge|dm)\b/i,
    emoji: '💬',
    badge: 'Social',
    category: 'social',
    visual: 'chat',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map'
  },
  {
    re: /\b(agent|ai|pair|pairing|collaborator|bot)\b/i,
    emoji: '🤖',
    badge: 'AI',
    category: 'ai',
    visual: 'ai_badge',
    ctaLabel: 'Pair',
    ctaPath: '/?open=pair'
  },
  {
    re: /\b(notif|bell|alert|push|approval|approve)\b/i,
    emoji: '🔔',
    badge: 'Social',
    category: 'social',
    visual: 'alerts',
    ctaLabel: 'Alerts',
    ctaPath: '/?open=notifications'
  },
  {
    re: /\b(sculpt|brush|paint|model|catalog|gizmo|voxel|3d|delete|mint|draw)\b/i,
    emoji: '🎨',
    badge: 'Creating',
    category: 'creating',
    visual: 'gizmo',
    ctaLabel: 'Create',
    ctaPath: '/?open=mint'
  },
  {
    re: /\b(profile|bio|avatar|banner|rating|changelog|whats.?new|feature score)\b/i,
    emoji: '⭐',
    badge: 'New',
    category: 'social',
    visual: 'profile',
    ctaLabel: 'Profile',
    ctaPath: '/?open=profile'
  },
  {
    re: /\b(map|recent|nearest|land|zoom|label|direction|unit|compass|fit)\b/i,
    emoji: '🗺️',
    badge: 'Exploring',
    category: 'exploring',
    visual: 'recent',
    ctaLabel: 'Explore',
    ctaPath: '/?open=recent'
  }
];

function sentenceCase(str) {
  const s = String(str || '').trim().replace(/^[,\-–—:;\s]+|[,\-–—:;\s.]+$/g, '');
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function titleCaseClean(str) {
  const small = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'via', 'with']);
  const words = sentenceCase(str).split(/\s+/).filter(Boolean);
  return words
    .map((w, i) => {
      if (/[A-Z]{2,}/.test(w) || w.startsWith('@')) return w;
      const lower = w.toLowerCase();
      if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+[.,;:!?]*$/.test(lower)) return lower;
      if (i > 0 && small.has(lower)) return lower;
      if (lower.includes('-')) {
        return lower
          .split('-')
          .map((part, pi) => {
            if (!part) return '';
            if (pi > 0 && small.has(part)) return part;
            return part.charAt(0).toUpperCase() + part.slice(1);
          })
          .join('-');
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function stripTechnicalJargon(raw) {
  let out = String(raw || '')
    .replace(/^(feat|feature|fix|improve|update|add)(\([^)]*\))?!?:\s*/i, '')
    .replace(/\[skip ci\]/gi, '')
    .trim();
  for (const [re, rep] of TECHNICAL_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
  return out.replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

function detectTopic(raw) {
  for (const rule of TOPIC_RULES) {
    if (rule.re.test(raw)) return rule;
  }
  return {
    emoji: '✨',
    badge: 'New',
    category: 'interactive',
    visual: 'recent',
    ctaLabel: 'Try',
    ctaPath: '/?open=map'
  };
}

function extractShortMilestoneLabel(friendlyTitle) {
  const lead = String(friendlyTitle || '').split(/[,;—–:]/)[0] || String(friendlyTitle || '');
  const words = lead
    .replace(/[^\p{L}\p{N}\s'.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length <= 4) return words.join(' ') || 'New Feature';
  return words.slice(0, 4).join(' ');
}

/**
 * Converts a single git commit record into a user-friendly changelog entry
 * (and, for `feat:` commits introducing new capabilities, an auto-added Feature Rating milestone).
 *
 * @param {{ sha: string, date: string, subject: string }} commit
 * @param {number} [baselinePr=BASELINE_PR]
 */
export function humanizeCommitRecord(commit, baselinePr = BASELINE_PR) {
  const subject = String(commit?.subject || '').trim();
  const date = String(commit?.date || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
  const sha = String(commit?.sha || '').slice(0, 8).toLowerCase();
  if (!subject) return null;
  if (/^merge (pull request|branch|remote)/i.test(subject)) return null;
  if (SKIP_TYPE_RE.test(subject)) return null;
  if (subject.includes('[skip-changelog]')) return null;

  const prMatch = subject.match(/\(#(\d+)\)\s*$/);
  const prNum = prMatch ? Number(prMatch[1]) : 0;
  if (prNum > 0 && prNum <= baselinePr) return null;

  const isFeat = /^(feat|feature)(\([^)]*\))?!?:/i.test(subject);
  const isFix = /^fix(\([^)]*\))?!?:/i.test(subject);
  if (!isFeat && !isFix) return null;
  if (INTERNAL_NOISE_RE.test(subject) && !isFeat) return null;

  const cleaned = stripTechnicalJargon(subject);
  if (!cleaned || cleaned.length < 6) return null;

  const topic = detectTopic(subject);
  const idSlug = prNum > 0 ? `drop_pr_${prNum}` : `drop_${sha || 'latest'}`;
  const milestoneId = prNum > 0 ? `feat_pr_${prNum}` : `feat_${sha || 'latest'}`;

  // Convert verbose imperative commit strings into warm, human copy
  const concisePhrase = cleaned.split(/\s+&\s+|\s+and\s+/i)[0]?.trim() || cleaned;
  const title = titleCaseClean(
    concisePhrase.length > 64 ? `${concisePhrase.slice(0, 61).trim()}…` : concisePhrase
  );
  const friendlySentence = sentenceCase(cleaned);
  const summary = isFeat
    ? `Now live: ${friendlySentence}. Open SPRAY.LAND to try it out and earn points toward your Feature Rating!`
    : `We polished your experience: ${friendlySentence}.`;

  const entry = {
    id: idSlug,
    date,
    emoji: topic.emoji,
    badge: isFeat ? 'New' : 'Improved',
    category: topic.category,
    isNew: true,
    ...(isFeat ? { milestoneId } : {}),
    title,
    summary,
    highlights: isFeat
      ? ['Fresh release', 'Ready to try now', 'Counts toward Feature Score']
      : ['Smoother experience', 'Live now'],
    visual: topic.visual,
    ctaLabel: topic.ctaLabel,
    ctaPath: isFeat
      ? `${topic.ctaPath}${topic.ctaPath.includes('?') ? '&' : '?'}tried=${encodeURIComponent(milestoneId)}`
      : topic.ctaPath
  };

  const milestone = isFeat
    ? {
        id: milestoneId,
        emoji: topic.emoji,
        label: extractShortMilestoneLabel(title),
        category: topic.category,
        weight: 1,
        isNew: true,
        isAutoRelease: true,
        addedDate: date,
        tip: `New feature: ${friendlySentence}. Click through from What's New to try it!`,
        ctaLabel: topic.ctaLabel,
        ctaPath: entry.ctaPath,
        visual: topic.visual
      }
    : null;

  return { entry, milestone };
}

export function buildGeneratedChangelogFromCommits(
  commits,
  { baselinePr = BASELINE_PR, generatedAt = '', maxAutoMilestones = 250, maxAutoEntries = 60 } = {}
) {
  const autoEntries = [];
  const autoMilestones = [];
  const seenEntries = new Set();
  const seenMilestones = new Set();

  let latestCommitDate = '2026-12-06';
  for (const c of Array.isArray(commits) ? commits : []) {
    const d = String(c?.date || '').slice(0, 10);
    if (d && d > latestCommitDate) latestCommitDate = d;
    const parsed = humanizeCommitRecord(c, baselinePr);
    if (!parsed) continue;
    if (parsed.entry && !seenEntries.has(parsed.entry.id) && autoEntries.length < maxAutoEntries) {
      seenEntries.add(parsed.entry.id);
      autoEntries.push(parsed.entry);
    }
    if (
      parsed.milestone &&
      !seenMilestones.has(parsed.milestone.id) &&
      autoMilestones.length < maxAutoMilestones
    ) {
      seenMilestones.add(parsed.milestone.id);
      autoMilestones.push(parsed.milestone);
    }
  }

  return {
    generatedAt: generatedAt || `${latestCommitDate}T23:55:00.000Z`,
    baselinePr,
    latestCommitDate,
    autoMilestones,
    autoEntries
  };
}

function readGitCommits(cwd = ROOT, limit = 400) {
  try {
    const raw = execSync(
      `git log --first-parent -n ${limit} --format=%H%x1f%cs%x1f%s`,
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [sha = '', date = '', subject = ''] = line.split('\x1f');
        return { sha: sha.trim(), date: date.trim(), subject: subject.trim() };
      })
      .filter((c) => {
        // Stop once we pass the baseline PR commit on main
        const m = c.subject.match(/\(#(\d+)\)\s*$/);
        if (m && Number(m[1]) <= BASELINE_PR) return false;
        return Boolean(c.subject);
      });
  } catch {
    return [];
  }
}

export function renderGeneratedChangelogModule(payload) {
  const jsonMilestones = JSON.stringify(payload.autoMilestones || [], null, 2);
  const jsonEntries = JSON.stringify(payload.autoEntries || [], null, 2);
  return [
    '// Auto-generated by scripts/sync-feature-changelog.mjs on every build/merge to main.',
    '// Do not edit manually; re-run `npm run changelog:sync` to refresh from git history.',
    'export const GENERATED_CHANGELOG = Object.freeze({',
    `  generatedAt: ${JSON.stringify(payload.generatedAt || '')},`,
    `  baselinePr: ${Number(payload.baselinePr || BASELINE_PR)},`,
    `  latestCommitDate: ${JSON.stringify(payload.latestCommitDate || '2026-12-06')},`,
    `  autoMilestones: Object.freeze(${jsonMilestones.replace(/\n/g, '\n  ')}),`,
    `  autoEntries: Object.freeze(${jsonEntries.replace(/\n/g, '\n  ')})`,
    '});',
    ''
  ].join('\n');
}

function runCli() {
  const args = new Set(process.argv.slice(2));
  const shouldWrite = args.has('--write') || !args.has('--check');
  const commits = readGitCommits(ROOT, 400);
  // Stop strictly at the first commit belonging to BASELINE_PR or older
  const recentCommits = [];
  for (const c of commits) {
    const m = c.subject.match(/\(#(\d+)\)\s*$/);
    if (m && Number(m[1]) <= BASELINE_PR) break;
    // Only consider PR-merged commits on main (with `(#NNN)`) so unmerged local branch WIP
    // commits don't churn shared/generatedChangelog.mjs unexpectedly unless --include-local is passed.
    if (!m && !args.has('--include-local')) continue;
    recentCommits.push(c);
  }
  const payload = buildGeneratedChangelogFromCommits(recentCommits, { baselinePr: BASELINE_PR });
  const nextSrc = renderGeneratedChangelogModule(payload);
  const prevSrc = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8') : '';

  if (args.has('--check')) {
    if (prevSrc.replace(/\r\n/g, '\n') !== nextSrc.replace(/\r\n/g, '\n')) {
      console.error('shared/generatedChangelog.mjs is out of date. Run `npm run changelog:sync`.');
      process.exit(1);
    }
    console.log(
      `[changelog:sync] Up to date (${payload.autoEntries.length} auto entries, ${payload.autoMilestones.length} auto milestones).`
    );
    return;
  }

  if (shouldWrite) {
    if (prevSrc.replace(/\r\n/g, '\n') !== nextSrc.replace(/\r\n/g, '\n')) {
      fs.writeFileSync(OUT_FILE, nextSrc, 'utf8');
      console.log(
        `[changelog:sync] Updated shared/generatedChangelog.mjs (${payload.autoEntries.length} auto entries, ${payload.autoMilestones.length} auto milestones).`
      );
    } else {
      console.log(
        `[changelog:sync] No changes (${payload.autoEntries.length} auto entries, ${payload.autoMilestones.length} auto milestones).`
      );
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli();
}
