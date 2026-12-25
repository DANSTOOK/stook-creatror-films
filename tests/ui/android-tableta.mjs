/*
  El puerto en una tableta, que es la mitad que nadie había mirado.

  Las otras tres baterías del puerto abren la ventana a 390x844 y a 844x390: un
  teléfono de pie y tumbado. Pero el editor tiene tres clases de ventana, las de
  Android, y la de en medio -600 a 839 px- no la tocaba ninguna. Ahí no hay
  fichas abajo: los paneles se pliegan solos y se abren como cajones por encima
  de la imagen, que es lo que quiere una tableta de pie. Eso suena bien escrito
  y no lo había visto nadie funcionando.

  Dos tamaños, los dos de verdad:

    768x1024  una tableta de diez pulgadas de pie, clase `medium`
    1024x768  la misma tumbada, clase `expanded` - el editor entero

  Y en los dos se le hacen las mismas dos barridas que al teléfono: lo que no
  acierta un dedo y lo que queda recortado sin forma de traerlo. Son las dos que
  salieron de cosas que se dijeron del aparato de verdad, así que viven en el
  andamio y las usan las dos baterías.
*/
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { abrirWebView, marcador, sondasDeDedo } from './android-webview.mjs';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');

const { check, terminar } = marcador();
const { app, window, errores, trabajo, cerrar } = await abrirWebView({
  carpeta: 'tableta',
  ancho: 768,
  alto: 1024,
});

const tropiezos = [];
const paso = async (nombre, fn) => {
  try {
    await fn();
  } catch (error) {
    tropiezos.push(`${nombre}: ${String(error.message).split('\n')[0].slice(0, 100)}`);
  }
  await window.waitForTimeout(250);
};

const { medirAgarraderas, cortas, inalcanzable } = sondasDeDedo(window);

/*
  Si cabe en la pantalla y se puede tocar.

  Esperando a que se pare, y eso no es una manía: los paneles entran con un
  muelle que los desplaza, y el mezclador medido a los dos segundos de abrirlo
  daba el borde derecho en 762 con una ventana de 752 - dieciséis píxeles de
  `scf-panel-enter` que todavía no habían vuelto a su sitio. Un panel que entra
  no se sale: el que se sale es el que ya está quieto y no cabe.
*/
const quieto = async (selector) => {
  let anterior = null;
  for (let intento = 0; intento < 10; intento += 1) {
    const ahora = await window.evaluate((sel) => {
      const e = document.querySelector(sel);
      if (!e) return null;
      const c = e.getBoundingClientRect();
      // «Llegando» es lo que todavía está transparente o desplazado: medido en
      // esta ventana, el mezclador pasa dos segundos en `translateX(16px)` con
      // opacidad 0 y luego aparece de golpe en su sitio. Dos medidas iguales no
      // bastan - aparcado da dos iguales -, así que primero tiene que llegar.
      let llegando = false;
      let n = e;
      for (let i = 0; n && i < 4; i += 1, n = n.parentElement) {
        const s = getComputedStyle(n);
        if (Number(s.opacity) < 0.99 || (s.transform && s.transform !== 'none')) { llegando = true; break; }
      }
      const caja = [Math.round(c.left), Math.round(c.top), Math.round(c.width), Math.round(c.height)].join(',');
      return llegando ? 'llegando' : caja;
    }, selector);
    if (ahora !== null && ahora !== 'llegando' && ahora === anterior) return;
    anterior = ahora;
    await window.waitForTimeout(500);
  }
};

const cabe = async (selector) => {
  await quieto(selector);
  return window.evaluate((sel) => {
    const e = document.querySelector(sel);
    if (!e) return 'no está';
    const c = e.getBoundingClientRect();
    if (c.width < 1 || c.height < 1) return 'de tamaño cero';
    if (c.bottom > window.innerHeight + 2 || c.top < -2) return 'se sale por abajo o por arriba';
    if (c.right > window.innerWidth + 2 || c.left < -2) return 'se sale por los lados';
    const encima = document.elementFromPoint(Math.round(c.left + c.width / 2), Math.round(c.top + c.height / 2));
    return encima && (encima === e || e.contains(encima) || encima.contains(e)) ? 'bien' : 'tapado';
  }, selector);
};

