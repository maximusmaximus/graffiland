/**
 * RFC 9421 HTTP Message Signatures verification for Web Bot Auth
 * (draft-meunier-web-bot-auth-architecture + draft-meunier-http-message-signatures-directory).
 *
 * Verifies Ed25519 signatures against the signing agent's JWKS published at
 * `<Signature-Agent origin>/.well-known/http-message-signatures-directory`, with a short
 * KV (and per-isolate memory) cache so repeat requests from the same agent stay cheap.
 */

export const WEB_BOT_AUTH_DIRECTORY_PATH = '/.well-known/http-message-signatures-directory';
export const WEB_BOT_AUTH_DIRECTORY_MEDIA_TYPE =
  'application/http-message-signatures-directory+json';
export const WEB_BOT_AUTH_JWKS_TTL_SEC = 300;
const NEGATIVE_CACHE_TTL_SEC = 60;
const MAX_DIRECTORY_BYTES = 64 * 1024;
const DIRECTORY_FETCH_TIMEOUT_MS = 3000;
const MAX_CLOCK_SKEW_SEC = 60;
const MAX_SIGNATURE_AGE_SEC = 300;
const MAX_SIGNATURE_VALIDITY_SEC = 24 * 60 * 60;

const memoryCache = new Map();

function headerGetter(headers) {
  return (name) => {
    if (!headers) return '';
    if (typeof headers.get === 'function') return String(headers.get(name) || '').trim();
    const lower = name.toLowerCase();
    let raw = headers[name] ?? headers[lower];
    if (raw === undefined) {
      const hit = Object.keys(headers).find((k) => k.toLowerCase() === lower);
      raw = hit ? headers[hit] : undefined;
    }
    return String(Array.isArray(raw) ? raw.join(', ') : raw || '').trim();
  };
}

/** Splits a structured-field list/dictionary on top-level commas (ignores commas in strings, parens, byte sequences). */
function splitTopLevel(input, sep = ',') {
  const out = [];
  let depth = 0;
  let inStr = false;
  let inBytes = false;
  let cur = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\' && i + 1 < input.length) {
        cur += input[i + 1];
        i += 1;
      } else if (ch === '"') inStr = false;
      continue;
    }
    if (inBytes) {
      cur += ch;
      if (ch === ':') inBytes = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === ':' && depth === 0 && /=\s*$/.test(cur)) inBytes = true;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function unquote(value) {
  const v = String(value || '').trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return v;
}

/** Parses an RFC 8941 dictionary into { key: rawMemberValue }. */
export function parseStructuredDictionary(input) {
  const dict = {};
  for (const member of splitTopLevel(String(input || ''))) {
    const eq = member.indexOf('=');
    if (eq <= 0) continue;
    const key = member.slice(0, eq).trim().toLowerCase();
    if (!/^[a-z*][a-z0-9_.*-]*$/.test(key)) continue;
    dict[key] = member.slice(eq + 1).trim();
  }
  return dict;
}

/**
 * Parses one Signature-Input member value: `("@authority" "signature-agent");created=1;keyid="x";tag="web-bot-auth"`.
 */
