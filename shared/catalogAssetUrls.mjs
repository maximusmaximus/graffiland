// @ts-check
/**
 * Pure, zero-dependency catalog asset URL mirror helpers shared by browser,
 * Node Express, and Cloudflare Workers.
 *
 * Maps `cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>` to its equivalent
 * `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>` mirror (and vice versa)
 * so GitHub repos exceeding jsDelivr's hard 50 MB package cap (e.g., xeroemoji 340 MB,
 * kenney 133 MB, quaternius 165 MB, khronos 1.8 GB, babylon 3.1 GB, nasa 5.1 GB)
 * never fail with HTTP 403 on uncached files.
 */

/**
 * Maps a jsDelivr GitHub URL (`https://cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>` or
 * `fastly.jsdelivr.net` / `gcore.jsdelivr.net`) to the equivalent `raw.githubusercontent.com`
 * URL so repos exceeding jsDelivr's 50 MB cap seamlessly fall back on HTTP 403/429/5xx.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function resolveJsDelivrGithubFallbackUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  const match = s.match(
    /^https:\/\/(?:cdn|fastly|gcore)\.jsdelivr\.net\/gh\/([^/@?#]+)\/([^/@?#]+)(?:@([^/?#]+))?\/([^?#]+)(?:[?#].*)?$/i
  );
  if (!match) return '';
  const owner = match[1];
  const repo = match[2];
  const ref = match[3] || 'main';
  const relPath = match[4];
  return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${relPath}`;
}

/**
 * Reverse mapping from `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>` to
 * `https://cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>` for secondary fallback.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function resolveGithubRawToJsDelivrUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  const match = s.match(
    /^https:\/\/raw\.githubusercontent\.com\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/([^?#]+)(?:[?#].*)?$/i
  );
  if (!match) return '';
  const [, owner, repo, ref, relPath] = match;
  return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${relPath}`;
}

/**
 * Returns a deduplicated ordered list of fetch candidate URLs for a catalog asset URL,
 * automatically pairing `cdn.jsdelivr.net/gh/...` with its `raw.githubusercontent.com` mirror
 * (and vice versa) so jsDelivr's 50 MB GitHub repo limit or transient edge errors never break loads.
 *
 * @param {string} rawUrl
 * @returns {string[]}
 */
export function expandCatalogAssetFetchUrls(rawUrl) {
  const primary = String(rawUrl || '').trim();
  if (!primary) return [];
  const out = [primary];
  const pushUnique = (u) => {
    if (u && !out.includes(u)) out.push(u);
  };
  const ghFallback = resolveJsDelivrGithubFallbackUrl(primary);
  if (ghFallback) {
    pushUnique(ghFallback);
    if (/^https:\/\/cdn\.jsdelivr\.net\/gh\//i.test(primary)) {
      pushUnique(
        primary.replace(/^https:\/\/cdn\.jsdelivr\.net\/gh\//i, 'https://fastly.jsdelivr.net/gh/')
      );
    }
    return out;
  }
  const jsdFallback = resolveGithubRawToJsDelivrUrl(primary);
  if (jsdFallback) {
    pushUnique(jsdFallback);
    pushUnique(
      jsdFallback.replace(/^https:\/\/cdn\.jsdelivr\.net\/gh\//i, 'https://fastly.jsdelivr.net/gh/')
    );
  }
  return out;
}
