import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abrirWebView, esperarValor, marcador, RAIZ } from './android-webview.mjs';

/**
 * Exportar dentro de la página: `node tests/ui/android-exportacion.mjs`
 *
 * «No funciona exportar» fue lo primero que se dijo del aplicativo en el
 * teléfono, y hasta ahora lo único que había para responderlo era abrirlo a
 * mano. Esto lo responde sin el teléfono delante: monta el empaquetado de
 * Android en un WebView sin proceso principal, hace un proyecto, mete un vídeo,
 * exporta, y **saca el fichero resultante a disco para pasarle ffprobe**.
 *
 * Que el diálogo diga «listo» no prueba nada: lo que se comprueba es que hay un
 * MP4 de verdad, con su pista de vídeo, su pista de sonido y la duración que se
 * pidió. El empaquetador de MP4 está escrito a mano (src/android/mp4.ts), así
 * que una caja mal puesta no se nota de ninguna otra forma.
 *
 * El selector del sistema (SAF) no existe en este andamio -no hay Tauri-, y eso
 * también se comprueba: el aviso tiene que decir que se quedó dentro de la
 * aplicación, no mentir con un «guardado en».
 *
 * Necesita el empaquetado:
 *   npx vite build --config vite.config.android.ts
 */

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
/**
 * Lo que el fichero es de verdad, leído descodificándolo entero a la nada.
 *
 * ffprobe no es una dependencia de este proyecto, y descodificar es además la
 * respuesta más fuerte: un contenedor puede declarar lo que le dé la gana, y lo
 * que se quiere saber de un empaquetador escrito a mano es si lo que escribió
 * se puede leer. ffmpeg escribe su informe en stderr salga bien o mal, así que
 * se lee de ahí y no del código de salida.
 */
