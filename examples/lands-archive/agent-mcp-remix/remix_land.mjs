#!/usr/bin/env node
/**
 * Minimal Node 24 agent starter: fetch a public Virtual Land in JSON or LLM-ready Markdown
 * directly from the SPRAY.LAND Open-Data API or local archive clone.
 *
 * Usage:
 *   node remix_land.mjs GLAND-WTW3SJQ6
 *   node remix_land.mjs GLAND-WTW3SJQ6 --md
 */
const parcelId = process.argv[2];
const wantMd = process.argv.includes('--md');

if (!parcelId) {
  console.error('Usage: node remix_land.mjs <GLAND-PARCEL-ID> [--md]');
  process.exit(1);
}

const url = `https://api.spray.land/api/public/lands/${encodeURIComponent(parcelId)}/export`;
const res = await fetch(url, {
  headers: wantMd ? { Accept: 'text/markdown' } : { Accept: 'application/json' }
});
if (!res.ok) {
  console.error(`HTTP ${res.status}: ${await res.text()}`);
  process.exit(1);
}
if (wantMd) {
  console.log(await res.text());
} else {
  const land = await res.json();
  console.log(
    JSON.stringify(
      {
        parcelId: land.parcelId,
        name: land.name,
        volume: land.volume,
        artworkCount: land.sculptures.length,
        artworks: land.sculptures.map((s) => ({
          title: s.title,
          source: s.modelSource,
          offset: s.anchor,
          modelUrl: s.model?.modelUrl || null
        }))
      },
      null,
      2
    )
  );
}
