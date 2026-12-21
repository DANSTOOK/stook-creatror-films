import { readFileSync, writeFileSync } from 'node:fs';

const root = 'C:/Users/defaultuser0/Desktop/Nueva carpeta/filmora-engine/';
const canales = JSON.parse(readFileSync(root + '.ui-tmp/canales.json', 'utf8'));

/*
  Tres cubos, y el criterio es lo que la Fase 1 promete entregar:
  importar, cortar, color, títulos y exportar 1080p H.264. Lo que el propio
  documento deja fuera (Directo, matting, segundo monitor) no se cuenta.

    nucleo  - sin esto el editor no abre o no entrega la Fase 1.
    apagar  - función que la Fase 1 no promete: se apaga y ya.
    nativo  - hace falta en la Fase 1 Y no hay equivalente en el WebView:
              es código Rust/JNI de verdad, no un puerto de TypeScript.
*/
const porPrefijo = {
  dialog: ['nativo', 'Elegir archivos en Android es el SAF, no un cuadro de diálogo de escritorio.'],
  fs: ['nativo', 'Leer y escribir en el almacenamiento del usuario pasa por el SAF.'],
  projects: ['nativo', 'Guardar el proyecto es escribir en disco: SAF, o la carpeta privada de la app.'],
  export: ['nativo', 'Hoy es ffmpeg. En el teléfono hay codificador por hardware por WebCodecs (medido), pero escribir el archivo y mezclar siguen siendo nativos.'],
  media: ['nativo', 'Servir el medio al pintor y analizarlo (silencios, escenas, picos) es ffmpeg y protocolo propio.'],
  content: ['nucleo', 'Picos y miniaturas de la línea de tiempo: el trabajo es cálculo, puede vivir en el pintor o en un worker.'],
  app: ['nucleo', 'El armazón: estado del documento, apariencia, portapapeles, cerrar guardando, menú.'],
  log: ['nucleo', 'Escribir el registro en la carpeta privada de la app no necesita permisos.'],
  gpu: ['nucleo', 'En Android no hay preferencia de GPU que elegir: se responde con lo que haya y basta.'],
  relink: ['nativo', 'Volver a encontrar un archivo perdido es recorrer el almacenamiento.'],
  drop: ['apagar', 'Arrastrar archivos desde el escritorio no existe en un teléfono.'],
  templates: ['nucleo', 'Plantillas: leer y escribir JSON en la carpeta privada.'],
  compound: ['nucleo', 'Un canal suelto del editor.'],
  anim: ['apagar', 'Importar y guardar Lottie no está en lo que promete la Fase 1.'],
  proxies: ['apagar', 'Los proxies son ffmpeg de fondo; la Fase 1 edita el original.'],
  captions: ['apagar', 'Whisper entero, con su descarga de modelos. Fase 3.'],
  tts: ['apagar', 'Las voces, con su descarga de modelos. Fase 3.'],
  mattes: ['apagar', 'Matting: el propio documento lo deja fuera de la Fase 1.'],
  live: ['apagar', 'Directo y RTMP: fuera, dicho ya en §5.'],
  capture: ['apagar', 'Grabar la pantalla es MediaProjection. Fase 3.'],
  youtube: ['apagar', 'Publicar en YouTube no es editar.'],
  'cloud-backup': ['apagar', 'Copia en la nube: fuera de la Fase 1.'],
  photos: ['apagar', 'La fototeca del sistema es otro proveedor en Android.'],
};

// Excepciones por canal, donde el prefijo miente.
const excepciones = {
  mediaUrl: ['nativo', 'Es el protocolo media:// que sirve cada archivo al pintor: sin esto no se ve nada.'],
  saveStill: ['apagar', 'Exportar un fotograma suelto no está en la Fase 1.'],
  saveSticker: ['apagar', 'Lo mismo.'],
  findSound: ['apagar', 'Buscador de sonidos: fuera.'],
  saveSound: ['apagar', 'Fuera.'],
  trackObject: ['apagar', 'Seguimiento de objetos: fuera.'],
  detectBeats: ['apagar', 'Detección de ritmo: fuera de la Fase 1.'],
  detectScenes: ['apagar', 'Detección de escenas: fuera de la Fase 1.'],
};

for (const c of canales) {
  const prefijo = c.nombre.split(':')[0];
  const [cubo, razon] = excepciones[c.clave] ?? porPrefijo[prefijo] ?? ['nucleo', 'Sin clasificar.'];
  c.cubo = cubo;
  c.razon = razon;
  c.prefijo = prefijo;
}

const cuenta = (q) => canales.filter((c) => c.cubo === q).length;
console.log('TOTAL', canales.length);
for (const q of ['nucleo', 'nativo', 'apagar']) console.log(` ${q}: ${cuenta(q)}`);
console.log();
console.log('lo que hay que escribir en nativo, por grupo:');
const nat = new Map();
for (const c of canales.filter((x) => x.cubo === 'nativo')) nat.set(c.prefijo, (nat.get(c.prefijo) ?? 0) + 1);
for (const [p, n] of [...nat].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${p}:`);
console.log();
console.log('lo que se apaga, por grupo:');
const off = new Map();
for (const c of canales.filter((x) => x.cubo === 'apagar')) off.set(c.prefijo, (off.get(c.prefijo) ?? 0) + 1);
for (const [p, n] of [...off].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${p}:`);

writeFileSync(root + 'docs/android-ipc-inventory.json', JSON.stringify(canales, null, 2));

/*
  Y el mismo reparto como módulo de TypeScript, que es lo que lee el puente de
  Android en src/android/bridge.ts. Se genera en vez de escribirse a mano para
  que no haya dos listas que puedan discrepar: el inventario manda.
*/
const lineas = canales
  .map((c) => `  ${c.clave}: '${c.cubo}',`)
  .join('\n');
writeFileSync(
  root + 'src/android/reparto.generated.ts',
  `/*
 * GENERADO por tools/android-port/clasifica-ipc.mjs. No se edita a mano.
 *
 * Para cada miembro de FilmoraApi, en qué montón cayó al contar los 166
 * canales contra lo que la Fase 1 promete entregar:
 *
 *   nucleo - hace falta y se puede hacer aquí dentro.
 *   nativo - hace falta y el WebView no lo sustituye: falta escribirlo.
 *   apagar - la Fase 1 no lo promete.
 */
export type Monton = 'nucleo' | 'nativo' | 'apagar';

export const REPARTO: Readonly<Record<string, Monton>> = {
${lineas}
};
`,
  'utf8',
);
console.log('\nescrito src/android/reparto.generated.ts');