function mirar(fichero) {
  const run = spawnSync(ffmpeg, ['-v', 'info', '-i', fichero, '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true });
  const texto = `${run.stderr ?? ''}${run.stdout ?? ''}`;
  const imagen = /Stream #\d+:\d+[^\n]*Video:\s*([a-z0-9]+)[^\n]*?(\d{2,5})x(\d{2,5})/i.exec(texto);
  const sonido = /Stream #\d+:\d+[^\n]*Audio:\s*([a-z0-9]+)[^\n]*?(\d+) Hz,\s*([a-z0-9.]+)/i.exec(texto);
  const fotogramas = [...texto.matchAll(/frame=\s*(\d+)/g)].pop();
  const reloj = /time=(\d+):(\d\d):([\d.]+)/.exec([...texto.matchAll(/time=[\d:.]+/g)].pop()?.[0] ?? '');
  return {
    video: imagen ? { codec: imagen[1], ancho: Number(imagen[2]), alto: Number(imagen[3]) } : null,
    audio: sonido ? { codec: sonido[1], hz: Number(sonido[2]), canales: sonido[3] } : null,
    fotogramas: fotogramas ? Number(fotogramas[1]) : 0,
    segundos: reloj ? Number(reloj[1]) * 3600 + Number(reloj[2]) * 60 + Number(reloj[3]) : 0,
    informe: texto,
  };
}

const { check, terminar } = marcador();

async function main() {
  const { window, errores, trabajo, cerrar } = await abrirWebView({ carpeta: 'android-exportacion' });
  try {
    const video = join(trabajo, 'fuente.mp4');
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

    /* 1. Un proyecto con algo dentro ------------------------------------------------------- */
    await window.getByRole('heading', { name: /STOOK CREATOR FILMS/ }).waitFor({ timeout: 30_000 });
    await window.getByTestId('home-create').click({ force: true, timeout: 30_000 });
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    await window.getByTestId('phone-tab-media').click({ force: true, timeout: 30_000 });
    const entrada = window.locator('input[type="file"]').first();
    await entrada.waitFor({ state: 'attached', timeout: 30_000 });
    await entrada.setInputFiles(video);
    await window.waitForFunction(() => (window.__scfStore?.getState().assets.length ?? 0) > 0, null, { timeout: 60_000 });
    await window.getByTestId('asset-add').first().click({ timeout: 30_000 });
    await window.waitForFunction(
      () => Object.keys(window.__scfStore?.getState().project.clips ?? {}).length > 0,
      null,
      { timeout: 30_000 },
    );

    /* 2. El diálogo, que en el teléfono es a pantalla completa ----------------------------- */
    const exportar = window.getByTestId('titlebar-export');
    check('el botón de exportar está, y no apagado', await exportar.isEnabled(), '');
    await exportar.click({ force: true, timeout: 30_000 });
    const dialogo = window.getByRole('dialog');
    await dialogo.waitFor({ timeout: 30_000 });

    // El nombre, para saber qué buscar luego. El rango se deja como viene: es
    // el proyecto entero, que es lo que exporta quien le da al botón.
    await dialogo.getByLabel('File name').fill('prueba-telefono');

    /* 3. La exportación ------------------------------------------------------------------- */
    const empezado = Date.now();
    await dialogo.getByRole('button', { name: 'Start export' }).click({ timeout: 30_000 });

    const hecho = await esperarValor(
      () => window.evaluate(() => (globalThis.__scfExportacion ? { ...globalThis.__scfExportacion, url: undefined } : null)),
      240_000,
      500,
    );
    const segundosQueTardo = Math.round((Date.now() - empezado) / 100) / 10;
    check(
      'la exportación termina en la propia página, sin un proceso principal detrás',
      Boolean(hecho) && hecho.bytes > 10_000,
      hecho ? `${hecho.nombre}: ${Math.round(hecho.bytes / 1024)} kB, ${hecho.fotogramas} fotogramas en ${segundosQueTardo} s` : 'no terminó',
    );
    if (!hecho) return;

    // Y lo dice en la pantalla, que es lo que ve quien exporta.
    const tarjeta = await dialogo.getByTestId('export-result').isVisible().catch(() => false);
    const boton = await dialogo.getByTestId('export-show-in-folder').isVisible().catch(() => false);
    check('y lo dice: la tarjeta del fichero con su botón para guardarlo en el aparato', tarjeta && boton, `tarjeta ${tarjeta}, botón ${boton}`);

    /* 4. El fichero, sacado a disco y pasado por ffprobe ----------------------------------- */
    const base64 = await window.evaluate(async (nombre) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exportaciones');
      const fichero = await (await dir.getFileHandle(nombre)).getFile();
      const bytes = new Uint8Array(await fichero.arrayBuffer());
      let texto = '';
      for (let i = 0; i < bytes.length; i += 0x8000) texto += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(texto);
    }, hecho.nombre);
    const salida = join(trabajo, hecho.nombre);
    writeFileSync(salida, Buffer.from(base64, 'base64'));
    check(
      'el fichero queda dentro de la aplicación, con los mismos bytes',
      existsSync(salida) && readFileSync(salida).byteLength === hecho.bytes,
      `${readFileSync(salida).byteLength} de ${hecho.bytes}`,
    );

    const sonda = mirar(salida);
    check(
      'y es un MP4 de verdad: ffmpeg lo descodifica entero',
      Boolean(sonda.video) && sonda.video.ancho > 0 && sonda.fotogramas > 0,
      sonda.video ? `${sonda.video.codec} ${sonda.video.ancho}x${sonda.video.alto}, ${sonda.fotogramas} fotogramas leídos` : 'sin vídeo',
    );
    check(
      'con su pista de sonido, que es la mitad que un empaquetador escrito a mano se deja fácil',
      Boolean(sonda.audio),
      sonda.audio ? `${sonda.audio.codec}, ${sonda.audio.canales} a ${sonda.audio.hz} Hz` : 'sin sonido',
    );
    check(
      'y dura lo que se pidió, no la mitad ni el doble',
      Math.abs(sonda.segundos - 3) <= 0.35,
      `${Math.round(sonda.segundos * 100) / 100} s de 3`,
    );

    /* 5. La entrega al sistema, dicha como es --------------------------------------------- */
    // Sin Tauri no hay SAF, y eso tiene que decirse. Lo que no vale es un
    // «guardado en» que no existe.
    const avisos = await window.evaluate(() =>
      [...document.querySelectorAll('[data-testid="notification"], [role="status"], [role="alert"]')]
        .map((e) => e.textContent?.trim() ?? '')
        .filter(Boolean),
    );
    const texto = avisos.join(' | ');
    check(
      'y sin selector del sistema lo dice como es: se queda dentro de la aplicación',
      /kept inside the app|dentro de la aplicación/i.test(texto) && !/could not|no se pudo/i.test(texto),
      texto.slice(0, 140) || 'sin avisos en pantalla',
    );

    /* 6. El GIF, que no pasa por ningún MP4 ---------------------------------------------- */
    /*
      Aquí estaba el último «esto en el teléfono no»: el GIF se hacía
      decodificando el MP4 recién exportado, y sin ffmpeg no había con qué.
      Ahora el pintor entrega los cuadros en crudo y el GIF se escribe según
      salen (src/android/gif.ts). Lo que se mide es el fichero, no el botón:
      ffmpeg tiene que leerlo, tiene que medir lo que se pidió, y tiene que
      traer los fotogramas que salen de bajar 30 por segundo a 10.
    */
    // Terminada una exportación, el diálogo deja los ajustes de recuerdo y
    // apagados -son los que se usaron-, así que el GIF se pide en uno nuevo,
    // igual que haría cualquiera: cerrar y volver a abrir.
    await dialogo.getByRole('button', { name: 'Close', exact: true }).click({ timeout: 30_000 });
    await dialogo.waitFor({ state: 'detached', timeout: 30_000 });
    await exportar.click({ force: true, timeout: 30_000 });
    await dialogo.waitFor({ timeout: 30_000 });
    const mas = dialogo.getByTestId('export-more');
    if ((await mas.getAttribute('aria-expanded')) !== 'true') await mas.click({ timeout: 30_000 });

    await dialogo.getByTestId('export-gif-width').selectOption('320');
    await dialogo.getByTestId('export-gif-fps').selectOption('10');
    const botonGif = dialogo.getByTestId('export-gif');
    check('el botón del GIF ya no está apagado en el teléfono', await botonGif.isEnabled(), '');
    const empezadoGif = Date.now();
    await botonGif.click({ timeout: 30_000 });

    const gif = await esperarValor(
      () =>
        window.evaluate(() => {
          const hecho = globalThis.__scfExportacion;
          return hecho && hecho.nombre.endsWith('.gif') ? { ...hecho, url: undefined } : null;
        }),
      300_000,
      500,
    );
    check(
      'el GIF se escribe en la propia página, sin MP4 intermedio que decodificar',
      Boolean(gif) && gif.bytes > 1000,
      gif
        ? `${gif.nombre}: ${Math.round(gif.bytes / 1024)} kB, ${gif.fotogramas} cuadros en ${Math.round((Date.now() - empezadoGif) / 100) / 10} s`
        : 'no salió',
    );

    if (gif) {
      const bytesGif = await window.evaluate(async (nombre) => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exportaciones');
        const fichero = await (await dir.getFileHandle(nombre)).getFile();
        const bytes = new Uint8Array(await fichero.arrayBuffer());
        let texto = '';
        for (let i = 0; i < bytes.length; i += 0x8000) texto += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(texto);
      }, gif.nombre);
      const salidaGif = join(trabajo, gif.nombre);
      writeFileSync(salidaGif, Buffer.from(bytesGif, 'base64'));
      const sondaGif = mirar(salidaGif);
      check(
        'y es un GIF de verdad, del ancho que se eligió',
        sondaGif.video?.codec === 'gif' && sondaGif.video.ancho === 320 && sondaGif.video.alto === 180,
        sondaGif.video ? `${sondaGif.video.codec} ${sondaGif.video.ancho}x${sondaGif.video.alto}` : 'ffmpeg no vio imagen',
      );
      check(
        'con los cuadros de bajar treinta por segundo a diez, y la misma duración',
        Math.abs(sondaGif.fotogramas - 30) <= 2 && Math.abs(sondaGif.segundos - 3) <= 0.35,
        `${sondaGif.fotogramas} cuadros, ${Math.round(sondaGif.segundos * 100) / 100} s`,
      );
    }

    check('ni un error en la página', errores.length === 0, errores.slice(0, 2).join(' | '));
  } finally {
    await cerrar();
  }
  terminar();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
