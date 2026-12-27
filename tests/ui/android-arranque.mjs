import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
 *   4. que abrir un proyecto en blanco lleva al editor entero - visor y línea
 *      de tiempo - sin pedir un canal más que la pantalla de inicio;
 *   5. que se puede **importar un vídeo** sin una línea de código nativo: el
 *      selector del navegador, que en Android es el del propio sistema;
 *   6. que la forma se respeta - los avisos de ida no devuelven promesa - y que
 *      por tanto no hay ni un error en la página.
 *
 * Necesita el empaquetado de Android:
 *   npx vite build --config vite.config.android.ts
 */

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dist = join(root, 'dist-android');
const work = join(root, '.ui-tmp', 'android-arranque');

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

  // La ventana es de 1280x800 porque eso es lo que la Fase 1 entrega: una
  // tableta de 10" apaisada. El teléfono es la Fase 2, y allí los paneles van
  // plegados - la biblioteca ni siquiera está montada, que es otra prueba.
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
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { sandbox: true } });
  win.loadURL('http://127.0.0.1:${puerto}/index.html?automatizado=1');
});
`,
    'utf8',
  );

  // Desde cero: el perfil guarda el OPFS y los recientes entre ejecuciones, y
  // la prueba del viaje de ida y vuelta cuenta proyectos.
  const { rmSync } = await import('node:fs');
  rmSync(join(root, '.ui-tmp', 'android-arranque', 'profile'), { recursive: true, force: true });

  const app = await electron.launch({
    args: [`--user-data-dir=${join(root, '.ui-tmp', 'android-arranque', 'profile')}`, arranque],
    cwd: root,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', ELECTRON_RUN_AS_NODE: undefined, SCF_BACKGROUND: '1' },
  });

  const errores = [];
  try {
    const window = await app.firstWindow();
    window.on('pageerror', (error) => errores.push(error.message));

    /*
      Esperar algo que sólo se sabe preguntándole al puente.

      `waitForFunction` con una función `async` da por cierta la promesa misma,
      no lo que devuelve: la primera versión de la prueba de guardado pasaba
      siempre, incluso cuando no se había guardado nada. Esto pregunta y mira la
      respuesta.
    */
    const esperarA = async (fn, ms = 30_000) => {
      const fin = Date.now() + ms;
      for (;;) {
        if (await window.evaluate(fn)) return true;
        if (Date.now() > fin) return false;
        await window.waitForTimeout(250);
      }
    };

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
      'nada se rechaza en el arranque',
      rechazados.length === 0,
      rechazados.map((m) => `${m.nombre}:${m.monton}`).join(', ') || 'ni una llamada falla',
    );

    // El puente dice la verdad sobre sí mismo, y por eso el pintor toma sus
    // caminos de navegador en los 28 sitios que preguntan. Cuando decía que sí
    // había proceso principal, el arranque pedía diez miembros y tres fallaban;
    // diciendo que no, pide uno y no falla ninguno.
    check(
      'el pintor sabe que detrás no hay proceso principal',
      (await window.evaluate(() => window.filmora.native)) === false,
    );


    // Y el editor de verdad, que es lo que se quería saber: no la pantalla de
    // inicio, sino la mesa de montaje con su visor y su línea de tiempo.
    await enBlanco.click({ force: true, timeout: 30_000 });
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    const pistas = await window.evaluate(() =>
      [...document.querySelectorAll('*')].some((e) => /^Video 1$/.test(e.textContent ?? '')),
    );
    check('se abre el editor entero: visor y línea de tiempo', pistas, 'con sus pistas');

    const despues = await window.evaluate(() => window.__scfPuente.resumen());
    const nuevos = despues.miembros.filter((m) => !nombres.includes(m.nombre));
    check(
      'y abrirlo no necesita ni un canal más que la pantalla de inicio',
      nuevos.length === 0,
      nuevos.length ? nuevos.map((m) => m.nombre).join(', ') : `siguen siendo ${despues.miembros.length} miembros`,
    );

    // Y lo que de verdad decide si la Fase 1 es posible: meter un vídeo.
    // Ni diálogo del sistema ni ffmpeg ni proceso principal - el selector de
    // archivos del navegador, que en Android abre el del sistema, y el vídeo
    // decodificado por el propio WebView.
    mkdirSync(work, { recursive: true });
    // Con sonido, y no sólo imagen: un vídeo mudo no tiene onda que dibujar, y
    // con uno mudo la comprobación de la onda era un fallo inventado.
    const video = join(work, 'prueba-sonora.mp4');
    if (!existsSync(video)) {
      execFileSync(ffmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '3',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-shortest',
        video,
      ]);
    }

    // La biblioteca arranca plegada, y el selector vive dentro de ella: hasta
    // que no se abre, no está ni en el documento.
    await window.locator('[data-testid="toggle-media"]').click({ timeout: 30_000 });
    const entrada = window.locator('input[type="file"]').first();
    await entrada.waitFor({ state: 'attached', timeout: 30_000 });
    await entrada.setInputFiles(video);
    await window.waitForFunction(() => (window.__scfStore?.getState().assets.length ?? 0) > 0, null, { timeout: 60_000 });
    const medio = await window.evaluate(() => {
      const a = window.__scfStore.getState().assets[0];
      return { nombre: a.name, kind: a.kind, segundos: Math.round(a.durationSeconds * 10) / 10, ancho: a.width, alto: a.height };
    });
    check(
      'importa un vídeo sin una línea de código nativo',
      medio.kind === 'video' && medio.ancho === 640 && medio.alto === 360,
      `${medio.nombre}: ${medio.ancho}x${medio.alto}, ${medio.segundos} s`,
    );
    check('y lo mide bien: el WebView lo decodifica solo', Math.abs(medio.segundos - 3) <= 0.2, `${medio.segundos} s de 3`);

    /*
      Y lo que se VE del corte: su tira de fotogramas y su onda.

      Las dos las hace ffmpeg en el escritorio, por dos canales (`content:thumbs`
      y `content:peaks`) que aquí se rechazan. Y el interruptor que decidía si
      pedirlas miraba `typeof window.filmora.contentPeaks === 'function'`, que en
      un puente hecho con un Proxy contesta que sí a todo: se pedían, se
      rechazaban, y la línea de tiempo se quedaba en bloques de color liso.
      Ahora la tira se saca en la propia página y la onda sale del buffer que la
      reproducción descomprime de todas formas.
    */
    const mirarPintura = () =>
      window.evaluate(() => {
        const uri = window.__scfStore.getState().assets[0]?.uri;
        const medios = window.__scfMediaStore?.getState();
        const tira = uri ? medios?.filmstrips[uri] : undefined;
        const onda = uri ? medios?.waveforms[uri] : undefined;
        return {
          fotogramas: tira?.index?.times?.length ?? 0,
          ancho: tira?.index?.width ?? 0,
          alto: tira?.index?.height ?? 0,
          bytes: tira?.index?.data?.byteLength ?? 0,
          buckets: onda?.bucketCount ?? 0,
        };
      });
    // La onda la mide la reproducción al registrar el sonido, que tarda lo suyo:
    // se espera a las dos cosas, no a la primera que llegue.
    let pinta = null;
    for (const fin = Date.now() + 90_000; Date.now() < fin; ) {
      const d = await mirarPintura();
      if (d.fotogramas > 0 && d.buckets > 0) {
        pinta = d;
        break;
      }
      await window.waitForTimeout(500);
    }
    check(
      'el corte enseña lo que hay dentro: tira de fotogramas y onda, sin ffmpeg',
      Boolean(pinta),
      pinta
        ? `${pinta.fotogramas} fotogramas de ${pinta.ancho}x${pinta.alto} (${Math.round(pinta.bytes / 1024)} kB), ${pinta.buckets} cubos de onda`
        : 'no llegaron',
    );

    // Y de ahí a la línea de tiempo, que es la otra mitad de «importar y
    // cortar»: se usa el mismo camino que un dedo, el «+» de la ficha, porque
    // arrastrar no existe en una pantalla táctil.
    await window.locator('[data-testid="asset-add"]').first().click({ timeout: 30_000 });
    // project.clips es un mapa de id -> corte, no una lista ni un objeto por
    // pista: contar su length da undefined y hace creer que no se añadió nada.
    await window.waitForFunction(
      () => Object.keys(window.__scfStore?.getState().project.clips ?? {}).length > 0,
      null,
      { timeout: 30_000 },
    );
    const enLinea = await window.evaluate(() => {
      const proyecto = window.__scfStore.getState().project;
      const cortes = Object.values(proyecto.clips);
      const pista = proyecto.tracks.find((p) => p.id === cortes[0].trackId);
      return {
        cuantos: cortes.length,
        pista: pista?.name ?? cortes[0].trackId,
        fotogramas: cortes[0].durationFrames ?? cortes[0].outFrame - cortes[0].inFrame,
      };
    });
    check(
      'y el vídeo llega a la línea de tiempo por donde llegaría un dedo',
      enLinea.cuantos === 1 && enLinea.fotogramas > 0,
      `${enLinea.pista}: ${enLinea.cuantos} corte de ${enLinea.fotogramas} fotogramas`,
    );

    /*
      Y lo que decide si guardar un proyecto en el teléfono vale algo: que el
      trabajo siga ahí después de cerrar la aplicación.

      Hasta aquí no valía. El selector del sistema entrega un `File` y nada
      más, así que el medio vivía en un `blob:` que muere con la página, y
      `rehydrateAssets` marcaba **todos** los medios como perdidos al reabrir -
      sin diálogo nativo con el que volver a vincularlos. Ahora la importación
      deja su copia en la carpeta de la aplicación y el proyecto apunta a ella.
    */
    const copia = await window.evaluate(() => window.__scfStore.getState().assets[0].sourcePath ?? null);
    check(
      'la importación deja su copia dentro de la aplicación',
      typeof copia === 'string' && copia.startsWith('Media on this device/'),
      String(copia),
    );

    /*
      Antes de guardar a mano: que se guarde solo, que es de lo que vive un
      editor de teléfono.

      El guardado automático estaba **apagado entero en el teléfono**: su
      guardia era «¿hay proceso principal?», así que ni a los cinco minutos ni
      nunca. Y en el teléfono la aplicación no la cierra el usuario: la cierra
      Android cuando necesita la memoria, sin preguntar.

      Se comprueba lo que hace irse a segundo plano. La ventana de prueba no se
      puede esconder -Chromium la da por visible aunque lo esté y este CDP no
      deja forzarlo-, así que se llama al mismo camino por su nombre.
    */
    // Aquí el proyecto todavía no es un fichero -es «Proyecto en blanco»-, así
    // que lo que toca no es escribirlo: es dejar la instantánea que la pantalla
    // de inicio ofrece de vuelta la próxima vez. Nada se escribe donde el
    // usuario no ha elegido.
    const instantanea = await window.evaluate(async () => {
      if (!window.__scfAutosave) return 'sin guardado automático';
      await window.__scfAutosave.now();
      await new Promise((listo) => window.setTimeout(listo, 800));
      const guardada = await window.filmora.projectsRecoveryRead();
      if (!guardada) return 'sin instantánea';
      const doc = JSON.parse(guardada.contents);
      return { nombre: guardada.name, cortes: Object.keys(doc.project?.clips ?? {}).length };
    });
    check(
      'sin fichero todavía, irse a segundo plano deja la instantánea que se ofrece de vuelta',
      typeof instantanea === 'object' && instantanea.cortes > 0,
      typeof instantanea === 'string' ? instantanea : `«${instantanea.nombre}» con ${instantanea.cortes} corte`,
    );

    // Guardar un proyecto en blanco: el pintor llama a `saveProjectAs`, que es
    // del montón `dialog:` y se rechazaba. Se podía trabajar una hora y no
    // había manera de guardar.
    await window.evaluate(() => window.dispatchEvent(new CustomEvent('scf:menu-command', { detail: 'save' })));
    const guardado = await esperarA(async () => (await window.filmora.projectsList()).length > 0);
    check('guardar un proyecto en blanco ya no se rechaza', guardado);

    // Y ya con fichero, el mismo camino lo escribe: se añade otro corte como lo
    // añadiría un dedo -por el «+» de la ficha de medios- y se vuelve a ir a
    // segundo plano, sin tocar Guardar.
    await window.getByTestId('asset-add').first().click({ force: true, timeout: 20_000 });
    await window.waitForTimeout(900);
    const escrito = await window.evaluate(async () => {
      const cortes = Object.keys(window.__scfStore.getState().project.clips).length;
      await window.__scfAutosave.now();
      await new Promise((listo) => window.setTimeout(listo, 800));
      const ficha = (await window.filmora.projectsList())[0] ?? null;
      return { cortes, guardados: ficha?.clipCount ?? null };
    });
    check(
      'y con fichero, lo escribe sin que nadie toque Guardar',
      escrito.guardados === escrito.cortes && escrito.cortes > 1,
      `${escrito.cortes} cortes en la línea, ${escrito.guardados} en el fichero`,
    );

    // Y la prueba de verdad: recargar es cerrar la aplicación. Otra página,
    // otras URL, el `blob:` de antes ya no resuelve.
    await window.evaluate(() => window.location.reload());
    await titulo.waitFor({ timeout: 30_000 });
    const tarjetas = window.locator('.scf-home-recent button[aria-label]');
    await tarjetas.first().waitFor({ timeout: 30_000 });
    check('el proyecto está en los recientes después de cerrarla', (await tarjetas.count()) >= 1);

    /*
      Y se reabre **como un teléfono**: pantalla de teléfono y dedo de verdad.

      Porque lo que apareció midiendo esto fue que al abrir un proyecto la
      interfaz no contestaba a nada durante 600 a 1000 ms. La culpa era de la
      transición de vista: el navegador enseña una foto de la página mientras
      dura, y mientras tanto `elementFromPoint` contesta `html` porque dentro
      no hay nada que tocar. Y la ventana no son los 480 ms de la animación -
      captura, monta el editor entero y sólo entonces anima.

      Con ratón eso sale gratis: la mano viaja. Un dedo ya está en el cristal y
      toca en cuanto aparece la cosa, así que el primer toque en la ficha
      «Medios» se perdía entero. Ahora con un dedo no hay transición.
    */
    const cdp = await app.context().newCDPSession(window);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await window.setViewportSize({ width: 390, height: 844 });
    await window.waitForTimeout(300);

    await tarjetas.first().click({ force: true, timeout: 30_000 });
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    // Sin un solo respiro: es justo lo que hace un dedo.
    const alcanzable = await window.evaluate(() => {
      const boton = document.querySelector('[data-testid="phone-tab-media"]');
      if (!boton) return { error: 'no hay fichas de teléfono' };
      const caja = boton.getBoundingClientRect();
      const encima = document.elementFromPoint(Math.round(caja.left + caja.width / 2), Math.round(caja.top + caja.height / 2));
      return { alcanza: encima === boton || boton.contains(encima), encima: encima?.tagName?.toLowerCase() ?? 'nada' };
    });
    check(
      'y nada más abrirlo la interfaz ya contesta a un dedo, sin un segundo muerto',
      !alcanzable.error && alcanzable.alcanza,
      alcanzable.error ?? `encima del botón: ${alcanzable.encima}`,
    );
    await window.waitForFunction(() => (window.__scfStore?.getState().assets.length ?? 0) > 0, null, { timeout: 30_000 });
    const vuelto = await window.evaluate(() => {
      const estado = window.__scfStore.getState();
      const a = estado.assets[0];
      const cortes = Object.values(estado.project.clips);
      return {
        missing: a.missing === true,
        uri: a.uri,
        ancho: a.width,
        alto: a.height,
        cortes: cortes.length,
        apunta: cortes.length > 0 ? cortes[0].sourceUri === a.uri : false,
      };
    });
    check(
      'y al reabrirlo el vídeo está, no perdido',
      !vuelto.missing && vuelto.ancho === 640 && vuelto.alto === 360,
      vuelto.missing ? 'marcado como perdido' : `${vuelto.ancho}x${vuelto.alto}`,
    );
    check(
      'con una URL nueva, y el corte de la línea de tiempo apuntando a ella',
      vuelto.uri.startsWith('blob:') && vuelto.cortes >= 1 && vuelto.apunta,
      `${vuelto.cortes} cortes, apunta: ${vuelto.apunta}`,
    );

    // Esto va al final a propósito: llama al puente él mismo, y si fuera
    // antes esas llamadas contarían como «canales que el editor necesita».
    // El contrato del puente, probado a mano y no a través de lo que la
    // aplicación haga hoy: la forma de cada miembro tiene que ser la del
    // preload, o el pintor se rompe en cuanto vuelva a llamarlo.
    const formas = await window.evaluate(async () => {
      const avisoDevuelve = window.filmora.menuState({});
      const cancelar = window.filmora.onMenuCommand(() => {});
      let rechazo = 'no rechazó';
      try {
        await window.filmora.openMedia();
      } catch (error) {
        rechazo = error.name;
      }
      return { aviso: avisoDevuelve === undefined, cancelar: typeof cancelar, rechazo };
    });
    check('un aviso de ida contesta con silencio, no con una promesa rota', formas.aviso);
    check('una suscripción devuelve su función de cancelar', formas.cancelar === 'function', formas.cancelar);
    check('y lo que necesita código nativo se rechaza con su nombre', formas.rechazo === 'NoDisponibleEnAndroid', formas.rechazo);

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
