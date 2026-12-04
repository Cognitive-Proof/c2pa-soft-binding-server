# @cognitiveproof/softbinding-api-plugin-excerpt

Excerpt soft bindings for [`@cognitiveproof/softbinding-api-server`](https://github.com/Cognitive-Proof/c2pa-soft-binding-server): the `com.cognitiveproof.excerpt.v1` algorithm. It finds the signed text that an excerpt was copied from, even when the excerpt carries no watermark (retyped, copied from a PDF, or stripped by an app).

## How it works

- **Binding.** A manifest's excerpt soft binding is the SHA-256 of its signed original text. When the manifest is uploaded, the matcher loads the original from the server's originals store (`originals/<manifestId>`) and checks the hash. It then stores the original's fingerprints. Signers upload the original (`PUT /v1/originals/{manifestId}`) before the manifest.
- **Fingerprints.**
  - The text is reduced to lowercase words. Markdown syntax, link targets, HTML tags, punctuation and watermark characters are dropped, so Markdown source and the text a reader copies from the rendered page agree.
  - Every run of 5 words is hashed, and winnowing keeps the smallest hash in each window of 8.
  - Any excerpt of **12 or more words** copied from an original shares at least one fingerprint with it.
  - About 1 hash is stored per 4–5 words.
- **Matching.**
  - `POST /v1/matches/byContent?alg=com.cognitiveproof.excerpt.v1` with a `text/plain` body fingerprints the paste.
  - Each manifest scores the percentage of the paste's fingerprints it holds. Matches below the threshold (default 10) are dropped.
  - Text shorter than 12 words gets no matches.
  - A shared stock phrase can score too, so callers should confirm the excerpt appears in the original.

## Usage

```ts
import { createServer } from '@cognitiveproof/softbinding-api-server';
import { createC2paManifestReader } from '@cognitiveproof/softbinding-api-plugin-c2pa-manifest';
import {
  createMongoFingerprintStore,
  excerptExtractor,
  excerptMatcher,
  EXCERPT_ALGORITHM,
} from '@cognitiveproof/softbinding-api-plugin-excerpt';

const originals = /* the ObjectStorePlugin passed as originalsStore */;
const app = createServer({
  readManifest: createC2paManifestReader(),
  originalsStore: originals,
  matchers: {
    [EXCERPT_ALGORITHM]: excerptMatcher({
      originals,
      store: createMongoFingerprintStore(db.collection('excerptFingerprints')),
    }),
  },
  extractors: { [EXCERPT_ALGORITHM]: excerptExtractor },
});
```

The Mongo store keeps one `{hash, manifestId}` document per fingerprint and creates two indexes on first use: `{hash: 1}` and a unique `{manifestId: 1, hash: 1}`. It queries with `$in` in batches of 30, which suits Firestore's MongoDB-compatible API.

To index texts signed before their manifests carried an excerpt binding, call `matcher.index(manifestId, excerptBindingValue(original))` for each stored original.
