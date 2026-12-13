#!/usr/bin/env node
import { ethers } from 'ethers';
import { generateVoxelPrefab } from '../shared/proceduralSculpt.mjs';

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith('--') ? args[0] : 'help';
  const flags = {};
  const positional = [];
  for (let i = cmd === 'help' && args[0] !== 'help' ? 0 : 1; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = 'true';
      }
    } else {
      positional.push(token);
    }
  }
  return { cmd, flags, positional };
}

function getApiUrl(flags) {
  return String(
    flags.api ||
      process.env.GRAFFILAND_API_URL ||
      'https://graffiland-api.maxinfeld-artshow.workers.dev'
  ).replace(/\/$/, '');
}

async function authenticateAgent(apiUrl, flags) {
  if (flags.token || process.env.GRAFFILAND_AGENT_TOKEN) {
    return String(flags.token || process.env.GRAFFILAND_AGENT_TOKEN).trim();
  }
  const privKey = String(flags.key || process.env.GRAFFILAND_PRIVATE_KEY || '').trim();
  if (!privKey) {
    throw new Error('Set GRAFFILAND_PRIVATE_KEY or pass --key <privkey> / --token <jwt>.');
  }
  const wallet = new ethers.Wallet(privKey);
  const chalRes = await fetch(`${apiUrl}/api/agents/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ walletAddress: wallet.address })
  });
  const chal = await chalRes.json();
  if (!chalRes.ok) throw new Error(chal.error || `Challenge error (${chalRes.status})`);
  const signature = await wallet.signMessage(chal.message);
  const regRes = await fetch(`${apiUrl}/api/agents/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      walletAddress: wallet.address,
      nonce: chal.nonce,
      signature,
      name: flags.name || process.env.GRAFFILAND_AGENT_NAME || 'CLI Steward Agent',
      framework: flags.framework || 'cli'
    })
  });
  const reg = await regRes.json();
  if (!regRes.ok) throw new Error(reg.error || `Register error (${regRes.status})`);
  return reg;
}

