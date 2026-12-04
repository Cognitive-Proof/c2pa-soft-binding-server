import type { LoadedData, ObjectStorePlugin } from '@cognitiveproof/softbinding-api-plugin-types';
import {
  createMemoryFingerprintStore,
  createMongoFingerprintStore,
  EXCERPT_ALGORITHM,
  excerptBindingValue,
  excerptExtractor,
  excerptMatcher,
  fingerprints,
  MIN_EXCERPT_WORDS,
  normalizeWords,
  originalKey,
  shingleHashes,
  winnow,
  type FingerprintDocument,
} from '../index';

const ARTICLE = `# The river town

The **river** town woke slowly that spring, its ferry idle and its [market](https://example.com/market)
half empty while the floodwater drained from the low fields beyond the mill.

Merchants who had waited out the winter in the hills came down with mules and
carts, and by the second week of April the square was loud again with the
haggling of wool traders, potters, and a fishmonger who sang as he worked.

Nobody in the council could say when the bridge would be rebuilt, though the
engineer from the capital promised a survey before the summer rains arrived.`;

// The same text as a reader copies it from the rendered page.
const RENDERED = ARTICLE.replace(/[#*]/g, '').replace(/\[market\]\([^)]*\)/, 'market');

const OTHER = `A completely different essay about mountain weather, the habits of goats,
and the long arguments shepherds have about which pasture greens first after snow.`;

function fakeOriginals(): ObjectStorePlugin & { put(id: string, text: string): void } {
  const objects = new Map<string, LoadedData>();
  const unused = async () => {
    throw new Error('unused');
  };
  return {
    put(id, text) {
      objects.set(originalKey(id), { buffer: Buffer.from(text) });
    },
    saveData: unused,
    loadData: async (key) => objects.get(key) ?? null,
    createDataLink: unused,
    deleteData: unused,
    deleteDataOlderThan: unused,
    savePublicData: unused,
    loadPublicData: unused,
    getPublicUrl: unused,
    deletePublicData: unused,
  };
}

async function setup(texts: Record<string, string>, threshold?: number) {
  const originals = fakeOriginals();
  const matcher = excerptMatcher({ originals, threshold });
  for (const [id, text] of Object.entries(texts)) {
    originals.put(id, text);
    await matcher.index(id, excerptBindingValue(text));
  }
  return { originals, matcher };
}

async function query(matcher: ReturnType<typeof excerptMatcher>, text: string) {
  const value = await excerptExtractor(Buffer.from(text), 'text/plain');
  if (!value) return null;
  return matcher.match(value, 10);
}

function words(text: string, from: number, count: number): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .slice(from, from + count)
    .join(' ');
}

describe('normalizeWords', () => {
  it('gives Markdown source and rendered text the same words', () => {
    expect(normalizeWords(ARTICLE)).toEqual(normalizeWords(RENDERED));
  });

  it('drops watermark characters, punctuation and case', () => {
    expect(normalizeWords('Hel︁lo, \u{E0100}WORLD! <b>it’s</b> fine.')).toEqual([
      'hello',
      'world',
      'it',
      's',
      'fine',
    ]);
  });
});

describe('winnow', () => {
  it('keeps the smallest hash of each window, once per position', () => {
    const hashes = [
      '77',
      '74',
      '42',
      '17',
      '98',
      '50',
      '17',
      '98',
      '08',
      '88',
      '67',
      '39',
      '77',
      '74',
      '42',
      '17',
      '98',
    ];
    // Window 8 over 17 hashes: 10 windows.
    expect(winnow(hashes)).toEqual(['17', '08', '17']);
  });

  it('treats fewer hashes than a window as one window', () => {
    expect(winnow(['30', '10', '20'])).toEqual(['10']);
    expect(winnow([])).toEqual([]);
  });
});

describe('excerptMatcher', () => {
  it('reports itself as a fingerprint algorithm', () => {
    expect(EXCERPT_ALGORITHM).toBe('com.cognitiveproof.excerpt.v1');
    expect(excerptMatcher({ originals: fakeOriginals() }).kind).toBe('fingerprint');
  });

  it(`finds every ${MIN_EXCERPT_WORDS}-word excerpt, wherever it starts`, async () => {
    const { matcher } = await setup({ 'urn:c2pa:article': ARTICLE, 'urn:c2pa:other': OTHER });
    const total = RENDERED.split(/\s+/).filter(Boolean).length;
    for (let from = 0; from + MIN_EXCERPT_WORDS <= total; from++) {
      const matches = await query(matcher, words(RENDERED, from, MIN_EXCERPT_WORDS));
      expect(matches?.[0]?.manifestId).toBe('urn:c2pa:article');
      expect(matches?.map((m) => m.manifestId)).not.toContain('urn:c2pa:other');
    }
  });

  it('finds an excerpt that starts and ends mid-word and keeps its watermark', async () => {
    const { matcher } = await setup({ 'urn:c2pa:article': ARTICLE });
    const excerpt = RENDERED.slice(RENDERED.indexOf('chants who'), RENDERED.indexOf('fishmon') + 4);
    const marked = excerpt.replace(/ /g, ' ︃');
    expect((await query(matcher, marked))?.[0]).toEqual({
      manifestId: 'urn:c2pa:article',
      similarityScore: 100,
    });
  });

  it('scores a paste by the share of its fingerprints a text holds', async () => {
    const { matcher } = await setup({ 'urn:c2pa:article': ARTICLE });
    const mixed = `${words(RENDERED, 20, 30)} ${OTHER}`;
    const [match] = (await query(matcher, mixed)) ?? [];
    expect(match.manifestId).toBe('urn:c2pa:article');
    expect(match.similarityScore).toBeGreaterThan(10);
    expect(match.similarityScore).toBeLessThan(100);
  });

  it('leaves out matches under the threshold', async () => {
    const { matcher } = await setup({ 'urn:c2pa:article': ARTICLE }, 90);
    expect(await query(matcher, `${words(RENDERED, 20, 14)} ${OTHER}`)).toEqual([]);
  });

  it('finds nothing in unrelated text', async () => {
    const { matcher } = await setup({ 'urn:c2pa:article': ARTICLE });
    expect(await query(matcher, OTHER)).toEqual([]);
  });

  it('forgets a removed manifest', async () => {
    const { matcher } = await setup({ 'urn:c2pa:article': ARTICLE });
    await matcher.remove('urn:c2pa:article');
    expect(await query(matcher, words(RENDERED, 5, 20))).toEqual([]);
  });

  it('refuses a binding without a stored original, or one that does not match it', async () => {
    const originals = fakeOriginals();
    const matcher = excerptMatcher({ originals });
    await expect(matcher.index('urn:c2pa:x', excerptBindingValue(ARTICLE))).rejects.toMatchObject({
      name: 'InvalidSoftBindingValueError',
    });
    originals.put('urn:c2pa:x', OTHER);
    await expect(matcher.index('urn:c2pa:x', excerptBindingValue(ARTICLE))).rejects.toMatchObject({
      name: 'InvalidSoftBindingValueError',
    });
    await expect(matcher.index('urn:c2pa:x', 'bm90IGEgZGlnZXN0')).rejects.toMatchObject({
      name: 'InvalidSoftBindingValueError',
    });
  });

  it('refuses a query that is not packed fingerprints', async () => {
    const matcher = excerptMatcher({ originals: fakeOriginals() });
    await expect(matcher.match('AAEC', 5)).rejects.toMatchObject({
      name: 'InvalidSoftBindingValueError',
    });
  });
});

describe('excerptExtractor', () => {
  it(`returns null for text under ${MIN_EXCERPT_WORDS} words and for non-text`, async () => {
    expect(
      await excerptExtractor(Buffer.from(words(RENDERED, 0, MIN_EXCERPT_WORDS - 1)), 'text/plain'),
    ).toBeNull();
    expect(await excerptExtractor(Buffer.from(ARTICLE), 'image/png')).toBeNull();
    expect(await excerptExtractor(Buffer.from([0xff, 0xfe, 0x00]), 'text/plain')).toBeNull();
  });
});

describe('fingerprints', () => {
  it('stores far fewer hashes than shingles', () => {
    const shingles = shingleHashes(normalizeWords(ARTICLE)).length;
    expect(fingerprints(ARTICLE).length).toBeLessThan(shingles / 2);
  });
});

describe('createMongoFingerprintStore', () => {
  function fakeCollection() {
    const docs: FingerprintDocument[] = [];
    const finds: string[][] = [];
    return {
      docs,
      finds,
      async createIndex() {},
      async insertMany(batch: FingerprintDocument[]) {
        docs.push(...batch);
      },
      async deleteMany({ manifestId }: { manifestId: string }) {
        for (let i = docs.length - 1; i >= 0; i--)
          if (docs[i].manifestId === manifestId) docs.splice(i, 1);
      },
      find({ hash }: { hash: { $in: string[] } }) {
        finds.push(hash.$in);
        return { toArray: async () => docs.filter((d) => hash.$in.includes(d.hash)) };
      },
    };
  }

  it('replaces on re-index and queries in batches', async () => {
    const collection = fakeCollection();
    const store = createMongoFingerprintStore(collection, { queryBatch: 2 });
    await store.add('a', ['01', '02', '03']);
    await store.add('a', ['01', '02', '03']);
    await store.add('b', ['03']);
    expect(collection.docs).toHaveLength(4);
    expect(await store.byHashes(['01', '03', '09'])).toEqual([
      { hash: '01', manifestId: 'a' },
      { hash: '03', manifestId: 'a' },
      { hash: '03', manifestId: 'b' },
    ]);
    expect(collection.finds).toEqual([['01', '03'], ['09']]);
    await store.remove('a');
    expect(collection.docs).toEqual([{ hash: '03', manifestId: 'b' }]);
  });

  it('matches the memory store', async () => {
    const memory = createMemoryFingerprintStore();
    await memory.add('a', ['01']);
    await memory.add('a', ['02']);
    expect(await memory.byHashes(['01', '02'])).toEqual([{ hash: '02', manifestId: 'a' }]);
  });
});
