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
export async function abrirWebView({ carpeta, ancho = 390, alto = 844, tactil = true, tour = false } = {}) {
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
  /*
    Que la página sepa que esto es una prueba.

    El recorrido de bienvenida se abre solo la primera vez y se pone por
    encima de todo; con el aplicativo recién instalado en una ventana limpia,
    eso es exactamente lo que hay. El puente lo lee de la dirección porque
    aquí no hay preload que le pase nada, y porque un teléfono de verdad nunca
    abre el index con una consulta detrás. Con SCF_TOUR=1 se deja salir, que
    es como se mira.
  */
  const automatizado = tour || process.env.SCF_TOUR === '1' ? '' : '?automatizado=1';

  const arranque = join(trabajo, 'main.cjs');
  writeFileSync(
    arranque,
    `const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: ${ancho}, height: ${alto}, webPreferences: { sandbox: true } });
  win.loadURL('http://127.0.0.1:${puerto}/index.html${automatizado}');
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

/**
 * Las dos barridas que se le hacen a cada parada de un recorrido: lo que no
 * acierta un dedo y lo que no se puede alcanzar.
 *
 * Viven aquí porque las usan dos baterías -el teléfono y la tableta- y porque
 * cada una de las dos nació de algo que se dijo del aparato de verdad; tener
 * dos copias de eso es tener una que se queda atrás.
 *
 * Devuelve los dos sacos sin tocar: cada batería decide cuándo los mira y con
 * qué los compara.
 */
export function sondasDeDedo(window) {
  // Con AGARRADERAS=1 cada agarradera corta se apunta con el porqué.
  const detalle = Boolean(process.env.AGARRADERAS);
  /*
    Lo que mide un dedo: 40 px.

    El suelo de la aplicación es 44 px con puntero grueso (`h-control`) y 40 el
    denso (`h-control-dense`); por debajo de 40 no se acierta. Esto lo mide en
    cada parada del recorrido, porque medirlo en una sola pantalla fue
    exactamente lo que dejó pasar las cuatro agarraderas cortas del diálogo de
    exportación.

    Se miden sólo las que se ven: lo de tamaño cero está plegado o es el
    `<input type=file>` escondido, y una agarradera que no está en pantalla no
    la falla nadie.
  */
  /*
    Contenido que no se puede alcanzar.

    El fallo de una pantalla de teléfono no es que algo se salga -el armazón de
    la aplicación lleva `overflow: hidden` y lo recorta todo, comprobado con un
    intruso de 600 px que no asomó ni un píxel-, es que lo recortado no se pueda
    traer. Fue literalmente lo que se dijo de la pantalla de inicio: «para
    cambiar el idioma en este modo aparece hasta abajo y no se puede mover».

    Así que se busca lo contrario: cajas altas con contenido por debajo del
    borde y `overflow-y` en `hidden`, que es contenido que no existe para quien
    la usa. `scrollHeight > clientHeight` sigue siendo cierto bajo `hidden` -eso
    ya engañó antes-, así que hay que mirar el estilo calculado y no el tamaño.

    Sólo cajas de más de 80 px y con más de 24 escondidos: una fila de texto
    recortada con puntos suspensivos también desborda, y ésa está bien.
  */
  const inalcanzable = new Map();
  const mirarAlcance = async (donde) => {
    const presos = await window.evaluate(() => {
      const salida = [];
      for (const e of document.querySelectorAll('body *')) {
        const caja = e.getBoundingClientRect();
        if (caja.height < 80) continue;
        const escondido = e.scrollHeight - e.clientHeight;
        if (escondido <= 24) continue;
        const estilo = getComputedStyle(e);
        if (!/hidden|clip/.test(estilo.overflowY)) continue;
        // Lo que importa es que haya algo que tocar ahí abajo.
        const sitios = e.querySelectorAll('button, input, select, summary, a[href], [role="tab"], [role="radio"], [role="option"]');
        let perdidos = 0;
        const quienes = [];
        for (const s of sitios) {
          const c = s.getBoundingClientRect();
          if (c.height > 0 && c.top > caja.bottom - 2) {
            perdidos += 1;
            if (quienes.length < 3) quienes.push(s.dataset?.testid ?? s.getAttribute('aria-label') ?? (s.textContent ?? '').trim().slice(0, 18) ?? s.tagName);
          }
        }
        if (perdidos === 0) continue;
        const nombre = e.dataset?.testid ?? (typeof e.className === 'string' ? e.className.split(' ')[0] : '') ?? e.tagName;
        salida.push(String(nombre || e.tagName).slice(0, 28) + ': ' + perdidos + ' sin alcance (' + quienes.join(', ') + '), ' + escondido + 'px escondidos');
      }
      return salida;
    });
    for (const preso of presos) inalcanzable.set(donde + ' ' + preso, true);
  };
  const cortas = new Map();
  const medir = (selector) =>
    window.evaluate(([sel, conDetalle]) => {
      const raiz = sel ? document.querySelector(sel) : document.body;
      if (!raiz) return [];
      const salida = [];
      const sitios = raiz.querySelectorAll(
        'button, select, summary, [role="radio"], [role="tab"], [role="switch"], [role="option"], input:not([type="file"]):not([type="hidden"])',
      );
      for (const e of sitios) {
        if (e.closest('[aria-hidden="true"]')) continue;
        // El nombre de una pista se dejó en 32 px a propósito: la fila mide 96 y
        // la comparte con el ojo, el altavoz y el candado, que son el suelo ahí.
        if (e.matches('.track-head-name, [data-testid^="track-name"]')) continue;
        // Una casilla o un interruptor se encienden tocando su etiqueta, que es
        // lo que hace cualquiera: el objetivo es la fila, no el cuadrito.
        const caja = e.matches('input[type="checkbox"], input[type="radio"]') ? e.closest('label') ?? e : e;
        const c = caja.getBoundingClientRect();
        if (c.width < 1 || c.height < 1) continue;
        // La altura de la maquetación, no la de la pantalla: lo que se mide es si
        // el mando tiene el tamaño que acierta un dedo, y un muelle de entrada o
        // de salida lo escala un momento -la X de un aviso, de 40 px, medía 38
        // debajo de un `matrix(0.96)` que dura lo que dura la animación-. Lo que
        // se ve en pantalla lo decide `getBoundingClientRect`; lo que mide el
        // mando, `offsetHeight`.
        const alto = caja.offsetHeight || Math.round(c.height);
        if (alto >= 40) continue;
        const nombre = e.dataset?.testid ?? e.getAttribute('aria-label') ?? e.textContent?.trim().slice(0, 18) ?? e.tagName.toLowerCase();
        // Con AGARRADERAS=1 se apunta además por qué es corta, que es lo que
        // hace falta para arreglarla: lo que dice su estilo y si algo la escala.
        if (conDetalle) {
          const s = getComputedStyle(caja);
          let escala = 'ninguna';
          for (let n = caja; n; n = n.parentElement) {
            const tr = getComputedStyle(n).transform;
            if (tr && tr !== 'none') { escala = String(n.className).slice(0, 20) + ' ' + tr; break; }
          }
          salida.push(nombre + ':' + alto + ' {alto:' + s.height + ' min:' + s.minHeight + ' caja:' + s.boxSizing + ' escala:' + escala + '}');
          continue;
        }
        salida.push(nombre + ':' + alto);
      }
      return salida;
    }, [selector, detalle]);

  /*
    Hasta que se pare, y no antes.

    Todo lo que aparece -un diálogo, un aviso, un panel- entra con un muelle que
    lo escala, y una caja de 40 px medida a media entrada da 38. Pasó dos veces:
    con los dos botones del diagnóstico, que a los 2 s todavía daban 38 y a los
    2,6 daban 40, y con la X de un aviso. Medir dos veces seguidas no bastaba,
    porque un muelle lento da 38 las dos.

    Así que lo que sale corto se vuelve a medir hasta que repita la misma altura
    dos veces -ya quieto- o se acabe el plazo, y sólo entonces se apunta. Lo que
    está quieto desde el principio no espera nada: el caso normal es una medición
    y se acabó.
  */
  const medirAgarraderas = async (donde, dentroDe) => {
    let flacas = await medir(dentroDe ?? null);
    if (flacas.length === 0) {
      await mirarAlcance(donde);
      return;
    }
    let anterior = new Map(flacas.map((f) => [f.split(':')[0], f]));
    for (let intento = 0; intento < 5; intento += 1) {
      await window.waitForTimeout(700);
      const ahora = new Map((await medir(dentroDe ?? null)).map((f) => [f.split(':')[0], f]));
      // Quieto: los mismos nombres con las mismas alturas que la vez anterior.
      const quieto = ahora.size === anterior.size && [...ahora].every(([n, v]) => anterior.get(n) === v);
      anterior = ahora;
      if (quieto) break;
    }
    for (const flaca of anterior.values()) cortas.set(donde + ' ' + flaca, true);
    await mirarAlcance(donde);
  };

  return { medirAgarraderas, cortas, inalcanzable };
}
