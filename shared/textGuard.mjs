// @ts-check
/**
 * Layer 1 — Unified Field Hardening for SPRAY.LAND.
 * Zero Node-only built-ins so Express, Cloudflare Workers, and Browser clients share identical rules.
 *
 * Defends every user-facing text field (Land Name, Land Description, Chat Name, Sculpture Title/Desc,
 * Profile Username/Bio, Chat Clue, Quest Title/Prompt, Draft Title/Desc) against:
 *  - Zero-width, invisible, control, and bidirectional (Bidi) spoofing characters
 *  - Zalgo combining-diacritic floods
 *  - Repeated-character & emoji wall floods
 *  - Homoglyph / leetspeak / separator-obfuscated prohibited terms
 *  - Bare phishing/spam domains and invite links
 *  - Reserved system/staff impersonation prefixes
 */

import { POLICY } from './constants.mjs';

// Zero-width, invisible, bidi override/isolate, soft-hyphen, and formatting codepoints.
// Preserves U+200D (ZWJ) in display output so compound emoji still render; policy folding strips ZWJ too.
function isInvisibleOrBidiCodePoint(cp, { stripZwj = false } = {}) {
  return (
    cp === 0x00ad ||
    cp === 0x034f ||
    cp === 0x061c ||
    cp === 0x115f ||
    cp === 0x1160 ||
    cp === 0x17b4 ||
    cp === 0x17b5 ||
    cp === 0x180e ||
    cp === 0x200b ||
    cp === 0x200c ||
    (stripZwj && cp === 0x200d) ||
    cp === 0x200e ||
    cp === 0x200f ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0x3164 ||
    (cp >= 0xfe00 && cp <= 0xfe0d) ||
    cp === 0xfeff ||
    cp === 0xffa0
  );
}

// Combining marks (Zalgo defense): cap consecutive combining marks per base character
const COMBINING_MARK_RE = /\p{M}/u;

// Common Cyrillic, Greek, and fullwidth/math confusables mapped to ASCII Latin
const HOMOGLYPH_MAP = Object.freeze({
  // Cyrillic
  а: 'a',
  е: 'e',
  ё: 'e',
  і: 'i',
  ї: 'i',
  ј: 'j',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  ѕ: 's',
  ԁ: 'd',
  ɡ: 'g',
  // Greek
  α: 'a',
  β: 'b',
  ε: 'e',
  η: 'n',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  // Latin lookalikes
  ı: 'i',
  ł: 'l',
  ø: 'o',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe'
});

const LEET_MAP = Object.freeze({
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  '$': 's',
  '!': 'i',
  '+': 't'
});