export function parseSignatureParams(rawValue) {
  const raw = String(rawValue || '').trim();
  const m = raw.match(/^\(([^)]*)\)(.*)$/);
  if (!m) return null;
  const components = (
    m[1].match(/"(?:[^"\\]|\\.)*"(?:;[a-z0-9*_.-]+(?:=(?:"(?:[^"\\]|\\.)*"|[^;\s"]+))?)*/gi) || []
  ).map((item) => {
    const [name, ...params] = item.split(';');
    return { name: unquote(name).toLowerCase(), params: params.map((p) => p.trim()) };
  });
  const params = {};
  for (const seg of splitTopLevel(m[2], ';')) {
    if (!seg) continue;
    const eq = seg.indexOf('=');
    const key = (eq === -1 ? seg : seg.slice(0, eq)).trim().toLowerCase();
    if (!key) continue;
    const val = eq === -1 ? true : seg.slice(eq + 1).trim();
    if (val === true) params[key] = true;
    else if (/^-?\d+$/.test(val)) params[key] = Number(val);
    else params[key] = unquote(val);
  }
  return { raw, components, params };
}

function decodeBase64(b64) {
  const clean = String(b64 || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/\s+/g, '');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function encodeBase64Url(bytes) {
  let bin = '';
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 7638 JWK SHA-256 thumbprint for an OKP (Ed25519) key — the Web Bot Auth `keyid`. */
export async function jwkThumbprint(jwk) {
  const canonical = `{"crv":"${jwk.crv}","kty":"${jwk.kty}","x":"${jwk.x}"}`;
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical)
  );
  return encodeBase64Url(digest);
}

/**
 * Normalizes a Signature-Agent value to the HTTPS directory URL, rejecting anything that could
 * be used for SSRF (non-https, IP literals, localhost, internal suffixes, credentials, odd ports).
 */
export function resolveSignatureAgentDirectory(agentValue) {
  let url;
  try {
    url = new URL(unquote(agentValue));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  const host = url.hostname.toLowerCase();
  if (
    !host.includes('.') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^[\d.]+$/.test(host) ||
    host.includes(':') ||
    host.startsWith('[')
  ) {
    return null;
  }
  const path =
    url.pathname === WEB_BOT_AUTH_DIRECTORY_PATH ? url.pathname : WEB_BOT_AUTH_DIRECTORY_PATH;
  return { origin: url.origin, directoryUrl: `${url.origin}${path}` };
}

/**
 * Lightweight, synchronous header inspection (no network). Safe on malformed input.
 */
export function inspectWebBotAuthHeaders(headers) {
  const get = headerGetter(headers);
  const signatureAgentRaw = get('Signature-Agent');
  const signatureInput = get('Signature-Input');
  const signature = get('Signature');
  const present = Boolean(signatureAgentRaw || (signatureInput && signature));
  const inputs = parseStructuredDictionary(signatureInput);
  const sigs = parseStructuredDictionary(signature);
  let label = '';
  let parsed = null;
  for (const [key, value] of Object.entries(inputs)) {
    const p = parseSignatureParams(value);
    if (!p) continue;
    if (!label || p.params.tag === 'web-bot-auth') {
      label = key;
      parsed = p;
      if (p.params.tag === 'web-bot-auth') break;
    }
  }
  let agent = '';
  if (signatureAgentRaw) {
    const agentDict = parseStructuredDictionary(signatureAgentRaw);
    if (label && agentDict[label]) agent = unquote(agentDict[label]);
    else agent = unquote(signatureAgentRaw);
  }
  return {
    present,
    agent,
    label,
    keyid: parsed?.params?.keyid ? String(parsed.params.keyid) : '',
    alg: parsed?.params?.alg ? String(parsed.params.alg) : '',
    created: Number.isFinite(parsed?.params?.created) ? parsed.params.created : null,
    expires: Number.isFinite(parsed?.params?.expires) ? parsed.params.expires : null,
    components: parsed ? parsed.components.map((c) => c.name) : [],
    hasSignature: Boolean(signature),
    hasInput: Boolean(signatureInput),
    hasSignatureForLabel: Boolean(label && sigs[label]),
    isWebBotAuthTag:
      parsed?.params?.tag === 'web-bot-auth' || /tag="web-bot-auth"/i.test(signatureInput)
  };
}

function componentValue(name, { url, method, get }) {
  switch (name) {
    case '@method':
      return String(method || 'GET').toUpperCase();
    case '@authority': {
      const defaultPort =
        (url.protocol === 'https:' && url.port === '443') ||
        (url.protocol === 'http:' && url.port === '80');
      return (defaultPort || !url.port ? url.hostname : url.host).toLowerCase();
    }
    case '@scheme':
      return url.protocol.replace(/:$/, '').toLowerCase();
    case '@target-uri':
      return url.href;
    case '@path':
      return url.pathname || '/';
    case '@query':
      return url.search ? url.search : '?';
    case '@request-target':
      return `${url.pathname || '/'}${url.search}`;
    default: {
      if (name.startsWith('@')) return null;
      const v = get(name);
      return v === '' && !hasHeader(get, name) ? null : v.replace(/\s*\r?\n\s*/g, ' ').trim();
    }
  }
}

function hasHeader(get, name) {
  return get(name) !== '';
}

/** Builds the RFC 9421 §2.5 signature base for the given covered components. */
export function buildSignatureBase({ url, method, headers, parsedParams }) {
  const get = headerGetter(headers);
  const lines = [];
  for (const comp of parsedParams.components) {
    if (comp.params.length) return null; // component parameters (sf, key, req, bs) unsupported
    const value = componentValue(comp.name, { url, method, get });
    if (value === null) return null;
    lines.push(`"${comp.name}": ${value}`);
  }
  lines.push(`"@signature-params": ${parsedParams.raw}`);
  return lines.join('\n');
}

async function readCache(kv, key) {
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > Date.now()) return mem.value;
  if (mem) memoryCache.delete(key);
  if (kv && typeof kv.get === 'function') {
    try {
      const raw = await kv.get(key);
      if (raw) {
        const value = JSON.parse(raw);
        memoryCache.set(key, { value, expiresAt: Date.now() + 60 * 1000 });
        return value;
      }
    } catch {
      // cache miss on KV errors
    }
  }
  return undefined;
}

async function writeCache(kv, key, value, ttlSec) {
  memoryCache.set(key, { value, expiresAt: Date.now() + Math.min(ttlSec, 60) * 1000 });
  if (kv && typeof kv.put === 'function') {
    try {
      await kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSec) });
    } catch {
      // best-effort cache
    }
  }
}

