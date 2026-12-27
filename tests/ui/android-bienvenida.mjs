import { abrirWebView, marcador } from './android-webview.mjs';

/**
 * Lo primero que ve quien lo abre: `node tests/ui/android-bienvenida.mjs`
 *
 * El recorrido de bienvenida se abre solo la primera vez que aparece el editor
 * y se pone por encima de todo, con un foco sobre la parte que explica. En el
 * teléfono **no aparecía nunca**, y no estaba apagado a propósito: el puente de
 * Android es un Proxy que fabrica una función para cada miembro que no conoce,
 * `automated` no estaba entre los que conoce, y una función es cierta. O sea
 * que preguntar «¿esto es una prueba automática?» respondía que sí, siempre.
 *
 * Y si hubiera aparecido, habría sido peor: de sus seis paradas, cuatro no
 * existen en un teléfono. Los paneles se montan de uno en uno -el que diga la
 * ficha de abajo-, así que `[data-panel="media"]` sólo está cuando ya estás en
 * Medios, y el selector de espacios de trabajo no se monta nunca. El recorrido
 * se habría quedado sin nada que iluminar, oscureciendo la pantalla entera
 * para contar que se arrastra con el ratón y que el botón derecho enseña más.
 *
 * Esto comprueba las dos cosas: que sale, y que las cinco paradas del teléfono
 * iluminan algo que está de verdad en la pantalla, con la tarjeta dentro de los
 * bordes y sin una palabra de ratón.
 *
 * Las demás baterías abren la página con `?automatizado=1` justo para que esto
 * no les caiga encima; ésta la abre sin la consulta, que es como la abre un
 * teléfono recién instalado.
 *
 * Necesita el empaquetado:
 *   npx vite build --config vite.config.android.ts
 */

const { check, terminar } = marcador();

/*
  Lo que no se puede hacer con un dedo, dicho en la pantalla.

  Arrastrar no está en la lista, y es a propósito: un corte se mueve tocándolo
  y deslizándolo, que es exactamente arrastrar, y así lo dice CapCut. Lo que no
  existe en una pantalla táctil es el botón derecho, el doble clic, pasar por
  encima sin tocar y el Explorador de Windows.
*/
const DE_RATON = /right-click|double-click|\bhover\b|\bmouse\b|Explorer|clic derecho|doble clic|el ratón/i;

async function main() {
  // Sin `?automatizado=1`: así es como la abre un teléfono de verdad.
  const { window, errores, cerrar } = await abrirWebView({ carpeta: 'android-bienvenida', tour: true });
  try {
    await window.getByRole('heading', { name: /STOOK CREATOR FILMS/ }).waitFor({ timeout: 30_000 });
    await window.getByTestId('home-create').click({ force: true, timeout: 30_000 });
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });

    const recorrido = window.getByTestId('welcome-tour');
    let salio = false;
    try {
      await recorrido.waitFor({ timeout: 15_000 });
      salio = true;
    } catch {
      salio = false;
    }
    check(
      'el recorrido de bienvenida sale solo la primera vez, también en el teléfono',
      salio,
      salio ? '' : 'no apareció: mira si el puente contesta a automated',
    );
    if (!salio) return;

    const paradas = [];
    for (let i = 0; i < 6; i += 1) {
      const paso = await window.evaluate(() => {
        const caja = document.querySelector('[data-testid="welcome-tour"] .scf-rise');
        const foco = document.querySelector('[data-testid="welcome-tour-spotlight"]');
        const c = caja?.getBoundingClientRect();
        const f = foco?.getBoundingClientRect();
        return {
          cuenta: document.querySelector('[data-testid="welcome-tour-count"]')?.textContent ?? '',
          titulo: (document.querySelector('[data-testid="welcome-tour-title"]')?.textContent ?? '').trim(),
          texto: (caja?.querySelector('p')?.textContent ?? '').trim(),
          // Hay foco, y cae dentro de la pantalla: una parada que apunta a algo
          // que no se ha montado deja la pantalla entera oscura y sin foco.
          foco: Boolean(f && f.width > 0 && f.height > 0 && f.bottom > 0 && f.top < window.innerHeight),
          dentro: Boolean(c && c.left >= 0 && c.right <= window.innerWidth && c.top >= 0 && c.bottom <= window.innerHeight),
        };
      });
      paradas.push(paso);
      const siguiente = window.getByTestId('welcome-tour-next');
      if (!(await siguiente.isVisible().catch(() => false))) break;
      await siguiente.click({ force: true, timeout: 20_000 });
      await window.waitForTimeout(500);
      if (!(await recorrido.isVisible().catch(() => false))) break;
    }

    check(
      'cinco paradas, las que en un teléfono existen',
      paradas.length === 5 && paradas[0].cuenta.endsWith('of 5'),
      `${paradas.length}: ${paradas.map((p) => p.titulo).join(', ')}`,
    );
    const sinFoco = paradas.filter((p) => !p.foco).map((p) => p.titulo);
    check(
      'cada una ilumina algo que está en la pantalla, no la pantalla entera a oscuras',
      sinFoco.length === 0,
      sinFoco.join(', '),
    );
    const fuera = paradas.filter((p) => !p.dentro).map((p) => p.titulo);
    check('y la tarjeta cabe entera, sin salirse por los lados', fuera.length === 0, fuera.join(', '));
    const raton = paradas.filter((p) => DE_RATON.test(p.texto)).map((p) => p.titulo);
    check(
      'y no explica gestos que en un teléfono no se pueden hacer',
      raton.length === 0,
      raton.length > 0 ? `${raton.join(', ')}: ${paradas.find((p) => DE_RATON.test(p.texto))?.texto.slice(0, 80)}` : '',
    );

    const cerrado = await window.getByTestId('welcome-tour').isVisible().catch(() => false);
    check('al terminarlo se va y deja el editor', !cerrado, cerrado ? 'sigue ahí' : '');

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
