import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildRegionShareHubPayload,
  matchSculpturesLocally,
  matchVirtualLandsLocally,
  mergeLandAndLocationResults,
  resolveZoomForSearchCategory
} from '../client/src/utils/landSearchHelpers.js';
import { normalizeShareHubPayload } from '../client/src/utils/shareHistory.js';
import { searchLocations } from '../shared/geocodeService.mjs';
import {
  buildRegionOgMetadata,
  buildRegionSharePageHtml,
  computeRegionSlabLayout,
  decodeRasterImageToRgba,
  injectOgMetaIntoSpaHtml,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  parseOgImageDimensions,
  renderRegionOgPng
} from '../shared/landOgImage.mjs';
import { decodeJpegToRgba, isJpegBytes } from '../shared/jpegDecoder.mjs';
import {
  buildLocalRegionSearchCandidates,
  buildRegionAppUrl,
  buildRegionOgImageUrl,
  buildRegionOgShareUrl,
  dedupeLocationSubtitle,
  expandAreaSearchQuery,
  filterParcelsAndObjectsInRegion,
  formatLocationCategoryBadge,
  isAreaLikeSearchQuery,
  loadRegionLandsAndSculpturesFromDb,
  parseRegionFromSearchParams
} from '../shared/regionShare.mjs';
import { normalizeShareHistoryEntry } from '../shared/shareHistoryService.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MINERAL_REGION = {
  name: 'Mineral, CA',
  kind: 'city',
  subtitle: 'Tehama County, California',
  county: 'Tehama County',
  state: 'California',
  stateCode: 'CA',
  country: 'United States',
  lat: 40.3471,
  lng: -121.59665,
  viewport: {
    swLat: 40.289,
    swLng: -121.673,
    neLat: 40.405,
    neLng: -121.52
  }
};

const SAMPLE_PARCELS = [
  {
    parcelId: 'GLAND-9R4M1AA1',
    centerLat: 40.3482,
    centerLng: -121.5981,
    customName: 'OH DEER, MINERAL',
    description: 'A life-size black-tailed mule deer buck in the meadow.',
    ownerUsername: 'bigdog',
    placeName: 'Highway 36 · Mineral, Tehama County, CA',
    sculptureCount: 1,
    updatedAt: '2026-12-09T18:00:00.000Z'
  },
  {
    parcelId: 'GLAND-9R4M1BB2',
    centerLat: 40.3518,
    centerLng: -121.5892,
    customName: 'Lassen Meadow Gate',
    description: 'Pine portal framing the ridge',
    ownerUsername: 'maximus',
    placeName: 'Mineral, Tehama County, CA',
    sculptureCount: 2,
    updatedAt: '2026-12-09T19:00:00.000Z'
  },
  {
    parcelId: 'GLAND-DR5RU7TR',
    centerLat: 40.758,
    centerLng: -73.9855,
    customName: 'Quartz',
    description: 'Carved mineral crystal suspended in Times Square',
    ownerUsername: 'harrison',
    placeName: 'Broadway · New York, NY',
    sculptureCount: 1,
    updatedAt: '2026-12-09T17:00:00.000Z'
  }
];

const SAMPLE_VOXELS = [
  { x: 0, y: 0, z: 0, color: '#00f5d4' },
  { x: 1, y: 0, z: 0, color: '#00f5d4' },
  { x: 0, y: 1, z: 0, color: '#ffd166' },
  { x: 1, y: 1, z: 0, color: '#ff3e94' },
  { x: 0, y: 2, z: 0, color: '#ffd166' },
  { x: 0, y: 2, z: 1, color: '#a855f7' }
];

