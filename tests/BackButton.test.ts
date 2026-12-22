import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The phone's Back button closes the layer on top, not the app.
 *
 * Found on the device: Back with a track's long-press menu open put the whole
 * editor out, project and all. wry routes Back into the WebView's history -
 * goBack() when there is anywhere to go, and otherwise it lets the activity
 * finish - and a page that never navigates never has anywhere to go.
 *
 * What is checked here is the invariant the fix rests on: one history entry
 * of ours per open layer, however the layers close. One too few and Back
 * reaches the app with a menu still open; one too many and a Back press does
 * nothing at all, which is worse than either.
 */

interface Oyente {
  (): void;
}

/** A window with a history, enough of one to spend entries against. */
function ventanaFalsa() {
  const oyentes: Oyente[] = [];
  const entradas: unknown[] = [];
  return {
    history: {
      pushState: (estado: unknown): void => {
        entradas.push(estado);
      },
      back: (): void => {
        if (entradas.length === 0) return;
        entradas.pop();
        for (const oyente of [...oyentes]) oyente();
      },
    },
    addEventListener: (nombre: string, oyente: Oyente): void => {
      if (nombre === 'popstate') oyentes.push(oyente);
    },
    removeEventListener: (): void => undefined,
    /** Cuántas entradas quedan por gastar. */
    entradas: (): number => entradas.length,
    /**
     * Una pulsación de Atrás, como la resuelve wry: si queda entrada la
     * gasta, y si no, se lleva la aplicación por delante.
     */
    atras: (): 'capa' | 'la aplicación' => {
      if (entradas.length === 0) return 'la aplicación';
      entradas.pop();
      for (const oyente of [...oyentes]) oyente();
      return 'capa';
    },
  };
}

async function montar() {
  vi.resetModules();
  const ventana = ventanaFalsa();
  vi.stubGlobal('window', ventana);
  const modulo = await import('@renderer/layout/backStack');
  return { ventana, ...modulo };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('el botón Atrás de Android', () => {
  it('cierra el menú abierto en vez de la aplicación', async () => {
    const { ventana, pushBackLayer, openBackLayers } = await montar();
    let menuAbierto = true;
    pushBackLayer(() => {
      menuAbierto = false;
    });

    expect(openBackLayers()).toBe(1);
    expect(ventana.entradas()).toBe(1);
    expect(ventana.atras()).toBe('capa');
    expect(menuAbierto).toBe(false);
    expect(openBackLayers()).toBe(0);
  });

  it('con nada abierto, Atrás sigue siendo Atrás', async () => {
    const { ventana } = await montar();
    expect(ventana.atras()).toBe('la aplicación');
  });

  it('cierra la de arriba primero: un diálogo sobre un menú', async () => {
    const { ventana, pushBackLayer } = await montar();
    const cerradas: string[] = [];
    pushBackLayer(() => cerradas.push('menú'));
    pushBackLayer(() => cerradas.push('diálogo'));

    expect(ventana.entradas()).toBe(2);
    ventana.atras();
    expect(cerradas).toEqual(['diálogo']);
    ventana.atras();
    expect(cerradas).toEqual(['diálogo', 'menú']);
    expect(ventana.atras()).toBe('la aplicación');
  });

  it('devuelve la entrada cuando la capa se cierra por otro camino', async () => {
    const { ventana, pushBackLayer, openBackLayers } = await montar();
    let cerrada = false;
    const soltar = pushBackLayer(() => {
      cerrada = true;
    });

    // Escape, o un toque fuera: la capa se va sin que nadie pulse Atrás.
    soltar();
    expect(openBackLayers()).toBe(0);
    expect(ventana.entradas()).toBe(0);
    // Y la pulsación siguiente no se gasta en una entrada muerta.
    expect(ventana.atras()).toBe('la aplicación');
    expect(cerrada).toBe(false);
  });

  it('cuadra aunque se cierre la de abajo primero', async () => {
    const { ventana, pushBackLayer, openBackLayers } = await montar();
    const cerradas: string[] = [];
    const soltarMenu = pushBackLayer(() => cerradas.push('menú'));
    pushBackLayer(() => cerradas.push('diálogo'));

    soltarMenu();
    expect(openBackLayers()).toBe(1);
    expect(ventana.entradas()).toBe(1);
    expect(ventana.atras()).toBe('capa');
    expect(cerradas).toEqual(['diálogo']);
  });

  it('soltar dos veces no gasta una entrada de más', async () => {
    const { ventana, pushBackLayer } = await montar();
    const soltar = pushBackLayer(() => undefined);
    pushBackLayer(() => undefined);

    soltar();
    soltar();
    expect(ventana.entradas()).toBe(1);
  });
});
