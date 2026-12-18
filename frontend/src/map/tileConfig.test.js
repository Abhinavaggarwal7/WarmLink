import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OPENSTREETMAP_TILE_OPTIONS, OPENSTREETMAP_TILE_URL } from './tileConfig.js';

test('OpenStreetMap tiles use the public tile endpoint and a safe cross-origin referrer policy', () => {
  assert.equal(OPENSTREETMAP_TILE_URL, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.equal(OPENSTREETMAP_TILE_OPTIONS.referrerPolicy, 'strict-origin-when-cross-origin');
  assert.equal(OPENSTREETMAP_TILE_OPTIONS.maxZoom, 19);
  assert.match(OPENSTREETMAP_TILE_OPTIONS.attribution, /openstreetmap\.org\/copyright/);
  assert.match(OPENSTREETMAP_TILE_OPTIONS.attribution, /OpenStreetMap contributors/);
});

test('document referrer policy does not send callback paths or query parameters cross-origin', async () => {
  const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="referrer" content="strict-origin-when-cross-origin"\s*\/>/);
  assert.doesNotMatch(html, /content="no-referrer-when-downgrade"|content="unsafe-url"/);
});