/** Test hook: clears the per-isolate directory cache. */
export function clearWebBotAuthCache() {
  memoryCache.clear();
}

/**
 * Fetches (or reads from cache) the Ed25519 public keys an agent publishes in its directory.
 * Returns an array of `{ kid, jwk }` (kid = RFC 7638 thumbprint).
 */
export async function fetchSignatureAgentKeys(
  directoryUrl,
  { kv, fetchImpl = globalThis.fetch } = {}
) {
  const cacheKey = `wba:jwks:${directoryUrl}`;
  const cached = await readCache(kv, cacheKey);
  if (cached !== undefined) return cached;

  let keys = [];
  try {
    const res = await fetchImpl(directoryUrl, {
      method: 'GET',
      headers: {
        Accept: `${WEB_BOT_AUTH_DIRECTORY_MEDIA_TYPE}, application/jwk-set+json;q=0.9, application/json;q=0.8`
      },
      redirect: 'manual',
      signal:
        typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(DIRECTORY_FETCH_TIMEOUT_MS)
          : undefined
    });
    if (res && res.ok) {
      const declared = Number(res.headers?.get?.('content-length') || 0);
      if (!declared || declared <= MAX_DIRECTORY_BYTES) {
        const text = await res.text();
        if (text.length <= MAX_DIRECTORY_BYTES) {
          const doc = JSON.parse(text);
          const list = Array.isArray(doc?.keys) ? doc.keys : [];
          for (const jwk of list.slice(0, 20)) {
            if (jwk?.kty !== 'OKP' || jwk?.crv !== 'Ed25519' || typeof jwk?.x !== 'string')
              continue;
            const nowSec = Math.floor(Date.now() / 1000);
            if (Number.isFinite(jwk.nbf) && jwk.nbf > nowSec + MAX_CLOCK_SKEW_SEC) continue;
            if (Number.isFinite(jwk.exp) && jwk.exp < nowSec) continue;
            keys.push({
              kid: await jwkThumbprint(jwk),
              jwk: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }
            });
          }
        }
      }
    }
  } catch {
    keys = [];
  }
  await writeCache(
    kv,
    cacheKey,
    keys,
    keys.length ? WEB_BOT_AUTH_JWKS_TTL_SEC : NEGATIVE_CACHE_TTL_SEC
  );
  return keys;
}

async function verifyEd25519(jwk, signatureBytes, data) {
  const subtle = globalThis.crypto.subtle;
  let key;
  try {
    key = await subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['verify']);
    return await subtle.verify({ name: 'Ed25519' }, key, signatureBytes, data);
  } catch {
    // Older Workers runtimes expose Ed25519 as NODE-ED25519
    key = await subtle.importKey(
      'jwk',
      jwk,
      { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' },
      false,
      ['verify']
    );
    return subtle.verify({ name: 'NODE-ED25519' }, key, signatureBytes, data);
  }
}

