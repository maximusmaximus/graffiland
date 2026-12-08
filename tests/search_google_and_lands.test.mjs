import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveGooglePlaceDetails,
  reverseGeocodeLocation,
  searchLocations,
  searchVirtualLandsList
} from '../shared/geocodeService.mjs';
import {
  formatSearchItemMetaSubtitle,
  matchesLandFilterQuery,
  matchesSculptureFilterQuery,
  matchSculpturesLocally,
  matchVirtualLandsLocally,
  mergeLandAndLocationResults,
  resolveLandCreatorInfo,
  resolveSculptureCreatorInfo,
  resolveZoomForSearchCategory
} from '../client/src/utils/landSearchHelpers.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SAMPLE_LANDS = [
  {
    parcelId: 'GLAND-9Q5F2A1B',
    geohash: '9q5f2a1b',
    centerLat: 34.1808,
    centerLng: -118.309,
    customName: 'Infsol, Inc. Headquarters',
    description: 'Formerly known as Cartoon Network Headquarters',
    ownerUsername: 'sebuh',
    ownerEmail: 'private@example.com',
    ownerSub: 'google-secret-sub-123',
    sculptureCount: 2,
    sculptureTitles: ['Spiraling out', 'Neon Gate']
  },
  {
    parcelId: 'GLAND-9Q5F2C9D',
    geohash: '9q5f2c9d',
    centerLat: 34.1825,
    centerLng: -118.311,
    customName: 'BURGERY Brew 🍔 Land',
    description: 'One of the first in bnb scribble spot',
    ownerUsername: 'bigdog',
    sculptureCount: 1,
    sculptureTitles: ['BURGERY Brew 🍔']
  }
];

