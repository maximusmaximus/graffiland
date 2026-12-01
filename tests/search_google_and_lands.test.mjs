import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveGooglePlaceDetails,
  reverseGeocodeLocation,
  searchLocations,
  searchVirtualLandsList
} from '../shared/geocodeService.mjs';
import {
  matchesLandFilterQuery,
  matchesSculptureFilterQuery,
  matchVirtualLandsLocally,
  mergeLandAndLocationResults,
  resolveZoomForSearchCategory
} from '../client/src/utils/landSearchHelpers.js';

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
});