/**
 * Full RFC 9421 Web Bot Auth verification.
 * @param {{ url: string|URL, method?: string, headers: any }} req
 * @param {{ kv?: any, fetchImpl?: Function, nowSec?: number }} [opts]
 * @returns {Promise<{ present: boolean, verified: boolean, agent: string, agentOrigin?: string, keyid?: string, reason: string }>}
 */
export async function verifyWebBotAuthRequest(
  req,
  { kv, fetchImpl = globalThis.fetch, nowSec } = {}
) {
  const info = inspectWebBotAuthHeaders(req?.headers);
  const fail = (reason) => ({
    present: info.present,
    verified: false,
    agent: info.agent,
    keyid: info.keyid,
    reason
  });
  if (!info.present) return fail('absent');
  if (!info.hasInput || !info.hasSignature || !info.label || !info.hasSignatureForLabel)
    return fail('missing_signature');
  if (!info.isWebBotAuthTag) return fail('missing_web_bot_auth_tag');
  if (!info.agent) return fail('missing_signature_agent');
  if (info.alg && info.alg.toLowerCase() !== 'ed25519') return fail('unsupported_alg');
  if (!info.keyid) return fail('missing_keyid');

  const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(info.created)) return fail('missing_created');
  if (info.created > now + MAX_CLOCK_SKEW_SEC) return fail('created_in_future');
  if (Number.isFinite(info.expires)) {
    if (info.expires <= now) return fail('expired');
    if (info.expires - info.created > MAX_SIGNATURE_VALIDITY_SEC) return fail('validity_too_long');
  } else if (now - info.created > MAX_SIGNATURE_AGE_SEC) {
    return fail('stale');
  }
  if (!info.components.includes('@authority') && !info.components.includes('@target-uri')) {
    return fail('authority_not_covered');
  }
  if (!info.components.includes('signature-agent')) return fail('signature_agent_not_covered');

  const dir = resolveSignatureAgentDirectory(info.agent);
  if (!dir) return fail('invalid_signature_agent');

  const get = headerGetter(req.headers);
  const inputs = parseStructuredDictionary(get('Signature-Input'));
  const parsedParams = parseSignatureParams(inputs[info.label]);
  const sigMember = parseStructuredDictionary(get('Signature'))[info.label] || '';
  const sigMatch = sigMember.match(/^:([A-Za-z0-9+/=_-]+):$/);
  if (!parsedParams || !sigMatch) return fail('malformed_signature');

  let url;
  try {
    url = req.url instanceof URL ? req.url : new URL(String(req.url));
  } catch {
    return fail('invalid_url');
  }
  const base = buildSignatureBase({ url, method: req.method, headers: req.headers, parsedParams });
  if (!base) return fail('unsupported_component');

  const keys = await fetchSignatureAgentKeys(dir.directoryUrl, { kv, fetchImpl });
  const match = keys.find((k) => k.kid === info.keyid);
  if (!match) return fail(keys.length ? 'unknown_keyid' : 'directory_unavailable');

  let ok = false;
  try {
    ok = await verifyEd25519(match.jwk, decodeBase64(sigMatch[1]), new TextEncoder().encode(base));
  } catch {
    ok = false;
  }
  if (!ok) return fail('bad_signature');
  return {
    present: true,
    verified: true,
    agent: info.agent,
    agentOrigin: dir.origin,
    keyid: info.keyid,
    reason: 'verified'
  };
}

/**
 * Read rate-limit policy: verified signed agents are keyed by their agent origin and get a higher ceiling.
 */
export function webBotAuthRateLimit(verdict, { key, maxRequests, verifiedMultiplier = 3 }) {
  if (verdict?.verified && verdict.agentOrigin) {
    return {
      key: `wba:${verdict.agentOrigin}`,
      maxRequests: Math.ceil(maxRequests * verifiedMultiplier),
      verified: true
    };
  }
  return { key, maxRequests, verified: false };
}