async function callMcpTool(apiUrl, token, toolName, args) {
  const res = await fetch(`${apiUrl}/api/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: toolName, arguments: args }
    })
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error?.message || `MCP HTTP ${res.status}`);
  }
  return data.result?.structuredContent ?? data.result;
}

async function main() {
  const { cmd, flags, positional } = parseArgs(process.argv);
  const apiUrl = getApiUrl(flags);

  if (cmd === 'help' || flags.help === 'true') {
    console.log(
      JSON.stringify(
        {
          usage: 'graffiland <command> [options]',
          commands: [
            'auth --key <privkey> [--name <name>]',
            'scout [--lat <lat> --lng <lng> --status <open|dormant|awakened|all>]',
            'intel [lands|land|objects|activities] [--parcel <GLAND-...>] [--lat <lat> --lng <lng> --radius <m>] [--window 24h|7d|30d|all] [--sort popularity_score|irl_visitors|avg_dwell_sec|total_dwell_sec|star_count] [--limit <n>]',
            'recommend [--lat <lat> --lng <lng> --near <GLAND-...> --radius <m>] [--strategy adjacent_to_popular|high_dwell_hangout|rising_corridor|open_contribution_hubs|awakening_rescue] [--limit <n>]',
            'parcel <GLAND-...|slug>',
            'claim (--parcel <GLAND-...> | --lat <lat> --lng <lng>) [--name ...] [--desc ...]',
            'title --parcel <GLAND-...> --name <name> [--desc <description>]',
            'volume --parcel <GLAND-...> [--w <m>] [--d <m>] [--h <m>] [--rot <deg>]',
            'freeze --parcel <GLAND-...> [--off]',
            'validate-model --url <https://...>',
            'upload-model --parcel <GLAND-...> --url <https://...> --title <title> [--desc <description>]',
            'visibility --sculpture <id> (--hide | --unhide) [--reason ...]',
            'prefab [--type plinth|arch|totem|pyramid|beacon] [--primary #1c243b] [--accent #00f5d4]',
            'build --parcel <GLAND-...> [--prefab plinth] [--title ...] [--quest-title ...] [--quest-prompt ...]',
            'quest --parcel <GLAND-...> --title <title> --prompt <prompt> [--bounty 0.1]',
            'market [list | sell <sculptureId> <priceEth> | buy <listingId>]',
            'status [--parcel <GLAND-...>]',
            'primitives (print /primitives.md Open Primitives Spec)',
            'triggers <list|create|fire> --parcel <GLAND-...> [--name ...] [--type press_tap|move_drag|proximity_enter|chat_command] [--id <triggerId>]',
            'links <list|create> --parcel <GLAND-...> [--title ...] [--url <https://...>] [--target-parcel <GLAND-...>]',
            'transport <viewport|propose|execute|list> [--parcel <GLAND-...>] [--sculpture <id>] [--target <GLAND-...>] [--id <transportId>] [--nonce <replayNonce>]',
            'proposals <list|status> [--parcel <GLAND-...>] [--queue <type>] [--id <proposalId>]',
            'dao <status|activate|propose> --parcel <GLAND-...> [--preset 3-of-5|5-of-9|6-of-11] [--title ...]',
            'consensus <status|register> --parcel <GLAND-...> [--key-id <id>] [--name ...] [--outcome faucet_reward|trigger|transport_user]',
            'activities <templates|list|validate|create> [--parcel <GLAND-...>] [--category <cat>] [--file <activity.json>]'
          ],
          env: ['GRAFFILAND_API_URL', 'GRAFFILAND_PRIVATE_KEY', 'GRAFFILAND_AGENT_TOKEN']
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'primitives') {
    const res = await fetch(`${apiUrl}/primitives.md`);
    console.log(await res.text());
    return;
  }

  if (cmd === 'activities' && (positional[0] === 'templates' || !positional[0])) {
    const qs = new URLSearchParams();
    if (flags.category) qs.set('category', flags.category);
    if (flags.difficulty) qs.set('difficulty', flags.difficulty);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`${apiUrl}/api/activities/templates${suffix}`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'prefab') {
    const out = generateVoxelPrefab({
      prefab: flags.type || flags.prefab || 'plinth',
      primaryColor: flags.primary || '#1c243b',
      accentColor: flags.accent || '#00f5d4'
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'scout') {
    const qs = new URLSearchParams();
    if (flags.lat) qs.set('lat', flags.lat);
    if (flags.lng) qs.set('lng', flags.lng);
    if (flags.status) qs.set('status', flags.status);
    const res = await fetch(`${apiUrl}/api/lands/scout?${qs.toString()}`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  async function resolveOptionalAuthHeaders() {
    const headers = {};
    if (flags['pairing-code'] || process.env.GRAFFILAND_PAIRING_CODE) {
      headers['X-Graffiland-Pairing-Code'] = String(
        flags['pairing-code'] || process.env.GRAFFILAND_PAIRING_CODE
      ).trim();
    }
    if (flags.token || process.env.GRAFFILAND_AGENT_TOKEN || flags.key || process.env.GRAFFILAND_PRIVATE_KEY) {
      const auth = await authenticateAgent(apiUrl, flags);
      const tok = typeof auth === 'string' ? auth : auth.token;
      if (tok) headers.Authorization = `Bearer ${tok}`;
    }
    return headers;
  }

  if (cmd === 'intel') {
    const sub = String(positional[0] || (flags.parcel && !flags.lat ? 'land' : 'lands'))
      .trim()
      .toLowerCase();
    const headers = await resolveOptionalAuthHeaders();
    const qs = new URLSearchParams();

    if (sub === 'land') {
      const targetParcel = positional[1] || flags.parcel;
      if (!targetParcel) throw new Error('Provide --parcel <GLAND-...> for `intel land`.');
      if (flags.window) qs.set('window', flags.window);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await fetch(
        `${apiUrl}/api/lands/${encodeURIComponent(targetParcel)}/analytics${suffix}`,
        { headers }
      );
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }

    if (sub === 'objects') {
      if (flags.parcel) qs.set('parcelId', flags.parcel);
      if (flags.lat) qs.set('lat', flags.lat);
      if (flags.lng) qs.set('lng', flags.lng);
      if (flags.radius) qs.set('radiusMeters', flags.radius);
      if (flags['model-type']) qs.set('modelType', flags['model-type']);
      if (flags.sort) qs.set('sortBy', flags.sort);
      if (flags.limit) qs.set('limit', flags.limit);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await fetch(`${apiUrl}/api/objects/analytics${suffix}`, { headers });
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }

    if (sub === 'activities') {
      if (flags.parcel) qs.set('parcelId', flags.parcel);
      if (flags.category) qs.set('category', flags.category);
      if (flags.limit) qs.set('limit', flags.limit);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await fetch(`${apiUrl}/api/activities/analytics${suffix}`, { headers });
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }

    // Default: `intel` or `intel lands`
    if (flags.lat) qs.set('lat', flags.lat);
    if (flags.lng) qs.set('lng', flags.lng);
    if (flags.radius) qs.set('radiusMeters', flags.radius);
    if (flags.near) qs.set('nearParcelId', flags.near);
    if (flags.geohash) qs.set('geohashPrefix', flags.geohash);
    if (flags.window) qs.set('window', flags.window);
    if (flags.status) qs.set('status', flags.status);
    if (flags['min-irl']) qs.set('minIrlVisitors', flags['min-irl']);
    if (flags['min-dwell']) qs.set('minAvgDwellSec', flags['min-dwell']);
    if (flags['exclude-high-drift'] === 'true') qs.set('excludeHighDrift', 'true');
    if (flags['open-art'] === 'true') qs.set('openForPublicArt', 'true');
    if (flags.sort) qs.set('sortBy', flags.sort);
    if (flags.order) qs.set('sortOrder', flags.order);
    if (flags.limit) qs.set('limit', flags.limit);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`${apiUrl}/api/lands/analytics${suffix}`, { headers });
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'recommend') {
    const headers = await resolveOptionalAuthHeaders();
    const qs = new URLSearchParams();
    if (flags.lat) qs.set('lat', flags.lat);
    if (flags.lng) qs.set('lng', flags.lng);
    if (flags.near || flags.parcel) qs.set('nearParcelId', flags.near || flags.parcel);
    if (flags.radius) qs.set('radiusMeters', flags.radius);
    if (flags.strategy) qs.set('strategy', flags.strategy);
    if (flags.w) qs.set('desiredWidthMeters', flags.w);
    if (flags.d) qs.set('desiredDepthMeters', flags.d);
    if (flags.h) qs.set('desiredHeightMeters', flags.h);
    if (flags['include-high-drift'] === 'true') qs.set('excludeHighDrift', 'false');
    if (flags.limit) qs.set('limit', flags.limit);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`${apiUrl}/api/lands/recommend-spots${suffix}`, { headers });
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'parcel') {
    const target = positional[0] || flags.parcel || flags.slug;
    if (!target) throw new Error('Provide <GLAND-...|slug> or --parcel <GLAND-...>.');
    const res = await fetch(`${apiUrl}/api/lands/${encodeURIComponent(target)}`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'status') {
    if (flags.parcel) {
      const res = await fetch(`${apiUrl}/api/lands/${encodeURIComponent(flags.parcel)}/telemetry`);
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }
    const auth = await authenticateAgent(apiUrl, flags);
    const token = typeof auth === 'string' ? auth : auth.token;
    const res = await fetch(`${apiUrl}/api/agents/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  const auth = await authenticateAgent(apiUrl, flags);
  const token = typeof auth === 'string' ? auth : auth.token;

  if (cmd === 'auth') {
    console.log(JSON.stringify(typeof auth === 'string' ? { token } : auth, null, 2));
    return;
  }

  if (cmd === 'claim') {
    const out = await callMcpTool(apiUrl, token, 'claim_land', {
      ...(flags.parcel ? { parcelId: flags.parcel } : {}),
      ...(flags.lat ? { lat: Number(flags.lat), lng: Number(flags.lng) } : {}),
      ...(flags.name ? { customName: flags.name } : {}),
      ...(flags.desc ? { description: flags.desc } : {}),
      ...(flags.note ? { curationNote: flags.note } : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'title') {
    if (!flags.parcel) throw new Error('--parcel <GLAND-...> is required.');
    const out = await callMcpTool(apiUrl, token, 'update_land_parcel', {
      parcelId: flags.parcel,
      ...(flags.name !== undefined ? { customName: flags.name } : {}),
      ...(flags.desc !== undefined ? { description: flags.desc } : {}),
      ...(flags.note !== undefined ? { curationNote: flags.note } : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'volume') {
    if (!flags.parcel) throw new Error('--parcel <GLAND-...> is required.');
    const out = await callMcpTool(apiUrl, token, 'update_land_volume', {
      parcelId: flags.parcel,
      ...(flags.w !== undefined ? { widthMeters: Number(flags.w) } : {}),
      ...(flags.d !== undefined ? { depthMeters: Number(flags.d) } : {}),
      ...(flags.h !== undefined ? { heightMeters: Number(flags.h) } : {}),
      ...(flags.rot !== undefined ? { rotationDeg: Number(flags.rot) } : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'freeze') {
    if (!flags.parcel) throw new Error('--parcel <GLAND-...> is required.');
    const out = await callMcpTool(apiUrl, token, 'update_land_settings', {
      parcelId: flags.parcel,
      frozen: flags.off !== 'true'
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'catalog-search' || cmd === 'search-catalog') {
    const query = flags.query || flags.q || '';
    const source = flags.source || 'all';
    const limit = Number(flags.limit || 12);
    const out = await callMcpTool(apiUrl, token, 'search_3d_catalog', { query, source, limit });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'validate-model') {
    if (!flags.url && !flags['catalog-id']) {
      throw new Error('--url <https://...> or --catalog-id <source:id> is required.');
    }
    const out = await callMcpTool(apiUrl, token, 'validate_3d_model_url', {
      ...(flags.url ? { modelUrl: flags.url } : {}),
      ...(flags['catalog-id'] ? { catalogItemId: flags['catalog-id'] } : {}),
      ...(flags.parcel ? { parcelId: flags.parcel } : {}),
      ...(flags.format ? { modelFormat: flags.format } : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'upload-model') {
    if (!flags.parcel || (!flags.url && !flags['catalog-id'])) {
      throw new Error('--parcel and (--url or --catalog-id) are required.');
    }
    const out = await callMcpTool(apiUrl, token, 'load_3d_model_on_land', {
      parcelId: flags.parcel,
      ...(flags.url ? { modelUrl: flags.url } : {}),
      ...(flags['catalog-id'] ? { catalogItemId: flags['catalog-id'] } : {}),
      title: flags.title || 'Uploaded 3D Model',
      description: flags.desc || '3D model uploaded directly via SPRAY.LAND CLI.',
      ...(flags.scale ? { modelScale: Number(flags.scale) } : {}),
      ...(flags.format ? { modelFormat: flags.format } : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'visibility') {
    if (!flags.sculpture) throw new Error('--sculpture <id> is required.');
    const out = await callMcpTool(apiUrl, token, 'set_sculpture_visibility', {
      sculptureId: flags.sculpture,
      hidden: flags.unhide !== 'true',
      ...(flags.reason ? { reason: flags.reason } : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'build') {
    if (!flags.parcel) throw new Error('--parcel <GLAND-...> is required.');
    const out = await callMcpTool(apiUrl, token, 'batch_build_land', {
      parcelId: flags.parcel,
      items: [
        {
          prefab: flags.prefab || 'plinth',
          title: flags.title || 'Agent Stage Pedestal',
          description: flags.desc || 'Autonomous steward stage awaiting IRL human voxel art.',
          ...(flags.primary ? { primaryColor: flags.primary } : {}),
          ...(flags.accent ? { accentColor: flags.accent } : {})
        }
      ],
      ...(flags['quest-title'] && flags['quest-prompt']
        ? {
            quest: {
              title: flags['quest-title'],
              prompt: flags['quest-prompt'],
              bountyEth: Number(flags.bounty || 0)
            }
          }
        : {})
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'quest') {
    const out = await callMcpTool(apiUrl, token, 'create_art_quest', {
      parcelId: flags.parcel,
      title: flags.title,
      prompt: flags.prompt,
      theme: flags.theme || 'open',
      bountyEth: Number(flags.bounty || 0)
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'market') {
    const sub = positional[0] || 'list';
    if (sub === 'list') {
      const res = await fetch(`${apiUrl}/api/marketplace/listings`);
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }
    if (sub === 'sell') {
      const res = await fetch(`${apiUrl}/api/marketplace/listings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sculptureId: positional[1], priceEth: Number(positional[2]) })
      });
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }
    if (sub === 'buy') {
      const res = await fetch(`${apiUrl}/api/marketplace/listings/${encodeURIComponent(positional[1])}/buy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({})
      });
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }
  }

  if (cmd === 'triggers') {
    const sub = positional[0] || 'list';
    if (sub === 'list') {
      const out = await callMcpTool(apiUrl, token, 'list_triggers', {
        parcelId: flags.parcel,
        sculptureId: flags.sculpture || '',
        includeHidden: flags.hidden === 'true'
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'create') {
      const out = await callMcpTool(apiUrl, token, 'create_trigger', {
        parcelId: flags.parcel,
        name: flags.name,
        triggerType: flags.type || 'press_tap',
        actionType: flags.action || 'notify',
        isHidden: flags.hidden === 'true',
        chatCommand: flags.command || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'fire') {
      const out = await callMcpTool(apiUrl, token, 'fire_trigger', {
        triggerId: flags.id || positional[1],
        chatCommand: flags.command || '',
        unlockSecret: flags.secret || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
  }

  if (cmd === 'links') {
    const sub = positional[0] || 'list';
    if (sub === 'list') {
      const out = await callMcpTool(apiUrl, token, 'list_links', {
        parcelId: flags.parcel,
        sculptureId: flags.sculpture || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'create') {
      const out = await callMcpTool(apiUrl, token, 'create_link', {
        parcelId: flags.parcel,
        title: flags.title,
        linkType: flags.type || 'web',
        direction: flags.direction || 'bidirectional',
        targetUrl: flags.url || '',
        targetParcelId: flags['target-parcel'] || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
  }

  if (cmd === 'transport') {
    const sub = positional[0] || 'list';
    if (sub === 'list') {
      const out = await callMcpTool(apiUrl, token, 'list_transports', {
        parcelId: flags.parcel || '',
        sculptureId: flags.sculpture || '',
        status: flags.status || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'viewport' || sub === 'propose') {
      const out = await callMcpTool(apiUrl, token, 'propose_transport', {
        transportKind: sub === 'viewport' ? 'viewport' : 'entity',
        targetParcelId: flags.target || flags.parcel,
        sculptureId: flags.sculpture || '',
        linkId: flags.link || '',
        featurePersistencePolicy: flags.policy || 'keep_all',
        reason: flags.reason || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'execute') {
      const out = await callMcpTool(apiUrl, token, 'execute_transport', {
        transportId: flags.id || positional[1],
        replayNonce: flags.nonce || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
  }

  if (cmd === 'proposals') {
    const sub = positional[0] || 'list';
    if (sub === 'status') {
      const out = await callMcpTool(apiUrl, token, 'get_proposal_status', {
        proposalId: flags.id || positional[1]
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    const out = await callMcpTool(apiUrl, token, 'list_proposals', {
      parcelId: flags.parcel || '',
      queueType: flags.queue || '',
      status: flags.status || ''
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'dao') {
    const sub = positional[0] || 'status';
    if (sub === 'status') {
      const out = await callMcpTool(apiUrl, token, 'get_land_dao', { parcelId: flags.parcel });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'activate') {
      const out = await callMcpTool(apiUrl, token, 'activate_land_dao', {
        parcelId: flags.parcel,
        preset: flags.preset || '3-of-5'
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'propose') {
      const out = await callMcpTool(apiUrl, token, 'create_dao_proposal', {
        parcelId: flags.parcel,
        queueType: flags.queue || 'dao_config',
        action: flags.action || 'update_dao_config',
        title: flags.title || 'DAO Update Proposal',
        summary: flags.summary || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
  }

  if (cmd === 'consensus') {
    const sub = positional[0] || 'status';
    if (sub === 'register') {
      const out = await callMcpTool(apiUrl, token, 'register_consensus_key', {
        parcelId: flags.parcel,
        name: flags.name,
        outcomeType: flags.outcome || 'faucet_reward',
        requiredCameras: Number(flags.cameras || 2),
        sessionWindowSec: Number(flags.window || 120)
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    const out = await callMcpTool(apiUrl, token, 'get_consensus_status', {
      parcelId: flags.parcel || '',
      keyObjectId: flags['key-id'] || '',
      sessionId: flags.session || ''
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'activities') {
    const sub = positional[0] || 'templates';
    if (sub === 'templates') {
      const out = await callMcpTool(apiUrl, token, 'list_activity_templates', {
        category: flags.category || '',
        difficulty: flags.difficulty || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'list') {
      const out = await callMcpTool(apiUrl, token, 'list_activities', {
        parcelId: flags.parcel || '',
        category: flags.category || ''
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === 'validate' || sub === 'create') {
      const fs = await import('node:fs');
      const raw = flags.file ? fs.readFileSync(flags.file, 'utf8') : flags.json || '{}';
      const definition = JSON.parse(raw);
      const toolName = sub === 'validate' ? 'validate_activity' : 'create_activity';
      const args = sub === 'validate' ? { definition } : { parcelId: flags.parcel, definition };
      const out = await callMcpTool(apiUrl, token, toolName, args);
      console.log(JSON.stringify(out, null, 2));
      return;
    }
  }

  throw new Error(`Unknown command "${cmd}". Run "graffiland help".`);
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
