import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { abrirWebView, marcador } from './android-webview.mjs';

/**
 * El viaje entero con un dedo: `node tests/ui/android-recorrido.mjs`
 *
 * No comprueba una pantalla: recorre la aplicación como quien la usa -crear,
 * importar, cortar, mirar cada ficha de la biblioteca, el inspector, el
 * mezclador, exportar, guardar, volver a casa- y al final le pregunta al puente
 * **qué miembros se le han pedido y cuáles ha rechazado**.
 *
 * Esa última pregunta es el motivo de que esto exista. Un canal rechazado no se
 * ve: la pantalla sale igual, sólo que vacía o muerta, y hay que tropezarse con
 * ella para enterarse. Así salieron `content:thumbs` y `content:peaks` -la
 * línea de tiempo era de bloques de color liso- y así salió que la ficha de
 * medios no contestaba al primer toque.
 *
 * Lo único que puede rechazarse es lo clasificado como nativo -lo que de
 * verdad necesita código del sistema- o como apagado -lo que esta fase no
 * entrega, como las voces-. Un rechazo de algo clasificado como núcleo es un
 * agujero: núcleo quiere decir «esto se contesta dentro de la página».
 *
 * Necesita el empaquetado:
 *   npx vite build --config vite.config.android.ts
 */

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');

const FICHAS_BIBLIOTECA = ['media', 'titles', 'transitions', 'effects', 'stickers', 'backgrounds', 'frames', 'sounds', 'voice', 'captions', 'animation'];

const { check, terminar } = marcador();

