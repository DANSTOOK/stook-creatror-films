import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

/**
 * El editor sin Electron debajo: `node tests/ui/android-arranque.mjs`
 *
 * Carga lo que `vite.config.android.ts` compila - el pintor con el puente de
 * src/android en lugar del preload - en una ventana **sin preload**, que es la
 * situación de un WebView de Android: no hay proceso principal al que llamar.
 *
 * Se usa Electron sólo como navegador, porque es el Chromium que esta máquina
 * tiene instalado; nada del proceso principal del editor se arranca. La página
 * se sirve por HTTP y no por file://, porque un módulo de ES cargado desde
 * file:// lo bloquea el propio navegador.
 *
 * Lo que comprueba:
 *
 *   1. que arranca: la pantalla de inicio se dibuja entera;
 *   2. que ningún miembro de FilmoraApi que el pintor llama se queda fuera del
 *      reparto - un 'ninguno' significa que el nombre del preload y el del
 *      puente se han separado, que fue el fallo del primer arranque;
 *   3. que lo único que se rechaza es lo clasificado como nativo, y que es el
 *      almacenamiento: lo que la Fase 1 tiene que resolver;
 *   4. que la forma se respeta - los avisos de ida no devuelven promesa - y que
 *      por tanto no hay ni un error en la página.
 *
 * Necesita el empaquetado de Android:
 *   npx vite build --config vite.config.android.ts
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dist = join(root, 'dist-android');

const checks = [];
const check = (name, passed, detail = '') => {
  checks.push(Boolean(passed));
  console.log(`   ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.glsl': 'text/plain',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

async function main() {
  if (!existsSync(join(dist, 'index.html'))) {
    console.error('Falta dist-android: npx vite build --config vite.config.android.ts');
    process.exit(1);
  }

  const server = createServer((peticion, respuesta) => {
    const ruta = join(dist, decodeURIComponent(new URL(peticion.url, 'http://x').pathname));
    if (!ruta.startsWith(dist) || !existsSync(ruta)) {
      respuesta.writeHead(404).end();
      return;
    }
    respuesta.writeHead(200, { 'Content-Type': TIPOS[extname(ruta)] ?? 'application/octet-stream' });
    respuesta.end(readFileSync(ruta));
  });
  await new Promise((listo) => server.listen(0, '127.0.0.1', listo));
  const puerto = server.address().port;

  // Un proceso principal de tres líneas: una ventana, sin preload, sin nada.
  // Es a propósito que no se parezca al del editor - lo que se prueba es que
  // el pintor no lo necesita.
  const arranque = join(root, '.ui-tmp', 'android-arranque', 'main.cjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(dirname(arranque), { recursive: true });
  writeFileSync(
    arranque,
    `const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: 390, height: 844, webPreferences: { sandbox: true } });
  win.loadURL('http://127.0.0.1:${puerto}/index.html');
});
`,
    'utf8',
  );

  const app = await electron.launch({
    args: [`--user-data-dir=${join(root, '.ui-tmp', 'android-arranque', 'profile')}`, arranque],
    cwd: root,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', ELECTRON_RUN_AS_NODE: undefined, SCF_BACKGROUND: '1' },
  });

  const errores = [];
  try {
    const window = await app.firstWindow();
    window.on('pageerror', (error) => errores.push(error.message));

    const titulo = window.getByRole('heading', { name: /STOOK CREATOR FILMS/ });
    await titulo.waitFor({ timeout: 30_000 });
    check('el editor arranca sin proceso principal: la pantalla de inicio se dibuja', await titulo.isVisible());

    // Los mandos que prueban que es la pantalla de verdad y no un esqueleto.
    const enBlanco = window.getByRole('button', { name: /Blank project|Proyecto en blanco/ });
    const formatos = await window.getByRole('radio').count();
    check('con sus mandos', (await enBlanco.count()) === 1 && formatos >= 4, `${formatos} formas`);

    // Que el puente esté puesto, y que sea el puente y no un preload.
    const hayPuente = await window.evaluate(() => typeof window.__scfPuente?.resumen === 'function');
    check('window.filmora es el puente de Android', hayPuente);

    await window.waitForTimeout(1500);
    const resumen = await window.evaluate(() => window.__scfPuente.resumen());
    const nombres = resumen.miembros.map((m) => m.nombre);
    console.log(`   —  el arranque llama a ${resumen.miembros.length} miembros de FilmoraApi, ${resumen.total} veces`);
    for (const m of resumen.miembros) console.log(`      ${m.nombre}  ${m.monton}/${m.respuesta}  x${m.veces}`);

    const fuera = resumen.miembros.filter((m) => m.monton === 'ninguno');
    check(
      'ningún miembro se queda fuera del reparto',
      fuera.length === 0,
      fuera.length ? fuera.map((m) => m.nombre).join(', ') : 'los nombres del preload y del puente siguen juntos',
    );

    const rechazados = resumen.miembros.filter((m) => m.respuesta === 'rechazada');
    check(
      'lo único que se rechaza está clasificado como nativo',
      rechazados.every((m) => m.monton === 'nativo'),
      rechazados.map((m) => `${m.nombre}:${m.monton}`).join(', ') || 'nada se rechaza',
    );
    check(
      'y lo que falta es el almacenamiento, que es el problema de la Fase 1',
      rechazados.length > 0 && rechazados.every((m) => /^projects|^fs|^open|^relink/.test(m.nombre)),
      rechazados.map((m) => m.nombre).join(', '),
    );

    // La forma: un aviso de ida no devuelve promesa. Si la devolviera, el
    // pintor la soltaría sin capturar y la página tendría un error.
    const avisos = resumen.miembros.filter((m) => m.respuesta === 'callada');
    check('los avisos de ida se contestan con silencio, no con una promesa rota', avisos.length > 0, nombres.filter((n) => avisos.some((a) => a.nombre === n)).join(', '));

    const suscripciones = resumen.miembros.filter((m) => m.respuesta === 'suscripcion');
    check('y las suscripciones devuelven su función de cancelar', suscripciones.length > 0, suscripciones.map((m) => m.nombre).join(', '));

    check('ni un error en la página', errores.length === 0, errores.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }

  const pasadas = checks.filter(Boolean).length;
  console.log(`\n${pasadas}/${checks.length} passed`);
  process.exit(pasadas === checks.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
