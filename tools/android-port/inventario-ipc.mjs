import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = 'C:/Users/defaultuser0/Desktop/Nueva carpeta/filmora-engine/';

// 1. Los canales declarados.
const ipcSrc = readFileSync(root + 'src/shared/types/ipc.ts', 'utf8');
// Sólo lo que hay DENTRO de 'export const IPC = {...}': el fichero tiene más
// objetos, y la primera versión contó 'device', 'language' y 'sex' como canales.
const bloque = ipcSrc.slice(ipcSrc.indexOf('export const IPC = {'));
const fin = bloque.indexOf('\n} as const');
const canales = [...bloque.slice(0, fin).matchAll(/^\s{2}([a-zA-Z][a-zA-Z0-9]*):\s*'([^']+)'/gm)]
  .map(([, clave, nombre]) => ({ clave, nombre }));

// 2. Todos los ficheros .ts/.tsx del proyecto, por zona.
const ficheros = [];
const anda = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { anda(p); continue; }
    if (/\.(ts|tsx)$/.test(name)) ficheros.push({ p, texto: readFileSync(p, 'utf8') });
  }
};
anda(root + 'src');

const esPrincipal = (p) => /[\\/]src[\\/]main[\\/]/.test(p);
const esPintor = (p) => /[\\/]src[\\/]renderer[\\/]/.test(p);
const rel = (p) => p.slice(root.length).replace(/\\/g, '/');

for (const c of canales) {
  const usoClave = new RegExp(`IPC\\.${c.clave}\\b`);
  c.registradoEn = ficheros
    .filter((f) => esPrincipal(f.p) && new RegExp(`ipcMain\\.[a-zA-Z]+\\(\\s*IPC\\.${c.clave}\\b`).test(f.texto))
    .map((f) => rel(f.p));
  c.enviadoDesdePrincipal = ficheros
    .filter((f) => esPrincipal(f.p) && new RegExp(`(webContents|win|window|target)[^\\n]*\\.send\\(\\s*IPC\\.${c.clave}\\b`).test(f.texto))
    .map((f) => rel(f.p));
  c.usadoEnPintor = ficheros.filter((f) => esPintor(f.p) && usoClave.test(f.texto)).map((f) => rel(f.p));
  c.otros = ficheros.filter((f) => !esPrincipal(f.p) && !esPintor(f.p) && usoClave.test(f.texto)).map((f) => rel(f.p));
}

const sinRegistrar = canales.filter((c) => c.registradoEn.length === 0 && c.enviadoDesdePrincipal.length === 0);
console.log('canales declarados:', canales.length);
console.log('registrados con ipcMain:', canales.filter((c) => c.registradoEn.length).length);
console.log('sólo main -> renderer (.send):', canales.filter((c) => !c.registradoEn.length && c.enviadoDesdePrincipal.length).length);
console.log('ni registrados ni enviados:', sinRegistrar.length, sinRegistrar.map((c) => c.clave).join(', '));
console.log();
const porFichero = new Map();
for (const c of canales) {
  const donde = c.registradoEn[0] ?? c.enviadoDesdePrincipal[0] ?? '(ninguno)';
  porFichero.set(donde, (porFichero.get(donde) ?? 0) + 1);
}
console.log('por fichero del proceso principal:');
for (const [f, n] of [...porFichero].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${f}`);

writeFileSync(root + '.ui-tmp/canales.json', JSON.stringify(canales, null, 2));
