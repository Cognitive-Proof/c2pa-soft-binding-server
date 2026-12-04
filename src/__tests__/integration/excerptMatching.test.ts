/**
 * End-to-end: createServer() with the excerpt matcher and extractor. Run with
 * `npm run test:integration` after building the plugins.
 *
 * Stores a signed original, uploads a manifest whose excerpt soft binding is
 * the original's SHA-256 (the matcher indexes the original then), and finds
 * it from an un-watermarked excerpt posted to /matches/byContent.
 */
import type { RequestHandler } from 'express';
import request from 'supertest';
import {
  EXCERPT_ALGORITHM,
  excerptBindingValue,
  excerptExtractor,
  excerptMatcher,
} from '@cognitiveproof/softbinding-api-plugin-excerpt';
import { createServer } from '../../index';
import { createFakeDataStore } from '../helpers/fakeDataStore';
import { createFakeObjectStore } from '../helpers/fakeObjectStore';

const allowAll: RequestHandler = (_req, _res, next) => next();
const MANIFEST_ID = 'urn:c2pa:0b6c2a8e-6f1d-4a43-9d55-0d3d0f6f1a21';
const ORIGINAL = `The river town woke slowly that spring, its ferry idle and its market half
empty while the floodwater drained from the low fields beyond the mill. Merchants
who had waited out the winter in the hills came down with mules and carts.`;

function buildApp(bindingValue = excerptBindingValue(ORIGINAL)) {
  const originals = createFakeObjectStore();
  const app = createServer({
    dataStore: createFakeDataStore(),
    originalsStore: originals,
    auth: allowAll,
    docs: false,
    rateLimit: false,
    // Stands in for the c2pa-manifest reader: one excerpt soft-binding block.
    readManifest: () => ({
      manifestId: MANIFEST_ID,
      bindings: [{ alg: EXCERPT_ALGORITHM, value: bindingValue }],
    }),
    matchers: { [EXCERPT_ALGORITHM]: excerptMatcher({ originals }) },
    extractors: { [EXCERPT_ALGORITHM]: excerptExtractor },
  });
  return app;
}

async function storeOriginalAndManifest(app: ReturnType<typeof buildApp>) {
  const put = await request(app)
    .put(`/v1/originals/${MANIFEST_ID}`)
    .set('Content-Type', 'text/plain; charset=utf-8')
    .send(ORIGINAL);
  expect(put.status).toBe(204);
  return request(app)
    .post('/v1/manifests')
    .set('Content-Type', 'application/c2pa')
    .send(Buffer.from('manifest'));
}

function byContent(app: ReturnType<typeof buildApp>, text: string) {
  return request(app)
    .post(`/v1/matches/byContent?alg=${EXCERPT_ALGORITHM}`)
    .set('Content-Type', 'text/plain')
    .send(Buffer.from(text));
}

describe('excerpt soft bindings end to end', () => {
  it('indexes the original on upload and finds it from an excerpt', async () => {
    const app = buildApp();
    const upload = await storeOriginalAndManifest(app);
    expect(upload.status).toBe(200);
    expect(upload.body.manifestId).toBe(MANIFEST_ID);

    const found = await byContent(
      app,
      'floodwater drained from the low fields beyond the mill. Merchants who had waited',
    );
    expect(found.body).toEqual({
      matches: [{ manifestId: MANIFEST_ID, similarityScore: 100 }],
    });

    const algorithms = await request(app).get('/v1/services/supportedAlgorithms');
    expect(algorithms.body.fingerprints).toContainEqual({ alg: EXCERPT_ALGORITHM });

    expect((await request(app).delete(`/v1/manifests/${MANIFEST_ID}`)).status).toBe(204);
    const gone = await byContent(
      app,
      'floodwater drained from the low fields beyond the mill. Merchants who had waited',
    );
    expect(gone.body).toEqual({ matches: [] });
  });

  it('answers a too-short excerpt with no matches', async () => {
    const app = buildApp();
    await storeOriginalAndManifest(app);
    const res = await byContent(app, 'the low fields beyond the mill');
    expect(res.body).toEqual({ matches: [] });
  });

  it("refuses a manifest whose binding doesn't match the stored original", async () => {
    const app = buildApp(excerptBindingValue('a different text'));
    const upload = await storeOriginalAndManifest(app);
    expect(upload.status).toBe(400);
  });
});