try {
  const video = join(trabajo, 'fuente.mp4');
  if (!existsSync(video)) {
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-shortest',
      video,
    ]);
  }

  await window.waitForSelector('text=STOOK CREATOR FILMS', { timeout: 30_000 });
  await window.waitForTimeout(1200);
  await medirAgarraderas('inicio de pie', null);

  await paso('crear un proyecto', async () => {
    await window.getByTestId('home-create').click({ timeout: 20_000 });
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    await window.waitForTimeout(1500);
  });

  // La clase de ventana que dice el propio editor, que es lo que se está
  // probando: si aquí sale `compact` es que la cuenta está mal y todo lo demás
  // de esta batería mide otra cosa.
  const clase = await window.evaluate(() => window.__scfSizeClass?.(window.innerWidth, window.innerHeight) ?? null);
  const anchos = await window.evaluate(() => ({ ancho: window.innerWidth, alto: window.innerHeight }));
  check(
    'una tableta de pie abre el editor de la clase de en medio, no el del teléfono',
    clase === 'medium',
    `${anchos.ancho}x${anchos.alto}, clase ${clase ?? 'sin apuntar'}`,
  );

  // Sin fichas abajo: eso es del teléfono. Aquí los paneles son cajones.
  const fichas = await window.evaluate(() => Boolean(document.querySelector('[data-testid="phone-tabs"]')));
  check(
    'y no saca las tres fichas del teléfono, que aquí sobran',
    fichas === false,
    fichas ? 'las saca' : 'no las saca',
  );

  await medirAgarraderas('editor de pie', null);

  // El cajón se cierra tocando fuera, que es lo que hace cualquier cajón de
  // Android y lo que se intenta primero: en una tableta no hay Escape.
  const cajon = {};
  await paso('cerrar el cajón tocando fuera', async () => {
    await window.getByTestId('toggle-media').click({ force: true, timeout: 20_000 });
    await window.waitForTimeout(800);
    cajon.abre = await window.evaluate(() => Boolean(document.querySelector('[data-testid="media-panel"]')));
    // Un punto que de verdad esté fuera: el cajón se abre por encima de la
    // imagen, así que el centro de la imagen puede ser el propio cajón. Se busca
    // al lado del panel y se comprueba con `elementFromPoint` antes de tocar.
    const fuera = await window.evaluate(() => {
      const panel = document.querySelector('[data-testid="media-panel"]');
      if (!panel) return null;
      const c = panel.getBoundingClientRect();
      const y = Math.round(Math.min(window.innerHeight - 40, Math.max(80, c.top + c.height / 2)));
      for (const x of [Math.round(c.right + 60), Math.round(c.left - 60), Math.round(window.innerWidth / 2)]) {
        if (x < 4 || x > window.innerWidth - 4) continue;
        const encima = document.elementFromPoint(x, y);
        if (encima && !panel.contains(encima) && !encima.closest('[data-testid="title-bar"]')) return { x, y };
      }
      return null;
    });
    cajon.hayFuera = fuera !== null;
    if (fuera) await window.mouse.click(fuera.x, fuera.y);
    await window.waitForTimeout(700);
    cajon.cierra = await window.evaluate(() => !document.querySelector('[data-testid="media-panel"]'));
  });

  check(
    'el cajón de medios se abre con su botón y se cierra tocando fuera',
    cajon.abre === true && cajon.hayFuera === true && cajon.cierra === true,
    `abre: ${cajon.abre}; había dónde tocar fuera: ${cajon.hayFuera}; cierra: ${cajon.cierra}`,
  );

  await paso('importar y llevarlo a la línea', async () => {
    await window.getByTestId('toggle-media').click({ force: true, timeout: 20_000 });
    await window.waitForTimeout(800);
    const entrada = window.locator('input[type="file"]').first();
    await entrada.waitFor({ state: 'attached', timeout: 20_000 });
    await entrada.setInputFiles(video);
    await window.waitForFunction(() => (window.__scfStore?.getState().assets.length ?? 0) > 0, null, { timeout: 60_000 });
    await window.waitForTimeout(800);
    await medirAgarraderas('cajón de medios', null);
    await window.getByTestId('asset-add').first().click({ force: true, timeout: 20_000 });
    await window.waitForFunction(() => Object.keys(window.__scfStore?.getState().project.clips ?? {}).length > 0, null, { timeout: 30_000 });
    await window.waitForTimeout(800);
  });

  await paso('abrir el inspector sobre un corte', async () => {
    // El corte se elige tocándolo en el lienzo, que es donde está: la línea de
    // tiempo se pinta, no se arma con elementos.
    const donde = await window.evaluate(() => {
      const estado = window.__scfStore.getState();
      const corte = Object.values(estado.project.clips)[0];
      const fila = window.__scfTimelineRow(corte.trackId);
      const lienzo = document.querySelector('[data-testid="timeline-canvas"]').getBoundingClientRect();
      return {
        x: Math.round(lienzo.x + (corte.startFrame + corte.durationFrames / 2) * estado.ui.pixelsPerFrame - estado.ui.scrollLeftPx),
        y: Math.round(lienzo.top + fila.top + fila.height / 2),
      };
    });
    await window.mouse.click(donde.x, donde.y);
    await window.waitForTimeout(500);
    await window.getByTestId('toggle-inspector').click({ force: true, timeout: 20_000 });
    await window.waitForTimeout(900);
    await medirAgarraderas('cajón del inspector', null);
  });

  const sitios = {};
  await paso('exportar y el mezclador', async () => {
    await window.getByTestId('titlebar-export').click({ force: true, timeout: 20_000 });
    await window.waitForTimeout(2600);
    sitios.exportacion = await cabe('[role="dialog"]');
    await medirAgarraderas('diálogo de exportación de pie', '[role="dialog"]');
    await window.keyboard.press('Escape');
    await window.waitForTimeout(400);
    await window.evaluate(() => window.dispatchEvent(new CustomEvent('scf:menu-command', { detail: 'mixer' })));
    await window.waitForTimeout(900);
    sitios.mezclador = await cabe('[data-testid="mixer-panel"]');
    await medirAgarraderas('mezclador de pie', '[data-testid="mixer-panel"]');
    await window.evaluate(() => window.dispatchEvent(new CustomEvent('scf:menu-command', { detail: 'mixer' })));
    await window.waitForTimeout(400);
  });

  /* Tumbada, que es como se edita de verdad en una tableta. */
  await paso('tumbar la tableta', async () => {
    // Con los cajones cerrados: uno abierto se queda por encima de la imagen, y
    // entonces «la imagen está tapada» es verdad y no dice nada.
    await window.keyboard.press('Escape');
    await window.waitForTimeout(400);
    await window.setViewportSize({ width: 1024, height: 768 });
    await window.waitForTimeout(1500);
    await medirAgarraderas('editor tumbado', null);
  });

  const tumbada = {};
  await paso('y tumbada sigue todo donde se puede tocar', async () => {
    tumbada.exportar = await cabe('[data-testid="titlebar-export"]');
    tumbada.linea = await cabe('[data-testid="timeline-canvas"]');
    tumbada.imagen = await cabe('[data-testid="preview-panel"]');
    await window.getByTestId('titlebar-export').click({ force: true, timeout: 20_000 });
    await window.waitForTimeout(2600);
    tumbada.dialogo = await cabe('[role="dialog"]');
    await medirAgarraderas('diálogo de exportación tumbado', '[role="dialog"]');
    await window.keyboard.press('Escape');
    await window.waitForTimeout(400);
  });

  check(
    'de pie, el diálogo de exportación y el mezclador caben y se pueden tocar',
    Object.values(sitios).every((v) => v === 'bien'),
    Object.entries(sitios).map(([k, v]) => `${k}: ${v}`).join('; '),
  );

  check(
    'tumbada, la imagen, la línea, el botón de exportar y su diálogo siguen enteros',
    Object.values(tumbada).every((v) => v === 'bien'),
    Object.entries(tumbada).map(([k, v]) => `${k}: ${v}`).join('; '),
  );

  check(
    'ninguna agarradera de la tableta baja de 40 px, en ninguna parada',
    cortas.size === 0,
    cortas.size === 0 ? 'todas de 40 px o más' : [...cortas.keys()].slice(0, 8).join(', ') + (cortas.size > 8 ? ` (y ${cortas.size - 8} más)` : ''),
  );

  check(
    'y en ninguna parada queda algo que tocar fuera de alcance',
    inalcanzable.size === 0,
    inalcanzable.size === 0 ? 'todo alcanzable' : [...inalcanzable.keys()].slice(0, 6).join(' | '),
  );

  check('ningún paso se tropieza', tropiezos.length === 0, tropiezos.join(' | ') || 'ninguno');

  const puente = await window.evaluate(() => window.__scfPuente?.resumen?.() ?? null);
  const huérfanos = (puente?.miembros ?? []).filter((m) => m.monton === 'ninguno').map((m) => m.nombre);
  check(
    'ningún miembro pedido se queda fuera del reparto',
    huérfanos.length === 0,
    huérfanos.length === 0 ? `${puente?.miembros?.length ?? 0} miembros, todos clasificados` : huérfanos.join(', '),
  );

  const malos = errores.filter((e) => !/está apagado en Android/.test(e));
  check('ni un error en la página', malos.length === 0, malos.slice(0, 2).join(' | ') || 'ninguno');
} finally {
  await cerrar();
}

terminar();
