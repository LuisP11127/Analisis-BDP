// Datos de la última recolección (data/fuente), para publicar un cambio de la página sin
// volver a bajarlos (.github/workflows/pagina.yml).
//   node scripts/datos-recientes.mjs guardar [salida]  copia <salida>/data/fuente a .publicado
//   node scripts/datos-recientes.mjs usar [salida]     la copia de vuelta; termina con 1 si no
//                                                      sirve y hay que recolectar
// No sirve si tiene más de 6 horas o si cambió algún archivo que usa la recolección
// (scripts/collect-data.mjs y todo lo que importa).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_HORAS = 6;
const COLLECT = 'scripts/collect-data.mjs';

// Archivos que usa `entrada`: ella misma y sus importes relativos, también los de sus importes.
export function archivosDe(entrada) {
  const vistos = new Set();
  const ver = (file) => {
    if (vistos.has(file)) return;
    vistos.add(file);
    const code = fs.readFileSync(file, 'utf8');
    for (const [, ref] of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) ver(path.resolve(path.dirname(file), ref));
  };
  ver(path.resolve(entrada));
  return [...vistos].sort();
}

export function huella(entrada = COLLECT) {
  const h = crypto.createHash('sha256');
  for (const file of archivosDe(entrada)) h.update(path.relative('.', file)).update('\0').update(fs.readFileSync(file)).update('\0');
  return h.digest('hex');
}

// Por qué no sirven los datos guardados; null si sirven.
export function motivo({ generado, huella: guardada }, actual, ahora = Date.now()) {
  if (guardada !== actual) return 'cambió la recolección';
  const horas = (ahora - new Date(generado).getTime()) / 3600000;
  if (!(horas >= 0 && horas < MAX_HORAS)) return `tienen ${horas.toFixed(1)} horas`;
  return null;
}

function main([orden, salida = 'site']) {
  const fuente = path.resolve(salida, 'data/fuente');
  const copia = path.resolve('.publicado');
  const leer = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  if (orden === 'guardar') {
    const { generated } = leer(path.join(fuente, 'indice.json'));
    fs.rmSync(copia, { recursive: true, force: true });
    fs.cpSync(fuente, path.join(copia, 'fuente'), { recursive: true });
    fs.writeFileSync(path.join(copia, 'info.json'), JSON.stringify({ generado: generated, huella: huella() }));
    return 0;
  }
  if (orden !== 'usar') throw new Error('Uso: datos-recientes.mjs guardar|usar [salida]');
  if (!fs.existsSync(path.join(copia, 'info.json'))) {
    console.log('Sin datos guardados: se recolectan.');
    return 1;
  }
  const info = leer(path.join(copia, 'info.json'));
  const no = motivo(info, huella());
  if (no) {
    console.log(`Los datos guardados no sirven (${no}): se recolectan.`);
    return 1;
  }
  fs.rmSync(fuente, { recursive: true, force: true });
  fs.cpSync(path.join(copia, 'fuente'), fuente, { recursive: true });
  console.log(`Se publican los datos de ${info.generado}.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
