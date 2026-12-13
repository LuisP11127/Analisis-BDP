// Lectura y escritura de archivos en GitHub sin trabar la página.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fromBase64, getFile, toBase64 } from '../docs/js/github.js';

test('base64 de ida y vuelta (con tildes y eñes)', async () => {
  const text = JSON.stringify({ rows: [{ match: 'Atlético vs Peñarol', x: [1.5, -2] }] }).repeat(3000);
  const b64 = await toBase64(text);
  assert.equal(fromBase64(b64.replace(/.{60}/g, '$&\n')), text);
});

test('archivos grandes: se leen como texto (sin base64) y con su sha', async () => {
  const text = JSON.stringify({ rows: [{ match: 'Atlético vs Peñarol' }] });
  const size = new TextEncoder().encode(text).length;
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push(opts.headers.Accept);
    if (opts.headers.Accept === 'application/vnd.github.raw') return new Response(text, { status: 200 });
    return new Response(JSON.stringify({ sha: 'abc', size, content: '', encoding: 'none' }), { status: 200 });
  };
  try {
    assert.deepEqual(await getFile({ path: 'docs/data/entrenamiento/2026-12.json' }), { text, sha: 'abc' });
    assert.deepEqual(calls, ['application/vnd.github+json', 'application/vnd.github.raw']);
  } finally {
    globalThis.fetch = original;
  }
});
