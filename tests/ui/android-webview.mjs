import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

/**
 * El editor en un WebView, que es lo que hay debajo en Android.
 *
 * El andamio que comparten las pruebas del puerto: servir `dist-android` por
 * HTTP -un módulo de ES desde file:// lo bloquea el propio navegador- y
 * abrirlo en una ventana **sin preload**, que es la situación de un WebView:
 * no hay proceso principal al que llamar. Electron se usa sólo como navegador,
 * porque es el Chromium que esta máquina tiene instalado; nada del proceso
 * principal del editor se arranca.
 *
 * Necesita el empaquetado:
 *   npx vite build --config vite.config.android.ts
 */

export const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = join(RAIZ, 'dist-android');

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

/**
 * Abre el empaquetado de Android en una ventana sin preload.
 *
 * `tactil` emula un dedo de verdad por CDP: puntero grueso, sin hover y cinco
 * dedos. No es un detalle - la aplicación mira `(pointer: coarse)` para decidir
 * los tamaños mínimos de los botones y para no tapar la página con una
 * transición de vista mientras monta el editor.
 *
 * El perfil se borra en cada arranque: el OPFS y los recientes se quedarían de
 * una ejecución a la siguiente, y las pruebas que cuentan proyectos o ficheros
 * contarían los de ayer.
 */
export async function abrirWebView({ carpeta, ancho = 390, alto = 844, tactil = true } = {}) {
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error('Falta dist-android: npx vite build --config vite.config.android.ts');
    process.exit(1);
  }
  const trabajo = join(RAIZ, '.ui-tmp', carpeta);
  mkdirSync(trabajo, { recursive: true });

  const servidor = createServer((peticion, respuesta) => {
    const ruta = join(DIST, decodeURIComponent(new URL(peticion.url, 'http://x').pathname));
    if (!ruta.startsWith(DIST) || !existsSync(ruta)) {
      respuesta.writeHead(404).end();
      return;
    }
    respuesta.writeHead(200, { 'Content-Type': TIPOS[extname(ruta)] ?? 'application/octet-stream' });
    respuesta.end(readFileSync(ruta));
  });
  await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
  const puerto = servidor.address().port;

  // Un proceso principal de tres líneas: una ventana, sin preload, sin nada. Es
  // a propósito que no se parezca al del editor - lo que se prueba es que el
  // pintor no lo necesita.
  const arranque = join(trabajo, 'main.cjs');
  writeFileSync(
    arranque,
    `const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: ${ancho}, height: ${alto}, webPreferences: { sandbox: true } });
  win.loadURL('http://127.0.0.1:${puerto}/index.html');
});
`,
    'utf8',
  );
  const perfil = join(trabajo, 'profile');
  rmSync(perfil, { recursive: true, force: true });

  const app = await electron.launch({
    args: [`--user-data-dir=${perfil}`, arranque],
    cwd: RAIZ,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', ELECTRON_RUN_AS_NODE: undefined, SCF_BACKGROUND: '1' },
  });
  const window = await app.firstWindow();
  const errores = [];
  window.on('pageerror', (error) => errores.push(error.message));

  if (tactil) {
    const cdp = await app.context().newCDPSession(window);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }

  return {
    app,
    window,
    errores,
    trabajo,
    async cerrar() {
      await app.close().catch(() => undefined);
      servidor.close();
    },
  };
}

/**
 * Esperar a algo que hay que preguntarle a la página.
 *
 * `waitForFunction` con una función `async` da por cierta la promesa misma, no
 * lo que devuelve: así una comprobación de guardado pasaba siempre, incluso sin
 * haber guardado nada. Esto pregunta, mira la respuesta y devuelve lo que vale.
 */
export async function esperarValor(fn, ms = 30_000, paso = 250) {
  const fin = Date.now() + ms;
  for (;;) {
    const valor = await fn();
    if (valor) return valor;
    if (Date.now() > fin) return null;
    await new Promise((listo) => setTimeout(listo, paso));
  }
}

/** El marcador de resultados que comparten las pruebas. */
export function marcador() {
  const hechas = [];
  return {
    hechas,
    check(nombre, pasa, detalle = '') {
      hechas.push(Boolean(pasa));
      console.log(`   ${pasa ? 'PASS' : 'FAIL'}  ${nombre}${detalle ? `  (${detalle})` : ''}`);
    },
    terminar() {
      const bien = hechas.filter(Boolean).length;
      console.log(`\n${bien}/${hechas.length} passed`);
      process.exit(bien === hechas.length ? 0 : 1);
    },
  };
}
