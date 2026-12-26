import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { archivosDe, motivo } from '../scripts/datos-recientes.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/datos-recientes.mjs', import.meta.url));

// Repositorio mínimo: una recolección que importa un módulo, y datos recién recolectados.
function repo(horas = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recientes-'));
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  put('scripts/collect-data.mjs', "import { a } from '../docs/js/a.js';\n");
  put('docs/js/a.js', "export { b as a } from './b.js';\n");
  put('docs/js/b.js', 'export const b = 1;\n');
  put('docs/js/vista.js', 'export const v = 1;\n');
  put('site/data/fuente/indice.json', JSON.stringify({ generated: new Date(Date.now() - horas * 36e5).toISOString() }));
  put('site/data/fuente/datos/x.json', '{"x":1}');
  execFileSync('node', [SCRIPT, 'guardar', 'site'], { cwd: dir });
  fs.rmSync(path.join(dir, 'site'), { recursive: true });
  return { dir, put, usar: () => spawnSync('node', [SCRIPT, 'usar', 'site'], { cwd: dir }).status, hay: (f) => fs.existsSync(path.join(dir, f)) };
}

test('datos recientes: un cambio en la página publica los mismos datos', () => {
  const r = repo();
  r.put('docs/js/vista.js', 'export const v = 2;\n');
  assert.equal(r.usar(), 0);
  assert.equal(fs.readFileSync(path.join(r.dir, 'site/data/fuente/datos/x.json'), 'utf8'), '{"x":1}');
});

test('datos recientes: se recolecta si cambió algo que usa la recolección', () => {
  const r = repo();
  r.put('docs/js/b.js', 'export const b = 2;\n');
  assert.equal(r.usar(), 1);
  assert.equal(r.hay('site'), false);
});

test('datos recientes: se recolecta si son viejos o no hay', () => {
  assert.equal(repo(6.1).usar(), 1);
  const r = repo();
  fs.rmSync(path.join(r.dir, '.publicado'), { recursive: true });
  assert.equal(r.usar(), 1);
  const ahora = Date.now();
  assert.equal(motivo({ generado: new Date(ahora - 5.9 * 36e5).toISOString(), huella: 'h' }, 'h', ahora), null);
  assert.ok(motivo({ generado: 'mal', huella: 'h' }, 'h', ahora));
});

test('datos recientes: la huella cubre todo lo que importa la recolección', () => {
  const files = archivosDe('scripts/collect-data.mjs').map((f) => path.relative('.', f));
  for (const f of ['scripts/collect-data.mjs', 'extension/sources/flashscore.js', 'extension/lib/net.js', 'docs/js/data-format.js']) assert.ok(files.includes(f), f);
});
