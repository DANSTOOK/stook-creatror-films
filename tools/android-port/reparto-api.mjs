import { readFileSync, writeFileSync } from 'node:fs';

/*
  El reparto que lee el puente de Android, sacado del preload de Electron.

  Por qué del preload y no del inventario de canales: no son la misma lista.
  El inventario está indexado por la clave del canal (`windowFullScreen`), y el
  pintor no llama a eso - llama al miembro de `FilmoraApi`, que a veces se llama
  distinto (`setWindowFullScreen`). Adivinar el puente desde las claves dejó
  tres miembros sin clasificar en el primer arranque, y dos de ellos reventando.

  Y hace falta una segunda cosa que sólo el preload sabe: la **forma**. Un
  miembro hecho con `ipcRenderer.invoke` devuelve una promesa, uno hecho con
  `send` devuelve `undefined` - es un aviso de ida, nadie lo espera - y uno
  hecho con `on` devuelve la función que cancela la suscripción. Un puente que
  devuelva una promesa rechazada donde el de verdad devuelve `undefined` no
  imita al preload: rompe la aplicación, que es justo lo que pasó con
  `menuState` y `setWindowFullScreen`.
*/

const root = 'C:/Users/defaultuser0/Desktop/Nueva carpeta/filmora-engine/';
const preload = readFileSync(root + 'src/main/preload.ts', 'utf8');
const canales = JSON.parse(readFileSync(root + 'docs/android-ipc-inventory.json', 'utf8'));
const montonDe = new Map(canales.map((c) => [c.clave, c.cubo]));

/*
  `  miembro: (lo que sea) => ... ipcRenderer.invoke|send|on(IPC.clave`

  La llamada no siempre está en la misma línea que el nombre: cuando la firma
  es larga, el preload la parte en dos. La primera versión de esto sólo miraba
  la línea del nombre, y por eso **cuatro miembros se quedaron fuera del
  reparto entero** - `projectsCreate`, `openProject`, `saveProjectAs` y
  `resolveExportTarget` -, que es precisamente la clase de fallo que este
  generador existe para evitar: el puente los daba por desconocidos
  (monton 'ninguno') y la prueba de arranque sólo lo cazaba si el arranque los
  llamaba. Ahora se mira hasta el siguiente miembro.
*/
const miembros = new Map();
const lineasPreload = preload.split(/\r?\n/);
for (let i = 0; i < lineasPreload.length; i += 1) {
  const m = /^\s{2}([a-zA-Z][a-zA-Z0-9]*):/.exec(lineasPreload[i]);
  if (!m) continue;
  let llamada = null;
  for (let j = i; j < lineasPreload.length; j += 1) {
    // Hasta el siguiente miembro: lo que haya después ya no es de éste.
    if (j > i && /^\s{2}[a-zA-Z][a-zA-Z0-9]*[:(]/.test(lineasPreload[j])) break;
    llamada = /ipcRenderer\.(invoke|send|on)\(\s*IPC\.([a-zA-Z][a-zA-Z0-9]*)/.exec(lineasPreload[j]);
    if (llamada) break;
  }
  if (!llamada) continue;
  const [, forma, clave] = llamada;
  miembros.set(m[1], { forma, clave, monton: montonDe.get(clave) ?? 'nucleo' });
}

// Los que abarcan varias líneas (una suscripción con su `off`) o que no
// mencionan IPC en la misma línea del nombre: se buscan por bloque.
const bloques = [...preload.matchAll(/^\s{2}([a-zA-Z][a-zA-Z0-9]*)\((?:[^)]*)\)\s*\{([\s\S]*?)^\s{2}\},$/gm)];
for (const [, nombre, cuerpo] of bloques) {
  if (miembros.has(nombre)) continue;
  const llamada = /ipcRenderer\.(invoke|send|on)\(\s*IPC\.([a-zA-Z][a-zA-Z0-9]*)/.exec(cuerpo);
  if (!llamada) continue;
  const [, forma, clave] = llamada;
  miembros.set(nombre, { forma, clave, monton: montonDe.get(clave) ?? 'nucleo' });
}

const orden = [...miembros.entries()].sort(([a], [b]) => a.localeCompare(b));
const cuenta = { invoke: 0, send: 0, on: 0 };
for (const [, v] of orden) cuenta[v.forma] += 1;
console.log('miembros de FilmoraApi encontrados en el preload:', orden.length);
console.log('  invoke (devuelven promesa):', cuenta.invoke);
console.log('  send   (devuelven void)   :', cuenta.send);
console.log('  on     (devuelven cancelar):', cuenta.on);
const distinto = orden.filter(([n, v]) => n !== v.clave);
console.log(`\nmiembros cuyo nombre NO es la clave del canal: ${distinto.length}`);
for (const [n, v] of distinto) console.log(`  ${n} -> IPC.${v.clave}`);

const lineas = orden
  .map(([nombre, v]) => `  ${nombre}: ['${v.monton}', '${v.forma}'],`)
  .join('\n');

writeFileSync(
  root + 'src/android/reparto.generated.ts',
  `/*
 * GENERADO por tools/android-port/reparto-api.mjs. No se edita a mano.
 *
 * Cada miembro de FilmoraApi que el preload de Electron implementa, con dos
 * cosas: en qué montón cayó su canal al contar los 166 contra lo que la Fase 1
 * entrega, y qué **forma** tiene.
 *
 *   nucleo - hace falta y se puede contestar dentro del WebView.
 *   nativo - hace falta y el WebView no lo sustituye: falta escribirlo.
 *   apagar - la Fase 1 no lo promete.
 *
 *   invoke - devuelve una promesa.
 *   send   - devuelve undefined: es un aviso de ida y nadie lo espera.
 *   on     - devuelve la función que cancela la suscripción.
 *
 * La forma importa tanto como el montón: devolver una promesa rechazada donde
 * el preload devuelve undefined rompe la aplicación en vez de degradarla.
 */
export type Monton = 'nucleo' | 'nativo' | 'apagar';
export type Forma = 'invoke' | 'send' | 'on';

export const REPARTO: Readonly<Record<string, readonly [Monton, Forma]>> = {
${lineas}
};
`,
  'utf8',
);
console.log('\nescrito src/android/reparto.generated.ts');
