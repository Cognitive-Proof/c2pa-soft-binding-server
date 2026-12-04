// Where the excerpt matcher keeps the fingerprints of signed originals.

export interface FingerprintStore {
  /** Replaces the fingerprints stored for a manifest. */
  add(manifestId: string, hashes: string[]): Promise<void>;
  remove(manifestId: string): Promise<void>;
  /** Every stored (hash, manifestId) pair whose hash is one of these. */
  byHashes(hashes: string[]): Promise<Array<{ hash: string; manifestId: string }>>;
}

/** Keeps fingerprints in process memory: for tests and single-instance servers that rebuild on start. */
export function createMemoryFingerprintStore(): FingerprintStore {
  const byHash = new Map<string, Set<string>>();
  const byManifest = new Map<string, Set<string>>();

  const remove = (manifestId: string) => {
    for (const hash of byManifest.get(manifestId) ?? []) {
      const ids = byHash.get(hash);
      ids?.delete(manifestId);
      if (ids?.size === 0) byHash.delete(hash);
    }
    byManifest.delete(manifestId);
  };

  return {
    async add(manifestId, hashes) {
      remove(manifestId);
      byManifest.set(manifestId, new Set(hashes));
      for (const hash of hashes) {
        let ids = byHash.get(hash);
        if (!ids) byHash.set(hash, (ids = new Set()));
        ids.add(manifestId);
      }
    },
    async remove(manifestId) {
      remove(manifestId);
    },
    async byHashes(hashes) {
      return hashes.flatMap((hash) =>
        [...(byHash.get(hash) ?? [])].map((manifestId) => ({ hash, manifestId })),
      );
    },
  };
}

/** One fingerprint document in MongoDB. */
export interface FingerprintDocument {
  hash: string;
  manifestId: string;
}

/**
 * The parts of a MongoDB driver `Collection` this store uses, so the plugin
 * doesn't depend on a particular driver version. Pass e.g.
 * `client.db().collection('excerptFingerprints')`.
 */
export interface FingerprintCollection {
  createIndex(spec: Record<string, 1 | -1>, options?: { unique?: boolean }): Promise<unknown>;
  insertMany(docs: FingerprintDocument[], options: { ordered: false }): Promise<unknown>;
  deleteMany(filter: { manifestId: string }): Promise<unknown>;
  find(
    filter: { hash: { $in: string[] } },
    options: { projection: Record<string, 0 | 1> },
  ): { toArray(): Promise<Array<{ hash: string; manifestId: string }>> };
}

export interface MongoFingerprintStoreOptions {
  /** Hashes per `$in` query. Default 30, which Firestore's MongoDB-compatible API accepts. */
  queryBatch?: number;
  /** Documents per insertMany. Default 500. */
  insertBatch?: number;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Keeps fingerprints in a MongoDB collection, one document per (hash, manifestId), indexed by hash. */
export function createMongoFingerprintStore(
  collection: FingerprintCollection,
  options: MongoFingerprintStoreOptions = {},
): FingerprintStore {
  const queryBatch = options.queryBatch ?? 30;
  const insertBatch = options.insertBatch ?? 500;
  let indexed: Promise<unknown> | undefined;
  const ensureIndexes = () =>
    (indexed ??= Promise.all([
      collection.createIndex({ hash: 1 }),
      collection.createIndex({ manifestId: 1, hash: 1 }, { unique: true }),
    ]));

  return {
    async add(manifestId, hashes) {
      await ensureIndexes();
      // Replacing makes re-indexing (a retried upload, a backfill) safe.
      await collection.deleteMany({ manifestId });
      for (const batch of chunks([...new Set(hashes)], insertBatch)) {
        await collection.insertMany(
          batch.map((hash) => ({ hash, manifestId })),
          { ordered: false },
        );
      }
    },
    async remove(manifestId) {
      await ensureIndexes();
      await collection.deleteMany({ manifestId });
    },
    async byHashes(hashes) {
      await ensureIndexes();
      const results = await Promise.all(
        chunks(hashes, queryBatch).map((batch) =>
          collection
            .find({ hash: { $in: batch } }, { projection: { _id: 0, hash: 1, manifestId: 1 } })
            .toArray(),
        ),
      );
      return results.flat().map(({ hash, manifestId }) => ({ hash, manifestId }));
    },
  };
}