describe('Google Maps APIs + Virtual Land Search', () => {
  test('searchLocations uses Google Places API (New) with X-Goog-Api-Key + locationBias and merges Virtual Lands first', async () => {
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('places:searchText')) {
        return {
          ok: true,
          json: async () => ({
            places: [
              {
                id: 'ChIJ_BURGERY_123',
                displayName: { text: 'Burgery Brew Pub' },
                shortFormattedAddress: '123 Main St, Burbank',
                formattedAddress: '123 Main St, Burbank, CA 91502, USA',
                location: { latitude: 34.1815, longitude: -118.3082 },
                types: ['restaurant', 'point_of_interest', 'establishment'],
                primaryType: 'restaurant',
                viewport: {
                  low: { latitude: 34.1801, longitude: -118.3095 },
                  high: { latitude: 34.1828, longitude: -118.3069 }
                }
              }
            ]
          })
        };
      }
      if (String(url).includes('places:autocomplete')) {
        return {
          ok: true,
          json: async () => ({ suggestions: [] })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    const out = await searchLocations({
      query: 'Burgery',
      lat: 34.181,
      lng: -118.31,
      limit: 6,
      googleMapsApiKey: 'AIzaTestFakeKey123456',
      lands: SAMPLE_LANDS,
      fetchImpl: fakeFetch
    });

    assert.equal(out.provider, 'google+lands');
    assert.ok(out.results.length >= 2);
    // Virtual Land result appears cleanly at the top
    const landHit = out.results[0];
    assert.equal(landHit.isVirtualLand, true);
    assert.equal(landHit.category, 'land');
    assert.equal(landHit.parcelId, 'GLAND-9Q5F2C9D');
    assert.equal(landHit.ownerUsername, 'bigdog');

    // Google Places result follows with viewport & category
    const gHit = out.results.find((r) => r.source === 'google-places');
    assert.ok(gHit, 'Expected Google Places result');
    assert.equal(gHit.category, 'business');
    assert.equal(gHit.placeId, 'ChIJ_BURGERY_123');
    assert.ok(gHit.viewport && gHit.viewport.swLat === 34.1801 && gHit.viewport.neLng === -118.3069);

    // Verify proper Google Places API (New) POST headers & body
    const textCall = calls.find((c) => c.url.includes('places:searchText'));
    assert.ok(textCall);
    assert.equal(textCall.init.method, 'POST');
    assert.equal(textCall.init.headers['X-Goog-Api-Key'], 'AIzaTestFakeKey123456');
    assert.ok(String(textCall.init.headers['X-Goog-FieldMask']).includes('places.location'));
    const bodyObj = JSON.parse(textCall.init.body);
    assert.equal(bodyObj.textQuery, 'Burgery');
    assert.equal(bodyObj.locationBias.circle.center.latitude, 34.181);
  });

  test('Google Places Autocomplete fallback returns resolvable placeId and resolveGooglePlaceDetails fetches coordinates', async () => {
    const fakeFetch = async (url) => {
      const s = String(url);
      if (s.includes('places:searchText')) {
        return { ok: true, json: async () => ({ places: [] }) };
      }
      if (s.includes('places:autocomplete')) {
        return {
          ok: true,
          json: async () => ({
            suggestions: [
              {
                placePrediction: {
                  placeId: 'ChIJ_AUTOCOMPLETE_777',
                  structuredFormat: {
                    mainText: { text: 'Griffith Observatory' },
                    secondaryText: { text: '2800 E Observatory Rd, Los Angeles, CA' }
                  },
                  types: ['tourist_attraction', 'landmark']
                }
              }
            ]
          })
        };
      }
      if (s.includes('/v1/places/ChIJ_AUTOCOMPLETE_777')) {
        return {
          ok: true,
          json: async () => ({
            id: 'ChIJ_AUTOCOMPLETE_777',
            displayName: { text: 'Griffith Observatory' },
            shortFormattedAddress: '2800 E Observatory Rd, Los Angeles',
            location: { latitude: 34.118434, longitude: -118.300393 },
            types: ['tourist_attraction', 'museum'],
            primaryType: 'tourist_attraction'
          })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    const searchOut = await searchLocations({
      query: 'Griffith Obs',
      googleMapsApiKey: 'AIzaTestFakeKey123456',
      fetchImpl: fakeFetch
    });

    assert.equal(searchOut.provider, 'google');
    assert.equal(searchOut.results.length, 1);
    assert.equal(searchOut.results[0].requiresResolve, true);
    assert.equal(searchOut.results[0].placeId, 'ChIJ_AUTOCOMPLETE_777');
    assert.equal(searchOut.results[0].category, 'landmark');

    const details = await resolveGooglePlaceDetails({
      placeId: 'ChIJ_AUTOCOMPLETE_777',
      googleMapsApiKey: 'AIzaTestFakeKey123456',
      fetchImpl: fakeFetch
    });
    assert.equal(details.result.label, 'Griffith Observatory');
    assert.equal(details.result.lat, 34.118434);
    assert.equal(details.result.lng, -118.300393);
    assert.ok(details.result.parcelId.startsWith('GLAND-'));
  });

  test('searchLocations falls back cleanly when Google key is unset or upstream Google fails', async () => {
    const fakeFetch = async (url) => {
      const s = String(url);
      if (s.includes('googleapis.com')) {
        return { ok: false, status: 403, json: async () => ({ error: 'denied' }) };
      }
      if (s.includes('geocode.arcgis.com')) {
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                address: 'Market St & 5th St, San Francisco, CA',
                location: { x: -122.408, y: 37.784 },
                score: 94,
                attributes: {
                  Match_addr: 'Market St & 5th St, San Francisco, CA',
                  Addr_type: 'StreetInt',
                  City: 'San Francisco',
                  Region: 'CA'
                }
              }
            ]
          })
        };
      }
      return { ok: true, json: async () => ({ features: [] }) };
    };

    const out = await searchLocations({
      query: 'Market & 5th',
      lat: 37.78,
      lng: -122.41,
      googleMapsApiKey: 'AIzaDeniedKey',
      fetchImpl: fakeFetch
    });

    assert.equal(out.provider, 'fallback');
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].category, 'intersection');
    assert.equal(out.results[0].lat, 37.784);
  });

  test('reverseGeocodeLocation prefers Google Geocoding API when key is configured', async () => {
    const fakeFetch = async (url) => {
      if (String(url).includes('maps.googleapis.com/maps/api/geocode/json')) {
        return {
          ok: true,
          json: async () => ({
            status: 'OK',
            results: [
              {
                formatted_address: '300 E Palm Ave, Burbank, CA 91502, USA',
                types: ['street_address'],
                address_components: [
                  { short_name: '300', long_name: '300', types: ['street_number'] },
                  { short_name: 'E Palm Ave', long_name: 'East Palm Avenue', types: ['route'] },
                  { long_name: 'Downtown Burbank', types: ['neighborhood'] },
                  { long_name: 'Burbank', types: ['locality'] },
                  { short_name: 'CA', types: ['administrative_area_level_1'] },
                  { short_name: 'US', types: ['country'] }
                ]
              }
            ]
          })
        };
      }
      throw new Error('Should not call fallback when Google reverse geocode succeeds');
    };

    const rev = await reverseGeocodeLocation({
      lat: 34.1808,
      lng: -118.309,
      googleMapsApiKey: 'AIzaTestFakeKey123456',
      fetchImpl: fakeFetch
    });
    assert.equal(rev.street, '300 E Palm Ave');
    assert.equal(rev.neighborhood, 'Downtown Burbank');
    assert.equal(rev.city, 'Burbank');
    assert.equal(rev.region, 'CA');
    assert.equal(rev.country, 'US');
    assert.equal(rev.envTier, 'dense_urban');
  });

  test('Virtual Land search matches name, description, @owner, sculpture title, and parcel ID without leaking private fields', () => {
    const byDesc = searchVirtualLandsList(SAMPLE_LANDS, { query: 'Cartoon Network' });
    assert.equal(byDesc.length, 1);
    assert.equal(byDesc[0].parcelId, 'GLAND-9Q5F2A1B');
    assert.equal(byDesc[0].distanceMeters, null, 'Omitted lat/lng bias must not compute distance from (0,0)');
    const serialized = JSON.stringify(byDesc[0]);
    assert.ok(!serialized.includes('private@example.com'), 'Must never leak owner email');
    assert.ok(!serialized.includes('google-secret-sub-123'), 'Must never leak internal ownerSub');

    const byOwner = searchVirtualLandsList(SAMPLE_LANDS, { query: '@sebuh' });
    assert.equal(byOwner.length, 1);
    assert.equal(byOwner[0].parcelId, 'GLAND-9Q5F2A1B');

    const byArt = searchVirtualLandsList(SAMPLE_LANDS, { query: 'Spiraling out' });
    assert.equal(byArt.length, 1);
    assert.ok(byArt[0].subtitle.includes('Spiraling out'));

    // Client helpers
    const localHits = matchVirtualLandsLocally(SAMPLE_LANDS, {
      query: 'Infsol',
      bias: { lat: 34.181, lng: -118.31 }
    });
    assert.equal(localHits.length, 1);
    assert.equal(localHits[0].isVirtualLand, true);

    const merged = mergeLandAndLocationResults(localHits, [
      { id: 'land-GLAND-9Q5F2A1B', parcelId: 'GLAND-9Q5F2A1B', isVirtualLand: true, category: 'land' },
      { id: 'gplace-1', label: 'Burbank City Hall', category: 'landmark', lat: 34.18, lng: -118.3 }
    ]);
    assert.equal(merged.length, 2, 'Duplicate Virtual Land parcelId must be deduplicated cleanly');
    assert.equal(merged[0].parcelId, 'GLAND-9Q5F2A1B');
    assert.equal(merged[1].id, 'gplace-1');

    assert.equal(matchesLandFilterQuery(SAMPLE_LANDS[0], 'cartoon @sebuh'), true);
    assert.equal(matchesLandFilterQuery(SAMPLE_LANDS[0], 'nonexistent'), false);
    assert.equal(
      matchesSculptureFilterQuery({ title: 'Spiraling out', creatorUsername: 'sebuh' }, 'sebuh', 'Infsol'),
      true
    );
    assert.equal(resolveZoomForSearchCategory('city'), 12.6);
    assert.equal(resolveZoomForSearchCategory('business'), 17.8);
  });

  test('resolves creator @username from /api/lands stewardUsername & firstClaimantUsername, respects AI privacy, and backfills during merge', () => {
    const apiLandsShape = [
      {
        parcelId: 'GLAND-9R1652XX',
        centerLat: 39.730512,
        centerLng: -121.838988,
        displayName: 'New button Land',
        sculptureCount: 2,
        stewardUsername: 'bigdog',
        stewardName: '@bigdog',
        firstClaimantUsername: 'bigdog',
        collaboratorUsername: 'bigdog',
        isAiPlaced: false,
        showAgentName: false,
        agentName: ''
      },
      {
        parcelId: 'GLAND-DR5REGW3',
        centerLat: 40.712843,
        centerLng: -74.006138,
        customName: 'NEW YORK PINECONE',
        displayName: 'NEW YORK PINECONE',
        sculptureCount: 0,
        firstClaimantUsername: 'keepitsimp',
        firstClaimantName: '@keepitsimp',
        isAiPlaced: false
      },
      {
        parcelId: 'GLAND-AI000001',
        centerLat: 37.7749,
        centerLng: -122.4194,
        customName: 'New Cyber Plaza',
        sculptureCount: 1,
        collaboratorUsername: 'maximus',
        isAiPlaced: true,
        showAgentName: false,
        agentName: 'SecretBot99'
      },
      {
        parcelId: 'GLAND-AI000002',
        centerLat: 37.7751,
        centerLng: -122.419,
        customName: 'New Open Plaza',
        sculptureCount: 1,
        collaboratorUsername: 'maximus',
        isAiPlaced: true,
        showAgentName: true,
        agentName: 'GrokBuilder'
      }
    ];

    const hits = matchVirtualLandsLocally(apiLandsShape, { query: 'new', limit: 6 });
    assert.equal(hits.length, 4);

    const btnLand = hits.find((h) => h.parcelId === 'GLAND-9R1652XX');
    assert.equal(btnLand.ownerUsername, 'bigdog');
    assert.equal(btnLand.creatorHandle, '@bigdog');
    assert.ok(btnLand.subtitle.startsWith('@bigdog · 2 arts · GLAND-9R1652XX'));
    assert.equal(
      formatSearchItemMetaSubtitle(btnLand.subtitle, btnLand.creatorHandle),
      '2 arts · GLAND-9R1652XX'
    );

    const nyLand = hits.find((h) => h.parcelId === 'GLAND-DR5REGW3');
    assert.equal(nyLand.ownerUsername, 'keepitsimp');
    assert.equal(nyLand.creatorHandle, '@keepitsimp');
    assert.ok(nyLand.subtitle.startsWith('@keepitsimp · Land · GLAND-DR5REGW3'));

    // AI-placed land hides agentName by default and shows primary human @handle
    const hiddenAi = hits.find((h) => h.parcelId === 'GLAND-AI000001');
    assert.equal(hiddenAi.isAiPlaced, true);
    assert.equal(hiddenAi.creatorHandle, '@maximus');
    assert.equal(hiddenAi.agentName, '');
    assert.equal(hiddenAi.subtitle.includes('SecretBot99'), false);
    assert.equal(
      matchVirtualLandsLocally(apiLandsShape, { query: 'SecretBot99' }).length,
      0,
      'Hidden AI agent name must not leak through local search matching'
    );

    // AI-placed land with showAgentName=true displays the opted-in agent name
    const openAi = hits.find((h) => h.parcelId === 'GLAND-AI000002');
    assert.equal(openAi.isAiPlaced, true);
    assert.equal(openAi.showAgentName, true);
    assert.equal(openAi.creatorHandle, 'GrokBuilder');

    // Searching by @handle finds lands even without ownerUsername field
    assert.equal(matchVirtualLandsLocally(apiLandsShape, { query: '@bigdog' })[0]?.parcelId, 'GLAND-9R1652XX');
    assert.equal(matchVirtualLandsLocally(apiLandsShape, { query: 'keepitsimp' })[0]?.parcelId, 'GLAND-DR5REGW3');
    assert.equal(matchesLandFilterQuery(apiLandsShape[0], '@bigdog'), true);
    assert.equal(matchesLandFilterQuery(apiLandsShape[1], 'keepitsimp'), true);
    assert.equal(matchesLandFilterQuery(apiLandsShape[2], 'SecretBot99'), false);

    // Never leaks email addresses or raw Gmail avatar URLs
    const leaked = resolveLandCreatorInfo({
      ownerUsername: 'alice@example.com',
      stewardAvatar: 'https://lh3.googleusercontent.com/a/secret-photo'
    });
    assert.equal(leaked.displayHandle, '');
    assert.equal(leaked.avatarImage, '');

    // Backend searchVirtualLandsList also handles stewardUsername & firstClaimantUsername
    const backendHits = searchVirtualLandsList(apiLandsShape.slice(0, 2), { query: 'pinecone' });
    assert.equal(backendHits.length, 1);
    assert.equal(backendHits[0].ownerUsername, 'keepitsimp');
    assert.ok(backendHits[0].subtitle.includes('@keepitsimp'));

    // mergeLandAndLocationResults backfills ownerUsername/creatorHandle when local entry lacked it
    const merged = mergeLandAndLocationResults(
      [
        {
          id: 'land-GLAND-DR5REGW3',
          parcelId: 'GLAND-DR5REGW3',
          isVirtualLand: true,
          category: 'land',
          label: 'NEW YORK PINECONE',
          subtitle: 'Land · GLAND-DR5REGW3',
          ownerUsername: ''
        }
      ],
      [
        {
          id: 'land-GLAND-DR5REGW3',
          parcelId: 'GLAND-DR5REGW3',
          isVirtualLand: true,
          category: 'land',
          label: 'NEW YORK PINECONE',
          subtitle: '@keepitsimp · Virtual Land · GLAND-DR5REGW3',
          ownerUsername: 'keepitsimp'
        }
      ]
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].ownerUsername, 'keepitsimp');
    assert.equal(merged[0].creatorHandle, '@keepitsimp');
    assert.equal(merged[0].subtitle, '@keepitsimp · Land · GLAND-DR5REGW3');
  });

  test('matches individual 3D artworks with creator @username, inherits parcel coords, respects AI privacy, and interleaves in merge', () => {
    const parcels = [
      {
        parcelId: 'GLAND-9R1652XX',
        centerLat: 39.730512,
        centerLng: -121.838988,
        displayName: 'New button Land',
        stewardUsername: 'bigdog',
        sculptureCount: 2
      }
    ];
    const sculptures = [
      {
        id: 'sc-1',
        title: 'New button',
        parcelId: 'GLAND-9R1652XX',
        creatorUsername: 'bigdog',
        creatorAvatar: 'https://spray.land/avatars/bigdog.png',
        hidden: false
      },
      {
        id: 'sc-hidden',
        title: 'New secret hidden',
        parcelId: 'GLAND-9R1652XX',
        creatorUsername: 'bigdog',
        hidden: true
      },
      {
        id: 'sc-ai-private',
        title: 'New Neon Fox',
        parcelId: 'GLAND-9R1652XX',
        collaboratorUsername: 'maximus',
        isAiPlaced: true,
        showAgentName: false,
        agentName: 'HiddenBotX',
        hidden: false
      },
      {
        id: 'sc-ai-public',
        title: 'New Crystal Owl',
        parcelId: 'GLAND-9R1652XX',
        collaboratorUsername: 'maximus',
        isAiPlaced: true,
        showAgentName: true,
        agentName: 'VoxelArtist',
        hidden: false
      }
    ];

    const artHits = matchSculpturesLocally(sculptures, { query: 'new', parcels, limit: 5 });
    assert.equal(artHits.length, 3, 'Hidden sculptures must be excluded');

    const btnArt = artHits.find((a) => a.sculptureId === 'sc-1');
    assert.equal(btnArt.isSculpture, true);
    assert.equal(btnArt.category, 'art');
    assert.equal(btnArt.creatorHandle, '@bigdog');
    assert.equal(btnArt.lat, 39.730512, 'Should inherit parent parcel coordinates when sculpture lacks lat/lng');
    assert.ok(btnArt.subtitle.includes('@bigdog'));
    assert.ok(btnArt.subtitle.includes('on New button Land'));

    // Private AI agent name stays hidden in both display and search query matching
    const privAi = artHits.find((a) => a.sculptureId === 'sc-ai-private');
    assert.equal(privAi.creatorHandle, '@maximus');
    assert.equal(privAi.isAiPlaced, true);
    assert.equal(privAi.subtitle.includes('HiddenBotX'), false);
    assert.equal(matchSculpturesLocally(sculptures, { query: 'HiddenBotX', parcels }).length, 0);

    // Opted-in AI agent displays cleanly
    const pubAi = artHits.find((a) => a.sculptureId === 'sc-ai-public');
    assert.equal(pubAi.creatorHandle, 'VoxelArtist');

    // Creator @handle search returns their sculptures
    assert.equal(matchSculpturesLocally(sculptures, { query: '@bigdog', parcels })[0]?.sculptureId, 'sc-1');

    // Rejects emails & raw Gmail avatars on sculptures
    const bad = resolveSculptureCreatorInfo({
      creatorUsername: 'bob@gmail.com',
      creatorAvatar: 'https://lh3.googleusercontent.com/a/private'
    });
    assert.equal(bad.displayHandle, '');
    assert.equal(bad.avatarImage, '');

    // Merges Lands + Artworks + Places and deduplicates artworks while backfilling creator
    const landHits = matchVirtualLandsLocally(parcels, { query: 'new', sculptures });
    const merged = mergeLandAndLocationResults(
      landHits,
      [
        { id: 'art-sc-1', sculptureId: 'sc-1', category: 'art', isSculpture: true, label: 'New button', creatorUsername: 'bigdog' },
        { id: 'place-1', label: 'New Orleans', category: 'city', lat: 29.95, lng: -90.07 }
      ],
      8,
      [{ ...btnArt, creatorUsername: '', ownerUsername: '', creatorHandle: '', sculpture: { id: 'sc-1', title: 'New button' }, subtitle: 'on New button Land' }]
    );
    const mergedArt = merged.filter((m) => m.isSculpture);
    assert.equal(mergedArt.length, 1);
    assert.equal(mergedArt[0].creatorHandle, '@bigdog');
    assert.ok(merged.some((m) => m.isVirtualLand));
    assert.ok(merged.some((m) => m.id === 'place-1'));
  });

  test('GitHub Actions workflows never reference secrets.* inside if: expressions', () => {
    const wfDir = path.join(REPO_ROOT, '.github/workflows');
    const files = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/i.test(f));
    assert.ok(files.length > 0);
    for (const file of files) {
      const lines = fs.readFileSync(path.join(wfDir, file), 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/^\s*#/.test(line)) return;
        assert.equal(
          /^\s*if\s*:.*\bsecrets\./.test(line),
          false,
          `${file}:${idx + 1} references secrets.* inside an if: expression (GitHub Actions rejects this with jobs=0)`
        );
      });
    }
  });
});
