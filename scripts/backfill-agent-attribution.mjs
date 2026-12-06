#!/usr/bin/env node
/**
 * Idempotent CLI to backfill paired AI agent metadata and scrub legacy email-prefix /
 * raw human Google display names from historical SQLite rows.
 *
 * Defaults to DRY-RUN (zero writes). Pass `--apply` to persist changes.
 *
 * Examples:
 *   node scripts/backfill-agent-attribution.mjs --sqlite server/data/graffiland.db
 *   node scripts/backfill-agent-attribution.mjs --sqlite server/data/graffiland.db --apply
 *   node scripts/backfill-agent-attribution.mjs --sqlite server/data/graffiland.db --json
 *
 * For remote Cloudflare D1, execute the additive migration first:
 *   npx wrangler d1 execute graffiland-db --remote --config worker/wrangler.toml --file=worker/migrations/0022_show_agent_names.sql --yes
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runAttributionBackfill } from '../shared/attributionBackfill.mjs';

function parseArgs(argv) {
  const args = {
    sqlitePath: path.resolve(process.cwd(), 'server/data/graffiland.db'),
    apply: false,
    json: false,
    help: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--apply') {
      args.apply = true;
    } else if (tok === '--dry-run') {
      args.apply = false;
    } else if (tok === '--json') {
      args.json = true;
    } else if (tok === '--help' || tok === '-h') {
      args.help = true;
    } else if (tok === '--sqlite' && argv[i + 1]) {
      args.sqlitePath = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    }
  }
  return args;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'Usage: node scripts/backfill-agent-attribution.mjs [--sqlite <path>] [--dry-run | --apply] [--json]',
        '',
        'Default mode is --dry-run (read-only preview). Pass --apply to modify the database.',
        'Re-running after --apply is idempotent and reports totalChanges = 0.'
      ].join('\n')
    );
    return;
  }

  if (!fs.existsSync(opts.sqlitePath)) {
    console.error(`SQLite database not found: ${opts.sqlitePath}`);
    process.exitCode = 1;
    return;
  }

  const sqlite = new DatabaseSync(opts.sqlitePath);
  const adapter = {
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const res = sqlite.prepare(sql).run(...params);
      return { changes: res.changes, meta: { changes: res.changes } };
    }
  };

  try {
    // Ensure additive columns exist when running against an older local SQLite DB in --apply mode
    const layerCols = sqlite
      .prepare('PRAGMA table_info(sculpture_layers)')
      .all()
      .map((c) => c.name);
    if (!layerCols.includes('agent_name') && opts.apply) {
      sqlite.exec("ALTER TABLE sculpture_layers ADD COLUMN agent_name TEXT NOT NULL DEFAULT '';");
    }

    const summary = await runAttributionBackfill(adapter, { dryRun: !opts.apply });
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      const mode = summary.dryRun ? 'DRY-RUN (no writes)' : 'APPLIED';
      console.log(`[backfill-agent-attribution] ${mode}`);
      console.log(`  signature requests linked (sculpture_id): ${summary.sigReqSculptureIdsLinked}`);
      console.log(`  sculpture_layers backfilled (agent:*):    ${summary.layersBackfilledFromAgents}`);
      console.log(`  sculpture_layers backfilled (MCP reqs):   ${summary.layersBackfilledFromSigReqs}`);
      console.log(`  land_steward_state.steward_name scrubbed: ${summary.stewardNamesScrubbed}`);
      console.log(`  sculptures.creator_name scrubbed:         ${summary.sculptureCreatorNamesScrubbed}`);
      console.log(`  users.name email-prefix scrubbed:         ${summary.userEmailPrefixNamesScrubbed}`);
      console.log(`  total changes:                            ${summary.totalChanges}`);
      if (summary.dryRun && summary.totalChanges > 0) {
        console.log('Re-run with --apply to write these changes.');
      }
    }
  } finally {
    sqlite.close();
  }
}

main().catch((err) => {
  console.error(`[backfill-agent-attribution] Failed: ${err?.message || err}`);
  process.exitCode = 1;
});