const SAMPLE_SCULPTURES = [
  {
    id: 'sc-deer',
    parcelId: 'GLAND-9R4M1AA1',
    title: 'Mule Deer Buck',
    description: 'Black-tailed mule deer buck sculpture',
    placeName: 'Mineral, Tehama County, CA',
    creatorUsername: 'bigdog',
    hidden: false,
    voxelCount: SAMPLE_VOXELS.length,
    voxels: SAMPLE_VOXELS,
    updatedAt: '2026-12-09T18:00:00.000Z'
  },
  {
    id: 'sc-arch',
    parcelId: 'GLAND-9R4M1BB2',
    title: 'Cedar Archway',
    description: 'Mountain entry arch',
    placeName: 'Mineral, Tehama County, CA',
    creatorUsername: 'maximus',
    hidden: false,
    voxelCount: SAMPLE_VOXELS.length,
    voxels: SAMPLE_VOXELS,
    updatedAt: '2026-12-09T19:00:00.000Z'
  },
  {
    id: 'sc-lantern',
    parcelId: 'GLAND-9R4M1BB2',
    title: 'Trail Lantern',
    description: 'Glowing beacon mesh',
    placeName: 'Mineral, Tehama County, CA',
    creatorUsername: 'maximus',
    modelType: 'custom-3d',
    hidden: false,
    voxelCount: 0,
    voxels: [],
    updatedAt: '2026-12-09T18:30:00.000Z'
  },
  {
    id: 'sc-quartz',
    parcelId: 'GLAND-DR5RU7TR',
    title: 'Quartz',
    description: 'A carved crystalline mineral spike',
    placeName: 'New York, NY',
    creatorUsername: 'harrison',
    hidden: false,
    voxelCount: 120,
    voxels: SAMPLE_VOXELS,
    updatedAt: '2026-12-09T17:00:00.000Z'
  }
];