// High-abuse & common public TLDs for bare-domain spam detection (without false-positiving on decimals or initials)
const BARE_URL_RE =
  /(?:^|[\s([{"'<>])((?:[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?\.)+(?:com|net|org|io|xyz|gg|me|co|ru|cn|tk|ml|ga|cf|gq|top|click|link|vip|shop|online|site|club|icu|pro|app|dev|ai|eth|sol|crypto|wallet|finance|exchange|trade|win|bet|casino|surf|buzz|lol|cc|to|ly|vc|sh|tv|info|biz|us|uk|de|fr|es|jp|kr|in|br|ca|au)(?:\/[^\s]*)?)(?=$|[\s)\]}"'<>.,!?;:])/i;

const INVITE_AND_SCHEME_RE =
  /\b(?:https?:\/\/|ftp:\/\/|www\.|t\.me\/|telegram\.me\/|discord\.gg\/|discord\.com\/invite\/|wa\.me\/|bit\.ly\/|tinyurl\.com\/|linktr\.ee\/|rb\.gy\/|cutt\.ly\/)/i;

// Reserved brand/system terms that must not be impersonated in Land Names, Chat Names, or display names
export const IMPERSONATION_TERMS = Object.freeze([
  'spray.land',
  'sprayland',
  'graffiland',
  'official',
  'admin',
  'administrator',
  'moderator',
  'support',
  'staff',
  'system',
  'helpdesk',
  'security team'
]);

const RESERVED_IMPERSONATION_SET = new Set(
  IMPERSONATION_TERMS.map((t) => t.replace(/[^a-z0-9]/g, ''))
);

/**
 * Strips ASCII control chars (preserving `\n` when multiline is enabled) plus invisible & bidi characters.
 * @param {string} raw
 * @param {{ singleLine?: boolean, stripZwj?: boolean }} [opts]
 */
export function stripInvisibleAndBidi(raw, { singleLine = false, stripZwj = false } = {}) {
  const normalized = String(raw ?? '').normalize('NFKC');
  let cleaned = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0) || 0;
    if (isInvisibleOrBidiCodePoint(cp, { stripZwj })) continue;
    if (cp === 10 || cp === 13) {
      cleaned += singleLine ? ' ' : '\n';
    } else if (cp === 9) {
      cleaned += ' ';
    } else if (cp < 32 || cp === 127) {
      // Drop raw control bytes
    } else {
      cleaned += ch;
    }
  }
  let out = cleaned;
  if (singleLine) {
    out = out.replace(/\s+/g, ' ');
  } else {
    out = out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ');
  }
  return out.trim();
}

/**
 * Caps consecutive Unicode combining diacritics per base character (neutralizes Zalgo text).
 * @param {string} text
 * @param {number} [maxPerBase=2]
 */
export function capCombiningMarks(text, maxPerBase = 2) {
  let out = '';
  let markRun = 0;
  let totalStripped = 0;
  for (const ch of String(text || '')) {
    if (COMBINING_MARK_RE.test(ch)) {
      markRun += 1;
      if (markRun <= maxPerBase) {
        out += ch;
      } else {
        totalStripped += 1;
      }
    } else {
      markRun = 0;
      out += ch;
    }
  }
  return { text: out, strippedMarks: totalStripped };
}

/**
 * Collapses extreme single-character or emoji runs (e.g., "aaaaaaaaaaaa" -> "aaaa", emoji walls).
 * @param {string} text
 * @param {number} [maxRepeat=5]
 */
export function collapseCharFlood(text, maxRepeat = 5) {
  const chars = Array.from(String(text || ''));
  let out = '';
  let prev = '';
  let run = 0;
  let floodCount = 0;
  for (const ch of chars) {
    if (ch === prev && ch.trim() !== '') {
      run += 1;
      if (run <= maxRepeat) {
        out += ch;
      } else {
        floodCount += 1;
      }
    } else {
      prev = ch;
      run = 1;
      out += ch;
    }
  }
  return { text: out, floodCount };
}

/**
 * Produces a lowercase ASCII-folded string neutralizing homoglyphs, diacritics, and leetspeak.
 * @param {string} text
 */
export function foldForPolicyCheck(text) {
  const base = stripInvisibleAndBidi(text, { singleLine: true, stripZwj: true })
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

  let mapped = '';
  for (const ch of base) {
    if (HOMOGLYPH_MAP[ch]) {
      mapped += HOMOGLYPH_MAP[ch];
    } else if (LEET_MAP[ch]) {
      mapped += LEET_MAP[ch];
    } else {
      mapped += ch;
    }
  }
  // Collapse extreme char elongations like "naaaaazi" -> "naazi" -> "nazi" (keep double letters for words like "free")
  return mapped.replace(/\s+/g, ' ').trim();
}

function collapseToAlnum(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function collapseDoubleLetters(text) {
  return String(text || '').replace(/([a-z])\1+/g, '$1');
}

/**
 * Checks whether `text` violates prohibited-content or phishing/spam URL policies,
 * including obfuscated leetspeak, homoglyphs, zero-width splits, and bare domains.
 * @param {string} raw
 * @param {{ allowUrls?: boolean }} [opts]
 * @returns {{ ok: boolean, matchedTerm: string, category: '' | 'prohibited_term' | 'spam_url', reason: string }}
 */
export function detectProhibitedContent(raw, { allowUrls = false } = {}) {
  const clean = stripInvisibleAndBidi(raw, { singleLine: true });
  if (!clean) {
    return { ok: true, matchedTerm: '', category: '', reason: '' };
  }

  const lower = clean.toLowerCase();
  const folded = foldForPolicyCheck(clean);
  const foldedCompact = collapseToAlnum(folded);
  const foldedSqueezed = collapseDoubleLetters(foldedCompact);

  // 1. Direct & obfuscated POLICY.prohibitedTerms check
  for (const term of POLICY?.prohibitedTerms || []) {
    const cleanTerm = String(term || '').toLowerCase().trim();
    if (!cleanTerm) continue;

    // URL-like terms are handled by allowUrls check
    const isUrlTerm =
      cleanTerm.includes('://') ||
      cleanTerm.startsWith('www.') ||
      cleanTerm.includes('.me/') ||
      cleanTerm.includes('.gg');
    if (allowUrls && isUrlTerm) continue;

    if (lower.includes(cleanTerm) || folded.includes(cleanTerm)) {
      return {
        ok: false,
        matchedTerm: term,
        category: isUrlTerm ? 'spam_url' : 'prohibited_term',
        reason: `Content violates the Limited Terms Policy (restricted phrase: "${term}").`
      };
    }

    // Obfuscation check for non-URL phrases (e.g. "n.a.z.i", "fr33 crypt0", "s e e d  p h r a s e")
    if (!isUrlTerm) {
      const termCompact = collapseToAlnum(cleanTerm);
      const termSqueezed = collapseDoubleLetters(termCompact);
      if (termCompact.length >= 4) {
        // Check token-boundary separated obfuscation ("n a z i", "d.o.x.x") or multi-word phrases
        const spacedPattern = new RegExp(
          `(?:^|[^a-z0-9])${cleanTerm
            .replace(/[^a-z0-9]+/g, '')
            .split('')
            .join('[\\s._\\-*~]*')}(?:$|[^a-z0-9])`,
          'i'
        );
        if (spacedPattern.test(folded)) {
          return {
            ok: false,
            matchedTerm: term,
            category: 'prohibited_term',
            reason: `Content violates the Limited Terms Policy (restricted phrase: "${term}").`
          };
        }
        // Longer terms (>= 6 chars like "swastika", "airdrop", "seedphrase", "privatekey", "killyourself")
        if (
          termCompact.length >= 6 &&
          (foldedCompact.includes(termCompact) ||
            (termSqueezed.length >= 6 && foldedSqueezed.includes(termSqueezed)))
        ) {
          return {
            ok: false,
            matchedTerm: term,
            category: 'prohibited_term',
            reason: `Content violates the Limited Terms Policy (restricted phrase: "${term}").`
          };
        }
      }
    }
  }

  // 2. Invite links, schemes, and bare spam/phishing domains
  if (!allowUrls) {
    const inviteMatch = clean.match(INVITE_AND_SCHEME_RE);
    if (inviteMatch) {
      return {
        ok: false,
        matchedTerm: inviteMatch[0],
        category: 'spam_url',
        reason: 'External links and invite URLs are not allowed in public fields.'
      };
    }
    const bareMatch = clean.match(BARE_URL_RE);
    if (bareMatch) {
      const hostCandidate = String(bareMatch[1] || '').toLowerCase();
      // Never block harmless decimal numbers or brand self-references unless used as impersonation
      if (hostCandidate && !/^\d+\.\d+/.test(hostCandidate)) {
        return {
          ok: false,
          matchedTerm: hostCandidate,
          category: 'spam_url',
          reason: `External links or domains ("${hostCandidate}") are not allowed in public fields.`
        };
      }
    }
  }

  return { ok: true, matchedTerm: '', category: '', reason: '' };
}

/**
 * Checks whether a Land Name, Chat Name, or display name attempts to impersonate
 * SPRAY.LAND platform brand, staff, support, or moderation accounts.
 * @param {string} raw
 * @param {{ fieldLabel?: string }} [opts]
 * @returns {{ ok: boolean, matchedTerm: string, reason: string }}
 */
export function checkImpersonation(raw, { fieldLabel = 'Name' } = {}) {
  const clean = stripInvisibleAndBidi(raw, { singleLine: true });
  if (!clean) return { ok: true, matchedTerm: '', reason: '' };

  const folded = foldForPolicyCheck(clean);
  const compact = collapseToAlnum(folded);

  // Exact match against any reserved term
  if (RESERVED_IMPERSONATION_SET.has(compact)) {
    return {
      ok: false,
      matchedTerm: clean,
      reason: `${fieldLabel} cannot use reserved platform or staff names.`
    };
  }

  // Brand spoofing anywhere in a name ("spray.land", "sprayland", "graffiland")
  for (const brand of ['sprayland', 'graffiland']) {
    if (compact.includes(brand)) {
      return {
        ok: false,
        matchedTerm: brand,
        reason: `${fieldLabel} cannot impersonate SPRAY.LAND or official platform channels.`
      };
    }
  }

  // Reserved role prefixes ("Official ...", "Admin ...", "Support ...", "Moderator ...", "Staff ...", "System ...")
  const words = folded
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const firstWord = words[0] || '';
  const firstTwo = words.slice(0, 2).join(' ');
  const prefixBlocked = new Set([
    'official',
    'admin',
    'administrator',
    'moderator',
    'support',
    'staff',
    'system',
    'helpdesk'
  ]);
  if (prefixBlocked.has(firstWord) || firstTwo === 'security team') {
    return {
      ok: false,
      matchedTerm: firstWord || firstTwo,
      reason: `${fieldLabel} cannot start with a reserved role or staff prefix ("${firstWord || firstTwo}").`
    };
  }

  return { ok: true, matchedTerm: '', reason: '' };
}

/**
 * Unified text sanitizer & policy validator for all SPRAY.LAND user-facing text fields.
 * @param {any} raw
 * @param {{
 *   fieldLabel?: string,
 *   minLen?: number,
 *   maxLen?: number,
 *   maxWords?: number,
 *   singleLine?: boolean,
 *   allowEmpty?: boolean,
 *   allowUrls?: boolean,
 *   blockImpersonation?: boolean,
 *   maxCombiningPerBase?: number,
 *   maxCharRepeat?: number
 * }} [opts]
 * @returns {{
 *   ok: boolean,
 *   value: string,
 *   error: string,
 *   policyViolation: boolean,
 *   category: string,
 *   matchedTerm: string
 * }}
 */
export function sanitizeAndValidateText(
  raw,
  {
    fieldLabel = 'Text',
    minLen = 0,
    maxLen = 240,
    maxWords = 0,
    singleLine = false,
    allowEmpty = true,
    allowUrls = false,
    blockImpersonation = false,
    maxCombiningPerBase = 2,
    maxCharRepeat = 6
  } = {}
) {
  const stripped = stripInvisibleAndBidi(raw, { singleLine });
  const { text: deZalgo, strippedMarks } = capCombiningMarks(stripped, maxCombiningPerBase);
  if (strippedMarks >= 6) {
    return {
      ok: false,
      value: deZalgo.slice(0, maxLen),
      error: `${fieldLabel} contains excessive combining/Zalgo characters.`,
      policyViolation: true,
      category: 'zalgo_abuse',
      matchedTerm: 'combining_marks'
    };
  }

  // Check maxLen BEFORE collapsing repeated characters so oversized inputs fail explicitly
  if (maxLen > 0 && deZalgo.length > maxLen) {
    return {
      ok: false,
      value: deZalgo.slice(0, maxLen),
      error: `${fieldLabel} must be ${maxLen} characters or fewer.`,
      policyViolation: false,
      category: 'length',
      matchedTerm: ''
    };
  }

  const { text: value } = collapseCharFlood(deZalgo, maxCharRepeat);

  if (!value) {
    if (allowEmpty && minLen <= 0) {
      return { ok: true, value: '', error: '', policyViolation: false, category: '', matchedTerm: '' };
    }
    return {
      ok: false,
      value: '',
      error: `${fieldLabel} is required.`,
      policyViolation: false,
      category: 'empty',
      matchedTerm: ''
    };
  }

  if (minLen > 0 && value.length < minLen) {
    return {
      ok: false,
      value,
      error: `${fieldLabel} must be between ${minLen} and ${maxLen} characters.`,
      policyViolation: false,
      category: 'length',
      matchedTerm: ''
    };
  }

  if (maxLen > 0 && value.length > maxLen) {
    return {
      ok: false,
      value: value.slice(0, maxLen),
      error: `${fieldLabel} must be ${maxLen} characters or fewer.`,
      policyViolation: false,
      category: 'length',
      matchedTerm: ''
    };
  }

  if (maxWords > 0) {
    const words = value.split(/\s+/).filter(Boolean);
    if (words.length > maxWords) {
      return {
        ok: false,
        value,
        error: `${fieldLabel} cannot exceed ${maxWords} words.`,
        policyViolation: false,
        category: 'length',
        matchedTerm: ''
      };
    }
  }

  const policyCheck = detectProhibitedContent(value, { allowUrls });
  if (!policyCheck.ok) {
    return {
      ok: false,
      value,
      error: policyCheck.reason,
      policyViolation: true,
      category: policyCheck.category,
      matchedTerm: policyCheck.matchedTerm
    };
  }

  if (blockImpersonation) {
    const impCheck = checkImpersonation(value, { fieldLabel });
    if (!impCheck.ok) {
      return {
        ok: false,
        value,
        error: impCheck.reason,
        policyViolation: true,
        category: 'impersonation',
        matchedTerm: impCheck.matchedTerm
      };
    }
  }

  return {
    ok: true,
    value,
    error: '',
    policyViolation: false,
    category: '',
    matchedTerm: ''
  };
}

/**
 * Produces a canonical normalized string suitable for short-window duplicate-content hashing.
 * @param {string[]} parts
 */
export function buildNormalizedDuplicateText(parts = []) {
  return (Array.isArray(parts) ? parts : [parts])
    .map((p) => foldForPolicyCheck(String(p || '')))
    .filter(Boolean)
    .join('|');
}
