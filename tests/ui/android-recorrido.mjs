import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { abrirWebView, marcador, sondasDeDedo } from './android-webview.mjs';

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

  // Las dos barridas de cada parada: lo que no acierta un dedo y lo que no se
  // puede alcanzar. Están en el andamio porque la tableta hace las mismas.
  const { medirAgarraderas, cortas, inalcanzable } = sondasDeDedo(window);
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
    // La pantalla de inicio es la primera que se toca y la que más veces se
    // dijo que no respondía. Se mide entera antes de entrar a ningún proyecto,
    // y con un respiro: midiéndola mientras las tarjetas todavía entran, una a
    // medio camino sale recortada y se cuenta como contenido sin alcance.
    await window.waitForTimeout(1200);
    await medirAgarraderas('inicio', null);

    /* 1. Las tres fichas del teléfono, que es toda la navegación que hay ------------------- */
    await paso('crear proyecto', async () => {
      await window.getByTestId('home-create').click({ force: true, timeout: 30_000 });
      await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    });

    const paneles = {};
    for (const ficha of ['media', 'inspector', 'timeline']) {
      await paso(`ficha ${ficha}`, async () => {
        await window.getByTestId(`phone-tab-${ficha}`).click({ force: true, timeout: 20_000 });
        await medirAgarraderas('ficha ' + ficha, '[data-testid="phone-panel"]');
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

    /*
      El inspector con un corte elegido, que no es el mismo panel.

      Sin nada elegido enseña los ajustes del proyecto: media docena de filas.
      Con un corte enseña la forma, el color, el sonido y la velocidad, que es
      donde vive casi todo lo que se ajusta en un editor. Medirlo vacío dejaba
      fuera la mayor parte de los mandos de la aplicación.
    */
    await paso('elegir el corte', async () => {
      await window.evaluate(() => {
        const estado = window.__scfStore.getState();
        estado.selectClips([Object.keys(estado.project.clips)[0]]);
      });
      await window.getByTestId('phone-tab-inspector').click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(700);
      // Las secciones plegadas no se miden: se abren todas primero.
      const plegadas = await window.evaluate(() => {
        const cerradas = [...document.querySelectorAll('[data-testid="inspector-panel"] [aria-expanded="false"]')];
        for (const e of cerradas) e.click();
        return cerradas.length;
      });
      await window.waitForTimeout(700);
      if (plegadas > 0) await window.waitForTimeout(400);
      await medirAgarraderas('inspector con corte', '[data-testid="inspector-panel"]');
    });

    /* 3. Cada ficha de la biblioteca: las once ------------------------------------------- */
    const vacias = [];
    await paso('a medios otra vez', () => window.getByTestId('phone-tab-media').click({ force: true, timeout: 20_000 }));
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
        await medirAgarraderas('biblioteca ' + ficha, '[data-testid="phone-panel"]');
        // Una ficha que abre un panel sin una palabra ni un botón está muerta.
        if (dentro.texto < 10 && dentro.botones === 0) vacias.push(`${ficha}(${dentro.alto}px)`);
      });
    }
    check(
      'las once fichas de la biblioteca abren con algo dentro, no en blanco',
      vacias.length === 0,
      vacias.length ? `vacías: ${vacias.join(', ')}` : 'todas con contenido',
    );

    /*
      Y lo que se quitó de en medio para que esto se vea en un teléfono.

      El carril de la biblioteca iba de pie a un lado: 62 px de los 390 para
      once nombres en letra de 10 px, con las dos últimas fichas por debajo del
      borde. Ahora es una fila que se arrastra con el pulgar y el panel tiene el
      ancho entero. Y los botones de «sacar el panel a otra ventana» -uno por
      panel- pedían una segunda ventana del sistema, que en Android no hay.
    */
    const limpieza = await window.evaluate(() => {
      const carril = document.querySelector('[data-testid="library-rail"]');
      const fichas = [...document.querySelectorAll('[data-testid^="library-tab-"]')];
      const caja = carril?.getBoundingClientRect();
      return {
        orientacion: carril?.getAttribute('aria-orientation') ?? null,
        ancho: caja ? Math.round(caja.width) : 0,
        fichas: fichas.length,
        // Una fila que se arrastra: todas caben a lo largo del recorrido, no de la pantalla.
        alcanzables: carril ? fichas.every((f) => f.offsetLeft + f.offsetWidth <= carril.scrollWidth + 2) : false,
        desacoplar: document.querySelectorAll('[data-testid^="detach-"]').length,
        ventana: window.innerWidth,
      };
    });
    check(
      'la biblioteca va cruzada arriba, con sus once fichas al alcance del pulgar',
      limpieza.orientacion === 'horizontal' && limpieza.fichas === 11 && limpieza.alcanzables && limpieza.ancho > limpieza.ventana * 0.9,
      `${limpieza.orientacion}, ${limpieza.fichas} fichas en ${limpieza.ancho}px de ${limpieza.ventana}`,
    );
    check(
      'y ni un botón de sacar el panel a otra ventana, que en Android no existe',
      limpieza.desacoplar === 0,
      `${limpieza.desacoplar} botones`,
    );

    /*
      El menú largo de un corte, que en el teléfono se abre con el dedo quieto.

      Dos cosas que ya han fallado aquí: las filas salían a 28 px -nueve
      opciones, el menú entero 298 px para elegir entre borrar, silenciar y
      aislar- y un menú largo acababa por debajo de la barra de navegación del
      sistema, con sus últimas opciones fuera de alcance. Las dos se miden: los
      mandos por el barrido, y que quepa, aquí mismo.
    */
    /*
      Mover un corte arrastrándolo con el dedo.

      Es la edición misma: en un teléfono no hay otra forma de mover un corte de
      sitio. El lienzo escucha eventos de puntero, que cubren el dedo, pero eso
      es lo que dice el código y no lo que se ha visto: aquí se arrastra de
      verdad -touchStart, varios touchMove y touchEnd, que es lo que manda una
      pantalla- y se mira el proyecto, no los píxeles. Si el corte no se ha
      movido, no se ha movido.
    */
    const arrastre = {};
    await paso('arrastrar un corte con el dedo', async () => {
      await window.getByTestId('phone-tab-timeline').click({ force: true, timeout: 20_000 });
      // Quieta: la fila del corte bajó 68 px entre una medida y la siguiente, y el
      // dedo caía en el vacío, donde un arrastre desliza la vista y no el corte.
      await window.waitForTimeout(2500);
      const antes = await window.evaluate(() => {
        const estado = window.__scfStore.getState();
        const corte = Object.values(estado.project.clips)[0];
        const fila = window.__scfTimelineRow(corte.trackId);
        const lienzo = document.querySelector('[data-testid="timeline-canvas"]').getBoundingClientRect();
        return {
          id: corte.id,
          desde: corte.startFrame,
          porFotograma: estado.ui.pixelsPerFrame,
          x: Math.round(lienzo.x + (corte.startFrame + corte.durationFrames / 2) * estado.ui.pixelsPerFrame - estado.ui.scrollLeftPx),
          y: Math.round(lienzo.top + fila.top + fila.height / 2),
        };
      });
      /*
        90 px a la derecha en seis pasos, y los seis **sin esperar a cada uno**.

        Esto costó una hora. Esperando el envío de cada evento, medido dentro de
        la página, cada uno tardaba tres segundos en llegar: el primer movimiento
        caía a los 3 s del toque, el menú del dedo quieto se abría a los 0,5 s, y
        todos los movimientos llegaban después con el arrastre ya cancelado. El
        corte no se movía, y parecía un fallo del editor. Encolando los envíos y
        esperándolos juntos, el navegador los junta en uno y el arrastre es un
        arrastre: el corte se mueve y el menú no se abre.
      */
      const cdp = await window.context().newCDPSession(window);
      const envios = [cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: antes.x, y: antes.y, id: 1 }] })];
      for (let i = 1; i <= 6; i += 1) {
        envios.push(cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: antes.x + i * 15, y: antes.y, id: 1 }] }));
      }
      envios.push(cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      await Promise.all(envios);
      await window.waitForTimeout(700);
      const despues = await window.evaluate((id) => window.__scfStore.getState().project.clips[id]?.startFrame ?? null, antes.id);
      arrastre.desde = antes.desde;
      arrastre.hasta = despues;
      // 90 px a la derecha son 90 / pixelsPerFrame fotogramas; con que se haya
      // movido más de un tercio de eso ya se ha arrastrado de verdad y no es un
      // ajuste a la rejilla.
      arrastre.esperado = Math.round(90 / Math.max(antes.porFotograma, 0.0001) / 3);
    });

    check(
      'un corte se arrastra de sitio con el dedo, y el proyecto lo nota',
      arrastre.hasta !== null && arrastre.hasta - arrastre.desde >= arrastre.esperado,
      `del fotograma ${arrastre.desde} al ${arrastre.hasta} (al menos ${arrastre.esperado} esperados)`,
    );

    const menu = {};
    await paso('menú del corte', async () => {
      await window.getByTestId('phone-tab-timeline').click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(500);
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
      // Con el dedo quieto, que es como se abre en una pantalla táctil.
      const cdp = await window.context().newCDPSession(window);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: donde.x, y: donde.y, id: 1 }] });
      await window.waitForTimeout(700);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await window.waitForTimeout(500);
      menu.abierto = await window.evaluate(() => Boolean(document.querySelector('[role="menu"]')));
      if (menu.abierto) {
        await medirAgarraderas('menú del corte', '[role="menu"]');
        menu.cabe = await window.evaluate(() => {
          const caja = document.querySelector('[role="menu"]').getBoundingClientRect();
          return caja.top >= -1 && caja.bottom <= window.innerHeight + 1 && caja.left >= -1 && caja.right <= window.innerWidth + 1;
        });
        await window.keyboard.press('Escape');
      }
    });
    check(
      'el menú largo de un corte se abre con el dedo quieto y cabe entero en la pantalla',
      menu.abierto === true && menu.cabe === true,
      `abierto ${menu.abierto}, cabe ${menu.cabe}`,
    );

    /* 4. Lo que se abre encima: mezclador, ajustes, exportación ---------------------------- */
    const encima = {};
    await paso('mezclador', async () => {
      await orden('mixer');
      await window.waitForTimeout(600);
      encima.mezclador = await window.evaluate(() => Boolean(document.querySelector('[data-testid="mixer-panel"], [data-testid="mixer"]')));
      await medirAgarraderas('mezclador', '[data-testid="mixer-panel"]');
      await orden('mixer');
    });
    await paso('ajustes de proyecto', async () => {
      await orden('projectSettings');
      await window.waitForTimeout(600);
      encima.ajustes = await window.evaluate(() => Boolean(document.querySelector('[role="dialog"]')));
      await medirAgarraderas('ajustes', '[role="dialog"]');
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

    /*
      Y lo que cuelga de los tres puntos, que en el teléfono es casi todo el menú.

      El botón del logo no existe aquí, así que guardar, abrir, el buscador de
      órdenes, el mezclador y los ajustes de la aplicación viven todos detrás de
      esos tres puntos. Un menú largo ya se fue una vez por debajo de la barra de
      navegación del sistema con sus últimas opciones fuera de alcance, así que
      se comprueba que cabe, y de paso se miden sus filas y las de lo que abre.
    */
    const detras = {};
    await paso('los tres puntos', async () => {
      await window.getByTestId('titlebar-more').click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(600);
      detras.menu = await window.evaluate(() => {
        const m = document.querySelector('[role="menu"]');
        if (!m) return 'no se abre';
        const c = m.getBoundingClientRect();
        return c.bottom <= window.innerHeight + 1 && c.top >= -1 ? 'bien' : 'se sale por ' + Math.round(c.bottom - window.innerHeight) + 'px';
      });
      await medirAgarraderas('tres puntos', '[role="menu"]');
      await window.keyboard.press('Escape');
      await window.waitForTimeout(300);
    });

    await paso('buscador de órdenes', async () => {
      await orden('commandPalette');
      await window.waitForTimeout(700);
      detras.buscador = await window.evaluate(() => {
        const d = document.querySelector('[data-testid="command-palette"]');
        if (!d) return 'no se abre';
        const c = d.getBoundingClientRect();
        return c.bottom <= window.innerHeight + 1 && c.right <= window.innerWidth + 1 ? 'bien' : 'no cabe';
      });
      await medirAgarraderas('buscador de órdenes', '[data-testid="command-palette"]');
      // Y que lleve algo dentro, que es lo que no llevaba: el buscador se llena
      // aplanando el modelo del menú de la aplicación, y en el teléfono ese canal
      // no lo contestaba nadie, así que salía vacío. Aquí no se cuenta cuántas
      // hay: se usa una.
      detras.ordenes = await window.evaluate(
        () => document.querySelectorAll('[data-testid^="palette-item-"]').length,
      );
      const mezclador = window.getByTestId('palette-item-mixer');
      if (await mezclador.count()) {
        await mezclador.click({ force: true, timeout: 10_000 });
        await window.waitForTimeout(700);
        detras.ordenAbre = await window.evaluate(() => Boolean(document.querySelector('[data-testid="mixer-panel"]')));
        if (detras.ordenAbre) await orden('mixer');
      }
      await window.keyboard.press('Escape');
      await window.waitForTimeout(300);
    });

    await paso('ajustes de la aplicación', async () => {
      await orden('preferences');
      // Un respiro largo, y medido: el diálogo entra con un muelle que lo escala,
      // y a los 2 s un botón de 40 px todavía daba 38. A los 2,6 da 40.
      await window.waitForTimeout(2600);
      detras.preferencias = await window.evaluate(() => {
        const d = document.querySelector('[data-testid="preferences-dialog"]');
        if (!d) return 'no se abre';
        const c = d.getBoundingClientRect();
        return c.bottom <= window.innerHeight + 2 && c.top >= -2 ? 'bien' : 'se sale por ' + Math.round(c.bottom - window.innerHeight) + 'px';
      });
      await medirAgarraderas('ajustes de la aplicación', '[data-testid="preferences-dialog"]');
      await window.keyboard.press('Escape');
      await window.waitForTimeout(300);
    });

    check(
      'los tres puntos, el buscador de órdenes y los ajustes caben en el teléfono',
      [detras.menu, detras.buscador, detras.preferencias].every((v) => v === 'bien'),
      ['menu', 'buscador', 'preferencias'].map((k) => k + ': ' + detras[k]).join('; '),
    );

    check(
      'y el buscador tiene órdenes dentro, y la que se toca hace lo suyo',
      (detras.ordenes ?? 0) >= 20 && detras.ordenAbre === true,
      (detras.ordenes ?? 0) + ' órdenes; el mezclador se abre: ' + detras.ordenAbre,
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
    /*
      Y de lado, los diálogos.

      En un teléfono tumbado quedan 390 px de alto, y ahí es donde un diálogo
      alto se sale por abajo: ya pasó con la exportación, que de pie se veía y
      tumbada no. Que quepa no basta -tiene que poder recorrerse-, así que se
      comprueban las dos cosas.
    */
    const tumbados = {};
    for (const [nombre, abrir] of [
      ['exportación', async () => window.getByTestId('titlebar-export').click({ force: true, timeout: 20_000 })],
      ['ajustes', async () => orden('projectSettings')],
    ]) {
      await paso('de lado: ' + nombre, async () => {
        await abrir();
        await window.waitForTimeout(900);
        tumbados[nombre] = await window.evaluate(() => {
          const d = document.querySelector('[role="dialog"]');
          if (!d) return 'no se abre';
          const caja = d.getBoundingClientRect();
          if (caja.bottom > window.innerHeight + 2 || caja.top < -2) return 'se sale por ' + Math.round(caja.bottom - window.innerHeight) + 'px';
          // Lo que se sale por dentro tiene que poder recorrerse.
          const recorrible = [d, ...d.querySelectorAll('*')].some((e) => {
            const estilo = getComputedStyle(e);
            return e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(estilo.overflowY);
          });
          const sobra = [d, ...d.querySelectorAll('*')].some((e) => {
            const estilo = getComputedStyle(e);
            return e.scrollHeight > e.clientHeight + 4 && estilo.overflowY === 'hidden';
          });
          return sobra && !recorrible ? 'tiene algo dentro que no se puede recorrer' : 'bien';
        });
        await window.keyboard.press('Escape');
        await window.waitForTimeout(400);
      });
    }
    check(
      'y de lado los diálogos caben y se pueden recorrer',
      Object.values(tumbados).every((v) => v === 'bien'),
      Object.entries(tumbados).map(([k, v]) => k + ': ' + v).join('; '),
    );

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
    /*
      Y a casa por donde se vuelve en un teléfono: Atrás.

      No por el menú - eso es lo que probaba esto antes-, sino por el botón del
      sistema, que es lo único que hay: en 390 px no hay barra de menú ni flecha
      en la de arriba. Y Atrás, sin ningún menú ni diálogo abierto, no tenía a
      dónde ir: wry lo manda al historial del WebView, esta página nunca navega,
      así que cada Atrás era el último y se llevaba la aplicación por delante con
      lo que hubiera sin guardar.
    */
    const vuelta = {};
    await paso('a casa con Atrás', async () => {
      // Algo sin guardar, para que tenga algo que preguntar.
      await window.getByTestId('phone-tab-media').click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(500);
      await window.getByTestId('asset-add').first().click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(800);
      await window.evaluate(() => window.history.back());
      await window.waitForTimeout(1200);
      vuelta.pregunta = await window.evaluate(() => Boolean(document.querySelector('[role="alertdialog"]')));
      if (vuelta.pregunta) {
        await medirAgarraderas('la pregunta de guardar', '[role="alertdialog"]');
        await window.locator('[role="alertdialog"] button.button-primary').first().click({ force: true, timeout: 10_000 });
        await window.waitForTimeout(2500);
      }
      vuelta.enCasa = await window.evaluate(() => Boolean(document.querySelector('[data-testid="home-create"]')));
      vuelta.guardado = await window.evaluate(async () => {
        const lista = await window.filmora.projectsList();
        return lista.length > 0 ? lista[0].clipCount : null;
      });
    });

    check(
      'Atrás no se lleva la aplicación: pregunta si guardar y vuelve al inicio con el trabajo escrito',
      vuelta.pregunta === true && vuelta.enCasa === true && (vuelta.guardado ?? 0) > 0,
      `pregunta: ${vuelta.pregunta}; en el inicio: ${vuelta.enCasa}; cortes en el fichero: ${vuelta.guardado}`,
    );

    if (process.env.AGARRADERAS) console.log([...cortas.keys()].join('\n'));
    check(
      'ninguna agarradera del teléfono baja de 40 px, en ninguna parada',
      cortas.size === 0,
      cortas.size ? [...cortas.keys()].slice(0, 8).join(', ') + (cortas.size > 8 ? ' (y ' + (cortas.size - 8) + ' más)' : '') : 'todas de 40 px o más',
    );

    check(
      'y en ninguna parada queda algo que tocar fuera de alcance',
      inalcanzable.size === 0,
      inalcanzable.size ? [...inalcanzable.keys()].slice(0, 5).join(' | ') : 'todo alcanzable',
    );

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