describe('Region/Area Search (City, County, State) & Isometric OG/X Share', () => {
  test('deduplicates repeated subtitles and state aliases, expands shorthand queries, and classifies area queries accurately', () => {
    assert.equal(
      dedupeLocationSubtitle(['Mineral, California', 'Mineral', 'California'], { label: 'Mineral' }),
      'California'
    );
    assert.equal(
      dedupeLocationSubtitle(['Tehama County', 'California', 'CA', 'California'], { label: 'Mineral' }),
      'Tehama County, California'
    );
    assert.equal(
      dedupeLocationSubtitle(['California', 'United States', 'USA'], { label: 'California' }),
      'United States'
    );

    const expanded = expandAreaSearchQuery('mineral,ca');
    assert.equal(expanded.normalizedQuery, 'mineral, CA');
    assert.equal(expanded.hasCommaState, true);
    assert.equal(expanded.stateAbbr, 'CA');
    assert.equal(expanded.stateName, 'California');

    assert.equal(isAreaLikeSearchQuery('mineral,ca'), true);
    assert.equal(isAreaLikeSearchQuery('Tehama County'), true);
    assert.equal(isAreaLikeSearchQuery('Tehama County, CA'), true);
    assert.equal(isAreaLikeSearchQuery('California'), true);
    assert.equal(isAreaLikeSearchQuery('96063'), true);
    assert.equal(isAreaLikeSearchQuery('Burgery'), false);
    assert.equal(isAreaLikeSearchQuery('Infsol'), false);
    assert.equal(isAreaLikeSearchQuery('@bigdog'), false);
    assert.equal(isAreaLikeSearchQuery('Market & 5th'), false);
    assert.equal(isAreaLikeSearchQuery('GLAND-9R4M1AA1'), false);

    assert.equal(formatLocationCategoryBadge('city'), 'City');
    assert.equal(formatLocationCategoryBadge('county'), 'County');
    assert.equal(formatLocationCategoryBadge('state'), 'State');
    assert.equal(formatLocationCategoryBadge('postal'), 'ZIP');
    assert.equal(resolveZoomForSearchCategory('state'), 6.4);
    assert.equal(resolveZoomForSearchCategory('county'), 10.2);
    assert.equal(resolveZoomForSearchCategory('city'), 12.6);
  });

  test('word-boundary check for 2-letter tokens stops "mineral,ca" from falsely matching unrelated NYC artwork descriptions', () => {
    const artHits = matchSculpturesLocally(SAMPLE_SCULPTURES, {
      query: 'mineral,ca',
      parcels: SAMPLE_PARCELS,
      limit: 5
    });
    assert.equal(
      artHits.some((a) => a.sculptureId === 'sc-quartz'),
      false,
      'Substring "ca" inside "carved" must not match "mineral,ca"'
    );
  });

  test('searchLocations fixes ArcGIS duplicate Mineral subtitle, includes county & viewport, deduplicates overlapping area hits, and prioritizes area hits for city/county/state queries', async () => {
    const seenUrls = [];
    const fakeFetch = async (url) => {
      const s = String(url);
      seenUrls.push(s);
      if (s.includes('geocode.arcgis.com')) {
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                address: 'Mineral, California',
                location: { x: -121.59665, y: 40.3471 },
                score: 100,
                extent: { xmin: -121.673, ymin: 40.289, xmax: -121.52, ymax: 40.405 },
                attributes: {
                  Match_addr: 'Mineral, California',
                  Addr_type: 'Locality',
                  Type: 'City',
                  PlaceName: 'Mineral',
                  City: 'Mineral',
                  Subregion: 'Tehama',
                  Region: 'California',
                  RegionAbbr: 'CA',
                  CntryName: 'United States'
                }
              },
              {
                address: 'Tehama County, California',
                location: { x: -122.234, y: 40.125 },
                score: 88,
                extent: { xmin: -123.06, ymin: 39.79, xmax: -121.33, ymax: 40.49 },
                attributes: {
                  Match_addr: 'Tehama County, California',
                  Addr_type: 'Subadmin',
                  Type: 'County',
                  PlaceName: 'Tehama County',
                  Subregion: 'Tehama',
                  Region: 'California',
                  RegionAbbr: 'CA',
                  CntryName: 'United States'
                }
              }
            ]
          })
        };
      }
      if (s.includes('nominatim.openstreetmap.org')) {
        return {
          ok: true,
          json: async () => [
            {
              place_id: 42,
              name: 'Mineral',
              display_name: 'Mineral, Tehama County, California, United States',
              category: 'place',
              type: 'hamlet',
              addresstype: 'hamlet',
              lat: '40.3475',
              lon: '-121.5961',
              boundingbox: ['40.29', '40.40', '-121.67', '-121.52'],
              address: { hamlet: 'Mineral', county: 'Tehama County', state: 'California', country: 'United States' }
            }
          ]
        };
      }
      return { ok: true, json: async () => ({ features: [] }) };
    };

    const out = await searchLocations({
      query: 'mineral,ca',
      lands: SAMPLE_PARCELS,
      fetchImpl: fakeFetch
    });

    assert.ok(
      seenUrls.some((u) => u.includes('Subregion') && u.includes('mineral%2C%20CA')),
      'ArcGIS request should expand "mineral,ca" and request Subregion (county)'
    );
    assert.ok(out.results.length >= 2);
    const first = out.results[0];
    assert.equal(first.label, 'Mineral');
    assert.equal(first.category, 'city');
    assert.equal(first.areaLabel, 'City');
    assert.equal(first.county, 'Tehama County');
    assert.equal(first.state, 'California');
    assert.equal(first.subtitle, 'Tehama County, California');
    assert.equal(first.landCount, 2);
    assert.ok(first.viewport && first.viewport.swLat === 40.289 && first.viewport.neLng === -121.52);

    const mineralAreas = out.results.filter((r) => r.label === 'Mineral' && r.isRegion);
    assert.equal(mineralAreas.length, 1, 'ArcGIS + Nominatim + local Mineral region must deduplicate to 1 row');

    const countyHit = out.results.find((r) => r.category === 'county');
    assert.ok(countyHit, 'County match should preserve distinct county category');
    assert.equal(countyHit.areaLabel, 'County');
    assert.equal(countyHit.subtitle, 'California');
  });

  test('searchLocations classifies Google Places city, county, and state distinctly', async () => {
    const fakeFetch = async (url) => {
      if (String(url).includes('places:searchText')) {
        return {
          ok: true,
          json: async () => ({
            places: [
              {
                id: 'g-county',
                displayName: { text: 'Butte County' },
                formattedAddress: 'Butte County, CA, USA',
                location: { latitude: 39.6669, longitude: -121.6007 },
                types: ['administrative_area_level_2', 'political'],
                primaryType: 'administrative_area_level_2',
                addressComponents: [
                  { longText: 'Butte County', shortText: 'Butte County', types: ['administrative_area_level_2'] },
                  { longText: 'California', shortText: 'CA', types: ['administrative_area_level_1'] },
                  { longText: 'United States', shortText: 'US', types: ['country'] }
                ]
              },
              {
                id: 'g-state',
                displayName: { text: 'California' },
                formattedAddress: 'California, USA',
                location: { latitude: 36.7783, longitude: -119.4179 },
                types: ['administrative_area_level_1', 'political'],
                primaryType: 'administrative_area_level_1',
                addressComponents: [
                  { longText: 'California', shortText: 'CA', types: ['administrative_area_level_1'] },
                  { longText: 'United States', shortText: 'US', types: ['country'] }
                ]
              }
            ]
          })
        };
      }
      return { ok: true, json: async () => ({ status: 'ZERO_RESULTS', suggestions: [], results: [] }) };
    };

    const out = await searchLocations({
      query: 'Butte County, CA',
      googleMapsApiKey: 'AIzaFakeTestKey',
      fetchImpl: fakeFetch
    });
    assert.equal(out.results[0].category, 'county');
    assert.equal(out.results[0].areaLabel, 'County');
    assert.equal(out.results[0].subtitle, 'California');
    assert.equal(out.results[1].category, 'state');
    assert.equal(out.results[1].areaLabel, 'State');
  });

  test('local region index extracts city/county/state clusters and mergeLandAndLocationResults orders areas first for region queries', () => {
    const localRegions = buildLocalRegionSearchCandidates(SAMPLE_PARCELS, SAMPLE_SCULPTURES, {
      query: 'mineral,ca',
      limit: 4
    });
    assert.equal(localRegions.length, 1);
    assert.equal(localRegions[0].label, 'Mineral');
    assert.equal(localRegions[0].category, 'city');
    assert.equal(localRegions[0].landCount, 2);
    assert.equal(localRegions[0].sculptureCount, 3);

    const countyLocal = buildLocalRegionSearchCandidates(SAMPLE_PARCELS, SAMPLE_SCULPTURES, {
      query: 'Tehama County',
      limit: 4
    });
    assert.equal(countyLocal[0]?.category, 'county');
    assert.equal(countyLocal[0]?.landCount, 2);

    const stateLocal = buildLocalRegionSearchCandidates(SAMPLE_PARCELS, SAMPLE_SCULPTURES, {
      query: 'California',
      limit: 4
    });
    assert.equal(stateLocal[0]?.category, 'state');
    assert.equal(stateLocal[0]?.landCount, 2);

    const localLands = matchVirtualLandsLocally(SAMPLE_PARCELS, {
      query: 'mineral,ca',
      sculptures: SAMPLE_SCULPTURES
    });
    const merged = mergeLandAndLocationResults(localLands, [], 8, [], {
      query: 'mineral,ca',
      localRegions,
      parcels: SAMPLE_PARCELS,
      sculptures: SAMPLE_SCULPTURES
    });
    assert.equal(merged[0].isRegion, true);
    assert.equal(merged[0].label, 'Mineral');
    assert.equal(merged.some((m) => m.parcelId === 'GLAND-9R4M1AA1'), true);
    assert.equal(merged.some((m) => m.parcelId === 'GLAND-DR5RU7TR'), false);
  });

  test('region URLs, ShareHub payload, share history sync kind, and OG/X HTML metadata round-trip safely with XSS escaping', () => {
    const appUrl = buildRegionAppUrl(MINERAL_REGION, { origin: 'https://spray.land' });
    const parsed = parseRegionFromSearchParams(new URL(appUrl).searchParams);
    assert.ok(parsed);
    assert.equal(parsed.name, 'Mineral, CA');
    assert.equal(parsed.kind, 'city');
    // "California" is deduplicated cleanly because "CA" is already in the title "Mineral, CA"
    assert.equal(parsed.subtitle, 'Tehama County');
    assert.ok(Math.abs(parsed.lat - 40.3471) < 0.001);
    assert.ok(Math.abs(parsed.viewport.swLat - 40.289) < 0.001);

    const built = buildRegionShareHubPayload(MINERAL_REGION, SAMPLE_PARCELS, SAMPLE_SCULPTURES, {
      apiBase: 'https://api.spray.land'
    });
    assert.equal(built.match.totalLands, 2);
    assert.equal(built.match.totalArtworks, 3);
    assert.equal(built.payload.kind, 'region');
    assert.ok(built.payload.shareUrl.startsWith('https://api.spray.land/share/region?'));
    assert.ok(built.payload.previewImageUrl.startsWith('https://api.spray.land/api/og/region.png?'));

    const normalizedHub = normalizeShareHubPayload(built.payload);
    assert.equal(normalizedHub.kind, 'region');
    assert.equal(normalizedHub.areaLabel, 'City');
    assert.ok(normalizedHub.caption.includes('2 3D lands'));
    assert.ok(normalizedHub.caption.includes('Mineral, CA'));

    const histEntry = normalizeShareHistoryEntry(normalizedHub);
    assert.equal(histEntry?.kind, 'region');
    assert.equal(histEntry?.title, 'Mineral, CA');

    const meta = buildRegionOgMetadata({
      region: MINERAL_REGION,
      parcels: SAMPLE_PARCELS,
      sculptures: SAMPLE_SCULPTURES,
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });
    assert.ok(meta.ogTitle.includes('Mineral, CA'));
    assert.ok(meta.ogTitle.includes('2 3D Lands'));
    assert.ok(meta.ogDescription.includes('Lassen Meadow Gate'));
    assert.ok(meta.ogDescription.includes('OH DEER, MINERAL'));
    assert.ok(meta.ogDescription.includes('Mule Deer Buck'));

    const maliciousHtml = buildRegionSharePageHtml({
      region: { ...MINERAL_REGION, name: 'Mineral</script><img src=x onerror=alert(1)>' },
      parcels: SAMPLE_PARCELS,
      sculptures: SAMPLE_SCULPTURES
    });
    assert.equal(maliciousHtml.includes('</script><img'), false);
    assert.equal(maliciousHtml.includes('<img src=x'), false);
    assert.ok(maliciousHtml.includes('name="twitter:card" content="summary_large_image"'));
    assert.ok(maliciousHtml.includes('property="og:image:width" content="1200"'));
    assert.ok(maliciousHtml.includes('property="og:image:height" content="630"'));

    const spaHtml = injectOgMetaIntoSpaHtml('<html><head><title>SPRAY.LAND</title></head><body></body></html>', meta);
    assert.ok(spaHtml.includes(buildRegionOgImageUrl(MINERAL_REGION, { apiOrigin: 'https://api.spray.land', version: meta.contentSig }).replace(/&/g, '&amp;')));
    assert.ok(buildRegionOgShareUrl(MINERAL_REGION).includes('/share/region?'));
  });

  test('renderRegionOgPng outputs valid 1200x630 isometric PNGs for populated, multi-land, and empty regions', async () => {
    const populatedMatch = filterParcelsAndObjectsInRegion({
      parcels: SAMPLE_PARCELS,
      sculptures: SAMPLE_SCULPTURES,
      region: MINERAL_REGION
    });
    const populatedPng = await renderRegionOgPng({ region: MINERAL_REGION, matched: populatedMatch });
    const popDims = parseOgImageDimensions(populatedPng, 'image/png');
    assert.equal(popDims?.width, OG_IMAGE_WIDTH);
    assert.equal(popDims?.height, OG_IMAGE_HEIGHT);
    assert.ok(populatedPng.length > 12000);

    const emptyPng = await renderRegionOgPng({
      region: { ...MINERAL_REGION, name: 'Modoc County, CA', kind: 'county', subtitle: 'California' },
      parcels: [],
      sculptures: []
    });
    const emptyDims = parseOgImageDimensions(emptyPng, 'image/png');
    assert.equal(emptyDims?.width, OG_IMAGE_WIDTH);
    assert.equal(emptyDims?.height, OG_IMAGE_HEIGHT);
    assert.notEqual(Buffer.compare(Buffer.from(populatedPng), Buffer.from(emptyPng)), 0);

    if (process.env.WRITE_REGION_OG_SAMPLE_DIR) {
      fs.mkdirSync(process.env.WRITE_REGION_OG_SAMPLE_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.WRITE_REGION_OG_SAMPLE_DIR, 'region-mineral.png'), populatedPng);
      fs.writeFileSync(path.join(process.env.WRITE_REGION_OG_SAMPLE_DIR, 'region-empty.png'), emptyPng);
    }
  });

  test('loadRegionLandsAndSculpturesFromDb works directly against real worker/schema.sql and hydrates only matched region voxels', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const realSchemaSql = fs.readFileSync(path.join(REPO_ROOT, 'worker/schema.sql'), 'utf8');
    rawDb.exec(realSchemaSql);

    rawDb
      .prepare(
        `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('u1', 'bigdog@example.com', 'Big Dog', 'bigdog', '0x1', '{}', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    rawDb
      .prepare(
        `INSERT INTO land_parcels (
          parcel_id, geohash, center_lat, center_lng,
          first_claimant_sub, first_claimant_address, latest_claimant_address,
          sculpture_count, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('GLAND-9R4M1AA1', '9r4m1aa1', 40.3482, -121.5981, 'u1', '0x1', '0x1', 1, '2026-12-09T18:00:00Z');
    rawDb
      .prepare(
        `INSERT INTO land_parcels (
          parcel_id, geohash, center_lat, center_lng,
          first_claimant_sub, first_claimant_address, latest_claimant_address,
          sculpture_count, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('GLAND-DR5RU7TR', 'dr5ru7tr', 40.758, -73.9855, 'u1', '0x1', '0x1', 1, '2026-12-09T17:00:00Z');
    rawDb
      .prepare(
        `INSERT INTO parcel_curations (
          parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('GLAND-9R4M1AA1', 'u1', '0x1', 'OH DEER, MINERAL', 'Meadow buck', '2026-12-09T18:00:00Z');
    const insertSc = rawDb.prepare(
      `INSERT INTO sculptures (
        id, title, description, creator_sub, creator_name, creator_email, recipient_address,
        lat, lng, parcel_id, geohash, place_name, country, voxels_json, voxel_count,
        pol_score, pol_json, proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
        ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash,
        royalty_receiver, terms_accepted_version, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertSc.run(
      'sc-deer',
      'Mule Deer Buck',
      'Meadow buck',
      'u1',
      'Big Dog',
      'bigdog@example.com',
      '0x1',
      40.3482,
      -121.5981,
      'GLAND-9R4M1AA1',
      '9r4m1aa1',
      'Mineral, Tehama County, CA',
      'US',
      JSON.stringify(SAMPLE_VOXELS),
      SAMPLE_VOXELS.length,
      100,
      '{}',
      'hash-1',
      'cid-m1',
      'cid-d1',
      'cid-i1',
      'https://example.com',
      1,
      'base',
      '0x2',
      '1',
      '0xtx1',
      '0x1',
      'v1',
      '2026-12-09T18:00:00Z'
    );
    insertSc.run(
      'sc-quartz',
      'Quartz',
      'Carved mineral',
      'u1',
      'Big Dog',
      'bigdog@example.com',
      '0x1',
      40.758,
      -73.9855,
      'GLAND-DR5RU7TR',
      'dr5ru7tr',
      'New York, NY',
      'US',
      JSON.stringify(SAMPLE_VOXELS),
      120,
      100,
      '{}',
      'hash-2',
      'cid-m2',
      'cid-d2',
      'cid-i2',
      'https://example.com',
      1,
      'base',
      '0x2',
      '2',
      '0xtx2',
      '0x1',
      'v1',
      '2026-12-09T17:00:00Z'
    );

    const asyncDb = {
      all: async (sql, params = []) => rawDb.prepare(sql).all(...params.map((p) => (p === undefined ? null : p)))
    };

    const loaded = await loadRegionLandsAndSculpturesFromDb(asyncDb, MINERAL_REGION, { includeGeometry: true });
    assert.equal(loaded.matched.totalLands, 1);
    assert.equal(loaded.matched.lands[0].parcelId, 'GLAND-9R4M1AA1');
    assert.equal(loaded.matched.lands[0].keyObjects[0].title, 'Mule Deer Buck');
    assert.equal(loaded.matched.lands[0].keyObjects[0].voxels.length, SAMPLE_VOXELS.length);
    const farSc = loaded.sculptures.find((s) => s.id === 'sc-quartz');
    assert.equal(farSc?.voxels?.length, 0, 'Sculptures outside the region must not hydrate voxels');
    rawDb.close();
  });

  test('Worker, Express, MapView3D, MobileMapSheet, and ShareHubModal wire region share routes & controls', () => {
    const workerSrc = fs.readFileSync(path.join(REPO_ROOT, 'worker/src/index.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'server/index.mjs'), 'utf8');
    const map3dSrc = fs.readFileSync(path.join(REPO_ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const mobileSheetSrc = fs.readFileSync(path.join(REPO_ROOT, 'client/src/components/studio/MobileMapSheet.jsx'), 'utf8');
    const shareHubSrc = fs.readFileSync(path.join(REPO_ROOT, 'client/src/components/ShareHubModal.jsx'), 'utf8');

    assert.ok(workerSrc.includes('api\\/og\\/region'));
    assert.ok(workerSrc.includes('share\\/region'));
    assert.ok(workerSrc.includes('parseRegionFromSearchParams'));
    assert.ok(serverSrc.includes("'/api/og/region.png'"));
    assert.ok(serverSrc.includes("'/share/region'"));
    assert.ok(map3dSrc.includes('map3d-search-share-region-btn'));
    assert.ok(map3dSrc.includes('map3d-active-region-card'));
    assert.ok(map3dSrc.includes('handleOpenRegionShare'));
    assert.ok(mobileSheetSrc.includes('mobile-active-region-banner'));
    assert.ok(mobileSheetSrc.includes('handleShareMobileLocation'));
    assert.ok(shareHubSrc.includes('region: {'));
    assert.ok(workerSrc.includes('landPreviewImagesById'));
    assert.ok(workerSrc.includes('X-OG-Region-Thumbs'));
  });

  test('museums and venues containing "and" do not misclassify as intersections while cross-streets still do', async () => {
    const fakeFetch = async (url) => {
      if (String(url).includes('photon.komoot.io')) {
        return {
          ok: true,
          json: async () => ({
            features: [
              {
                geometry: { coordinates: [-119.987, 37.468] },
                properties: {
                  osm_id: 101,
                  name: 'California State Mining and Mineral Museum',
                  osm_key: 'tourism',
                  osm_value: 'museum',
                  city: 'Mariposa',
                  state: 'California',
                  country: 'United States'
                }
              },
              {
                geometry: { coordinates: [-121.84, 39.73] },
                properties: {
                  osm_id: 102,
                  name: 'California State Mining and Mineral Museum',
                  city: 'Mariposa',
                  state: 'California',
                  country: 'United States'
                }
              },
              {
                geometry: { coordinates: [-122.408, 37.784] },
                properties: {
                  osm_id: 103,
                  name: 'Market and 5th',
                  osm_key: 'highway',
                  osm_value: 'primary',
                  city: 'San Francisco',
                  state: 'California',
                  country: 'United States'
                }
              }
            ]
          })
        };
      }
      return { ok: true, json: async () => ({ candidates: [] }) };
    };

    const museumOut = await searchLocations({ query: 'Mining Museum', fetchImpl: fakeFetch });
    const museums = museumOut.results.filter((r) => r.label.includes('Mining and Mineral Museum'));
    assert.equal(museums.length, 2);
    for (const m of museums) {
      assert.equal(m.category, 'landmark', `Expected museum "${m.label}" to classify as landmark, got ${m.category}`);
    }
    const crossStreet = museumOut.results.find((r) => r.label === 'Market and 5th');
    assert.equal(crossStreet?.category, 'intersection');
  });

  test('computeRegionSlabLayout centers outlier-skewed linear highway corridors symmetrically and separates prisms', () => {
    // 7 lands lined strictly along an east-west corridor + 1 southern outlier
    const corridor = [
      { parcelId: 'P1', lat: 40.3510, lng: -121.620, sculptureCount: 1 },
      { parcelId: 'P2', lat: 40.3511, lng: -121.612, sculptureCount: 1 },
      { parcelId: 'P3', lat: 40.3509, lng: -121.604, sculptureCount: 1 },
      { parcelId: 'P4', lat: 40.3512, lng: -121.596, sculptureCount: 1 },
      { parcelId: 'P5', lat: 40.3510, lng: -121.588, sculptureCount: 1 },
      { parcelId: 'P6', lat: 40.3511, lng: -121.580, sculptureCount: 1 },
      { parcelId: 'P7', lat: 40.3509, lng: -121.572, sculptureCount: 1 },
      { parcelId: 'P8', lat: 40.3200, lng: -121.590, sculptureCount: 1 }
    ];
    const nodes = computeRegionSlabLayout(corridor, 20, 13.5);
    assert.equal(nodes.length, 8);
    const xs = nodes.map((n) => n.x);
    const zs = nodes.map((n) => n.z);
    const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const midZ = (Math.min(...zs) + Math.max(...zs)) / 2;
    assert.ok(Math.abs(midX) < 1.25, `Expected centered midX near 0, got ${midX}`);
    assert.ok(Math.abs(midZ) < 1.25, `Expected centered midZ near 0, got ${midZ}`);
    assert.ok(Math.max(...zs) - Math.min(...zs) >= 5.5, 'Expected corridor lands to stagger across the depth axis');
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const d = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].z - nodes[j].z);
        assert.ok(d >= nodes[i].halfW * 2.2, `Expected separated prisms (${i},${j}), got dist=${d.toFixed(2)}`);
      }
    }
  });

  test('decodeJpegToRgba rejects invalid or progressive JPEG headers safely and renderRegionOgPng embeds provided raster thumbnails', async () => {
    assert.equal(isJpegBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), true);
    assert.equal(isJpegBytes(new Uint8Array([137, 80, 78, 71])), false);
    assert.equal(decodeJpegToRgba(new Uint8Array([0, 1, 2, 3])), null);
    // Minimal header carrying SOF2 (progressive) marker must safely return null
    const progHeader = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc2, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9
    ]);
    assert.equal(decodeJpegToRgba(progHeader), null);
    assert.equal(await decodeRasterImageToRgba(new Uint8Array([1, 2, 3])), null);

    // Minimal valid 1x1 PNG thumbnail (cyan pixel) decoded via previewImagesById & landPreviewImagesById
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==',
      'base64'
    );
    const decoded = await decodeRasterImageToRgba(tinyPng, { maxDim: 64 });
    assert.equal(decoded?.width, 1);
    assert.equal(decoded?.height, 1);

    const meshOnlyMatch = filterParcelsAndObjectsInRegion({
      parcels: [
        { parcelId: 'GLAND-9R4M1AA1', centerLat: 40.3482, centerLng: -121.5981, customName: 'OH DEER, MINERAL', sculptureCount: 1 },
        { parcelId: 'GLAND-9R4M1BB2', centerLat: 40.3518, centerLng: -121.5892, customName: 'TINY HAYMAKER', sculptureCount: 1 }
      ],
      sculptures: [
        { id: 'sc-mesh-1', parcelId: 'GLAND-9R4M1AA1', title: 'Mule Deer Buck', hidden: false, voxelCount: 0, voxels: [] },
        { id: 'sc-mesh-2', parcelId: 'GLAND-9R4M1BB2', title: 'American Pika', hidden: false, voxelCount: 0, voxels: [] }
      ],
      region: MINERAL_REGION
    });
    const plainPng = await renderRegionOgPng({ region: MINERAL_REGION, matched: meshOnlyMatch });
    const withThumbsPng = await renderRegionOgPng({
      region: MINERAL_REGION,
      matched: meshOnlyMatch,
      previewImagesById: { 'sc-mesh-1': new Uint8Array(tinyPng) },
      landPreviewImagesById: { 'GLAND-9R4M1BB2': new Uint8Array(tinyPng) }
    });
    assert.equal(parseOgImageDimensions(withThumbsPng, 'image/png')?.width, OG_IMAGE_WIDTH);
    assert.equal(parseOgImageDimensions(withThumbsPng, 'image/png')?.height, OG_IMAGE_HEIGHT);
    assert.notEqual(Buffer.compare(Buffer.from(plainPng), Buffer.from(withThumbsPng)), 0);
  });
});