async function main() {
  const { window, errores, trabajo, cerrar } = await abrirWebView({ carpeta: 'android-recorrido' });
  const tropiezos = [];
  const paso = async (nombre, fn) => {
    try {
      await fn();
    } catch (error) {
      tropiezos.push(`${nombre}: ${String(error.message).split('\n')[0].slice(0, 100)}`);
    }
    await window.waitForTimeout(250);
  };

  try {
    const video = join(trabajo, 'fuente.mp4');
    if (!existsSync(video)) {
      execFileSync(ffmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-shortest', video,
      ]);
    }
    const orden = (nombre) => window.evaluate((n) => window.dispatchEvent(new CustomEvent('scf:menu-command', { detail: n })), nombre);

    await window.getByRole('heading', { name: /STOOK CREATOR FILMS/ }).waitFor({ timeout: 30_000 });

    /* 1. Las tres fichas del teléfono, que es toda la navegación que hay ------------------- */
    await paso('crear proyecto', async () => {
      await window.getByTestId('home-create').click({ force: true, timeout: 30_000 });
      await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    });

    const paneles = {};
    for (const ficha of ['media', 'inspector', 'timeline']) {
      await paso(`ficha ${ficha}`, async () => {
        await window.getByTestId(`phone-tab-${ficha}`).click({ force: true, timeout: 20_000 });
        paneles[ficha] = await window.evaluate(
          (f) => ({
            elegida: document.querySelector(`[data-testid="phone-tab-${f}"]`)?.getAttribute('aria-selected') === 'true',
            montado: Boolean(
              document.querySelector(f === 'media' ? '[data-testid="library-rail"]' : f === 'inspector' ? '[data-testid="inspector-panel"]' : '[data-testid="timeline-canvas"]'),
            ),
          }),
          ficha,
        );
      });
    }
    check(
      'las tres fichas del teléfono abren su panel, cada una la suya',
      Object.values(paneles).length === 3 && Object.values(paneles).every((p) => p.elegida && p.montado),
      Object.entries(paneles).map(([f, p]) => `${f}:${p.elegida ? '✓' : '✗'}${p.montado ? '✓' : '✗'}`).join(' '),
    );

    /* 2. Importar y cortar, que es para lo que se abre un editor --------------------------- */
    await paso('a medios', () => window.getByTestId('phone-tab-media').click({ force: true, timeout: 20_000 }));
    await paso('importar', async () => {
      const entrada = window.locator('input[type="file"]').first();
      await entrada.waitFor({ state: 'attached', timeout: 20_000 });
      await entrada.setInputFiles(video);
      await window.waitForFunction(() => (window.__scfStore?.getState().assets.length ?? 0) > 0, null, { timeout: 60_000 });
      await window.getByTestId('asset-add').first().click({ force: true, timeout: 20_000 });
      await window.waitForFunction(() => Object.keys(window.__scfStore?.getState().project.clips ?? {}).length > 0, null, { timeout: 30_000 });
    });

    /* 3. Cada ficha de la biblioteca: las once ------------------------------------------- */
    const vacias = [];
    for (const ficha of FICHAS_BIBLIOTECA) {
      await paso(`biblioteca ${ficha}`, async () => {
        await window.getByTestId(`library-tab-${ficha}`).click({ force: true, timeout: 20_000 });
        await window.waitForTimeout(350);
        const dentro = await window.evaluate(() => {
          const panel = document.querySelector('#library-tabpanel') ?? document.querySelector('[data-testid="media-panel"]');
          if (!panel) return { alto: 0, texto: 0, botones: 0 };
          return {
            alto: Math.round(panel.getBoundingClientRect().height),
            texto: (panel.textContent ?? '').trim().length,
            botones: panel.querySelectorAll('button, [role="button"], [role="option"]').length,
          };
        });
        // Una ficha que abre un panel sin una palabra ni un botón está muerta.
        if (dentro.texto < 10 && dentro.botones === 0) vacias.push(`${ficha}(${dentro.alto}px)`);
      });
    }
    check(
      'las once fichas de la biblioteca abren con algo dentro, no en blanco',
      vacias.length === 0,
      vacias.length ? `vacías: ${vacias.join(', ')}` : 'todas con contenido',
    );

    /* 4. Lo que se abre encima: mezclador, ajustes, exportación ---------------------------- */
    const encima = {};
    await paso('mezclador', async () => {
      await orden('mixer');
      await window.waitForTimeout(600);
      encima.mezclador = await window.evaluate(() => Boolean(document.querySelector('[data-testid="mixer-panel"], [data-testid="mixer"]')));
      await orden('mixer');
    });
    await paso('ajustes de proyecto', async () => {
      await orden('projectSettings');
      await window.waitForTimeout(600);
      encima.ajustes = await window.evaluate(() => Boolean(document.querySelector('[role="dialog"]')));
      await window.keyboard.press('Escape');
    });
    await paso('exportación', async () => {
      await window.getByTestId('titlebar-export').click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(900);
      encima.exportacion = await window.evaluate(() => {
        const d = document.querySelector('[role="dialog"]');
        if (!d) return false;
        const caja = d.getBoundingClientRect();
        // A pantalla completa en el teléfono: si se sale por abajo, los botones
        // de abajo no se alcanzan.
        return caja.height > 0 && caja.bottom <= window.innerHeight + 2;
      });
      await window.keyboard.press('Escape');
    });
    check(
      'el mezclador, los ajustes y la exportación se abren y caben en la pantalla',
      encima.mezclador && encima.ajustes && encima.exportacion,
      `mezclador ${encima.mezclador}, ajustes ${encima.ajustes}, exportación ${encima.exportacion}`,
    );

    /* 5. De lado, que es como se graba ----------------------------------------------------- */
    await paso('girar', async () => {
      await window.setViewportSize({ width: 844, height: 390 });
      await window.waitForTimeout(700);
    });
    const deLado = await window.evaluate(() => {
      const mira = (testid) => {
        const e = document.querySelector(`[data-testid="${testid}"]`);
        if (!e) return 'no está';
        const c = e.getBoundingClientRect();
        if (c.width < 1 || c.height < 1) return 'sin tamaño';
        if (c.bottom > window.innerHeight + 2 || c.right > window.innerWidth + 2) return 'fuera de la pantalla';
        const encima = document.elementFromPoint(Math.round(c.left + c.width / 2), Math.round(c.top + c.height / 2));
        return e === encima || e.contains(encima) ? 'bien' : 'tapado';
      };
      return {
        exportar: mira('titlebar-export'),
        medios: mira('phone-tab-media'),
        linea: mira('phone-tab-timeline'),
      };
    });
    check(
      'y de lado siguen ahí y se pueden tocar: exportar y las fichas',
      Object.values(deLado).every((v) => v === 'bien'),
      Object.entries(deLado).map(([k, v]) => `${k}: ${v}`).join('; '),
    );
    await paso('volver de pie', async () => {
      await window.setViewportSize({ width: 390, height: 844 });
      await window.waitForTimeout(500);
    });

    /* 6. Guardar, deshacer, y a casa ------------------------------------------------------- */
    await paso('guardar', () => orden('save'));
    await paso('deshacer y rehacer', () => window.evaluate(() => {
      window.__scfStore.getState().undo?.();
      window.__scfStore.getState().redo?.();
    }));
    await paso('a casa', async () => {
      await orden('home');
      await window.waitForTimeout(800);
    });

    check('ningún paso del recorrido se tropieza', tropiezos.length === 0, tropiezos.slice(0, 3).join(' | '));

    /* 7. Lo que el puente ha tenido que rechazar ------------------------------------------- */
    const resumen = await window.evaluate(() => window.__scfPuente.resumen());
    const sinSitio = resumen.miembros.filter((m) => m.monton === 'ninguno');
    check(
      'ningún miembro pedido se queda fuera del reparto',
      sinSitio.length === 0,
      sinSitio.map((m) => m.nombre).join(', ') || `${resumen.miembros.length} miembros, todos clasificados`,
    );
    const rechazadas = resumen.miembros.filter((m) => m.respuesta === 'rechazada');
    const malas = rechazadas.filter((m) => m.monton !== 'nativo' && m.monton !== 'apagar');
    check(
      'y lo único que se rechaza es lo nativo o lo que esta fase no entrega',
      malas.length === 0,
      malas.length
        ? malas.map((m) => `${m.nombre}(${m.monton})`).join(', ')
        : rechazadas.map((m) => m.nombre).join(', ') || 'ni una rechazada',
    );

    check('ni un error en la página en todo el recorrido', errores.length === 0, errores.slice(0, 2).join(' | '));
  } finally {
    await cerrar();
  }
  terminar();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
