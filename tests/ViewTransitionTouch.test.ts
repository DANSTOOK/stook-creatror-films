import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Una transición de vista deja la página fuera de alcance mientras dura.
 *
 * El navegador enseña una foto, y `elementFromPoint` contesta `html` porque
 * dentro de la página no hay nada que se pueda tocar. Con ratón eso sale
 * gratis: la mano viaja, y cuando llega la transición terminó hace rato. Un
 * dedo no viaja -ya está en el cristal- y toca en cuanto aparece la cosa.
 *
 * Y la ventana muerta no son los 480 ms de la animación: la transición captura,
 * ejecuta el cambio -que al abrir un proyecto es montar el editor entero- y
 * sólo entonces anima. Medido en el empaquetado de Android a 390x844, **la
 * interfaz no contestó nada entre 600 y 1000 ms** después de abrir un proyecto,
 * y el primer toque en la ficha «Medios» se perdía entero.
 */

/** Un `document` y un `window` de mentira, que es lo que este módulo mira. */
function finge({ coarse, reduced = false, tiene = true }: { coarse: boolean; reduced?: boolean; tiene?: boolean }): {
  empezadas: () => number;
} {
  let empezadas = 0;
  vi.stubGlobal('document', {
    documentElement: { getAttribute: (nombre: string) => (nombre === 'data-motion' && reduced ? 'reduced' : null) },
    ...(tiene
      ? {
          startViewTransition: (cambio: () => void) => {
            empezadas += 1;
            cambio();
            return { finished: Promise.resolve(), ready: Promise.resolve(), updateCallbackDone: Promise.resolve() };
          },
        }
      : {}),
  });
  vi.stubGlobal('window', {
    matchMedia: (consulta: string) => ({
      matches: consulta.includes('pointer: coarse') ? coarse : consulta.includes('prefers-reduced-motion') ? reduced : false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { empezadas: () => empezadas };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('withViewTransition', () => {
  it('con ratón anima: ésa es la que se escribió', async () => {
    const espia = finge({ coarse: false });
    const { withViewTransition } = await import('@renderer/motion/viewTransition');

    let hecho = false;
    await withViewTransition(() => {
      hecho = true;
    });

    expect(hecho).toBe(true);
    expect(espia.empezadas()).toBe(1);
  });

  it('con un dedo no anima, y el cambio se aplica igual', async () => {
    const espia = finge({ coarse: true });
    const { withViewTransition } = await import('@renderer/motion/viewTransition');

    let hecho = false;
    await withViewTransition(() => {
      hecho = true;
    });

    // Lo que importa de las dos cosas: el cambio sí, la foto que tapa no.
    expect(hecho).toBe(true);
    expect(espia.empezadas()).toBe(0);
  });

  it('y donde no hay transiciones tampoco se pierde el cambio', async () => {
    finge({ coarse: false, tiene: false });
    const { withViewTransition } = await import('@renderer/motion/viewTransition');

    let hecho = false;
    await withViewTransition(() => {
      hecho = true;
    });

    expect(hecho).toBe(true);
  });
});
