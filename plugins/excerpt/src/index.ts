// Excerpt soft bindings, `com.cognitiveproof.excerpt.v1`: finds the signed
// text an excerpt was copied from when the excerpt carries no watermark.
//
// - excerptMatcher(): a MatcherPlugin. A manifest's excerpt soft binding is
//   the SHA-256 of its signed original; indexing loads that original from the
//   originals store, checks the hash, and stores the original's winnowed
//   word-shingle fingerprints. A query's fingerprints are looked up and each
//   manifest is scored by the share of them it holds.
// - excerptExtractor: fingerprints pasted text, for POST /matches/byContent.

import { createHash } from 'crypto';
import type {
  Extractor,
  Match,
  MatcherPlugin,
  ObjectStorePlugin,
} from '@cognitiveproof/softbinding-api-plugin-types';
import {
  fingerprints,
  MIN_EXCERPT_WORDS,
  normalizeWords,
  packFingerprints,
  unpackFingerprints,
} from './fingerprint';
import { createMemoryFingerprintStore, type FingerprintStore } from './store';

export * from './fingerprint';
export * from './store';

export const EXCERPT_ALGORITHM = 'com.cognitiveproof.excerpt.v1';
/** Lowest score (percent of the query's fingerprints a manifest holds) of a match. */
export const DEFAULT_THRESHOLD = 10;
/** Most fingerprints looked up per query; a longer paste is sampled evenly. */
export const MAX_QUERY_FINGERPRINTS = 512;

/**
 * Same `name` as the server's InvalidSoftBindingValueError: the server answers
 * it with 400 (it matches errors by name, not class).
 */
export class InvalidSoftBindingValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSoftBindingValueError';
  }
}

/** Decodes base64 leniently: standard or URL-safe, padded or not; a `+` sent unencoded as a space is restored. */
export function decodeBase64(value: string, maxLength: number): Buffer {
  if (value.length > maxLength) {
    throw new InvalidSoftBindingValueError(`Value exceeds ${maxLength} characters`);
  }
  let text = value
    .replace(/ /g, '+')
    .trim()
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/=+$/, '');
  text += '='.repeat((4 - (text.length % 4)) % 4);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 === 1) {
    throw new InvalidSoftBindingValueError('Value is not valid base64');
  }
  return Buffer.from(text, 'base64');
}

/** The key the server stores a manifest's original under (see src/routes/originals.ts). */
export function originalKey(manifestId: string): string {
  return `originals/${encodeURIComponent(manifestId)}`;
}

/** The soft-binding value for a signed original: its SHA-256, base64. */
export function excerptBindingValue(original: Buffer | string): string {
  return createHash('sha256').update(original).digest('base64');
}

function sample<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  return Array.from({ length: max }, (_, i) => items[Math.floor((i * items.length) / max)]);
}

export interface ExcerptMatcherOptions {
  /** Where fingerprints are kept. Default: in memory (lost on restart). */
  store?: FingerprintStore;
  /** The server's originals store, which `index` reads the signed text from. */
  originals: ObjectStorePlugin;
  /** Lowest score of a match, 1-100. Default 10. */
  threshold?: number;
}

/**
 * A MatcherPlugin for `com.cognitiveproof.excerpt.v1`. A manifest scores the
 * percentage of the query's fingerprints that its original holds, at least 1.
 * An excerpt of MIN_EXCERPT_WORDS or more words copied verbatim from an
 * original always shares a fingerprint with it; the caller still confirms the
 * excerpt is in the original, as a shared common phrase can score too.
 */
export function excerptMatcher(options: ExcerptMatcherOptions): MatcherPlugin {
  const store = options.store ?? createMemoryFingerprintStore();
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;

  return {
    kind: 'fingerprint',

    async index(manifestId, value) {
      const expected = decodeBase64(value, 64);
      if (expected.length !== 32) {
        throw new InvalidSoftBindingValueError('Value is not a SHA-256 digest');
      }
      // The signer stores the original before the manifest that binds it.
      const original = await options.originals.loadData(originalKey(manifestId));
      if (!original) {
        throw new InvalidSoftBindingValueError(`No original is stored for ${manifestId}`);
      }
      const actual = createHash('sha256').update(original.buffer).digest();
      if (!actual.equals(expected)) {
        throw new InvalidSoftBindingValueError("The stored original doesn't match the binding");
      }
      await store.add(manifestId, fingerprints(original.buffer.toString('utf8')));
    },

    remove(manifestId) {
      return store.remove(manifestId);
    },

    async match(value, maxResults) {
      const packed = decodeBase64(value, Math.ceil((MAX_QUERY_FINGERPRINTS * 8 * 4) / 3) + 4);
      const query = unpackFingerprints(packed);
      if (!query || query.length === 0) {
        throw new InvalidSoftBindingValueError('Value is not a list of excerpt fingerprints');
      }
      const hashes = sample([...new Set(query)], MAX_QUERY_FINGERPRINTS);
      const held = new Map<string, Set<string>>();
      for (const { hash, manifestId } of await store.byHashes(hashes)) {
        let set = held.get(manifestId);
        if (!set) held.set(manifestId, (set = new Set()));
        set.add(hash);
      }

      const matches: Match[] = [];
      for (const [manifestId, set] of held) {
        const similarityScore = Math.max(1, Math.round((100 * set.size) / hashes.length));
        if (similarityScore >= threshold) matches.push({ manifestId, similarityScore });
      }
      return matches.sort((a, b) => b.similarityScore - a.similarityScore).slice(0, maxResults);
    },
  };
}

/**
 * Fingerprints a `text/*` asset that is valid UTF-8 and returns them packed,
 * base64, for `createServer({ extractors: { [EXCERPT_ALGORITHM]: excerptExtractor } })`.
 * Returns null for other assets and for text shorter than MIN_EXCERPT_WORDS
 * words, which can't be matched reliably.
 */
export const excerptExtractor: Extractor = async (buffer, mimeType) => {
  if (!mimeType.startsWith('text/')) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
  if (normalizeWords(text).length < MIN_EXCERPT_WORDS) return null;
  const hashes = sample(fingerprints(text), MAX_QUERY_FINGERPRINTS);
  return packFingerprints(hashes).toString('base64');
};
