// Winnowed word-shingle fingerprints (Schleimer, Wilkerson and Aiken,
// "Winnowing: Local Algorithms for Document Fingerprinting", 2003).
//
// Text is reduced to lowercase words, every run of K words is hashed, and in
// each window of W consecutive hashes the smallest is kept. Two texts that
// share a run of at least W + K - 1 words share at least one kept hash, so
// an excerpt that long is always found, while only about 2 / (W + 1) of the
// hashes are stored.

import { createHash } from 'crypto';

/** Words per shingle. */
export const SHINGLE_WORDS = 5;
/** Shingles per winnowing window. */
export const WINDOW = 8;
/** The shortest excerpt that is guaranteed to be found: W + K - 1 words. */
export const MIN_EXCERPT_WORDS = WINDOW + SHINGLE_WORDS - 1;
/** Bytes kept of each shingle's SHA-256. */
export const HASH_BYTES = 8;

// VSRMark watermark characters: variation selectors U+FE00-FE0F and U+E0100-E01EF.
const WATERMARK = /[︀-️\u{E0100}-\u{E01EF}]/gu;
// Markdown links and images keep their text; the target isn't rendered.
const MARKDOWN_LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const HTML_TAG = /<[^>\n]+>/g;
const WORD = /[\p{L}\p{N}]+/gu;

/**
 * The words of a text, lowercased, in order. Markdown source and the text a
 * reader copies from its rendered page give the same words: punctuation,
 * Markdown syntax, link targets, HTML tags and watermark characters are
 * dropped.
 */
export function normalizeWords(text: string): string[] {
  const plain = text
    .normalize('NFKC')
    .replace(WATERMARK, '')
    .replace(MARKDOWN_LINK, ' $1 ')
    .replace(HTML_TAG, ' ');
  return (plain.match(WORD) ?? []).map((word) => word.toLowerCase());
}

/** The hash of every run of SHINGLE_WORDS words, as fixed-length hex (so string order is numeric order). */
export function shingleHashes(words: string[]): string[] {
  const hashes: string[] = [];
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i++) {
    const shingle = words.slice(i, i + SHINGLE_WORDS).join(' ');
    hashes.push(
      createHash('sha256').update(shingle).digest().subarray(0, HASH_BYTES).toString('hex'),
    );
  }
  return hashes;
}

/**
 * Robust winnowing: the smallest hash of each window of WINDOW hashes (the
 * rightmost on a tie), recorded once per position. Fewer hashes than a window
 * count as one window.
 */
export function winnow(hashes: string[]): string[] {
  if (hashes.length === 0) return [];
  const window = Math.min(WINDOW, hashes.length);
  const kept: string[] = [];
  let chosen = -1;
  for (let start = 0; start + window <= hashes.length; start++) {
    const end = start + window;
    if (chosen < start) {
      // The previous choice left the window: rescan it.
      chosen = start;
      for (let i = start + 1; i < end; i++) if (hashes[i] <= hashes[chosen]) chosen = i;
      kept.push(hashes[chosen]);
    } else if (hashes[end - 1] <= hashes[chosen]) {
      chosen = end - 1;
      kept.push(hashes[chosen]);
    }
  }
  return kept;
}

/** The distinct winnowed fingerprints of a text. */
export function fingerprints(text: string): string[] {
  return [...new Set(winnow(shingleHashes(normalizeWords(text))))];
}

/** Fingerprints packed as HASH_BYTES each, for a soft-binding value. */
export function packFingerprints(hashes: string[]): Buffer {
  return Buffer.concat(hashes.map((hash) => Buffer.from(hash, 'hex')));
}

/** The fingerprints in a packed value; undefined if its length isn't a multiple of HASH_BYTES. */
export function unpackFingerprints(packed: Buffer): string[] | undefined {
  if (packed.length % HASH_BYTES !== 0) return undefined;
  const hashes: string[] = [];
  for (let i = 0; i < packed.length; i += HASH_BYTES) {
    hashes.push(packed.subarray(i, i + HASH_BYTES).toString('hex'));
  }
  return hashes;
}
