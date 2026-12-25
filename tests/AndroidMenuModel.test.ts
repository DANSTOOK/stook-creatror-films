import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { menuEnLaPagina } from '../src/android/menu';
import type { AppMenuEntry } from '@shared/types/ipc';

/*
  El menú que el teléfono se hace a sí mismo, contra el que de verdad atiende.

  En el teléfono no hay barra de menú: el buscador de órdenes se llena aplanando
  este modelo, y es la única forma de llegar a casi todo. Una orden con un `id`
  que el pintor no reparte sale ahí, se puede tocar, y no hace nada - que es
  exactamente el fallo que se acaba de arreglar, sólo que al revés.

  El reparto del pintor es un `switch (command)` en App.tsx. Esta prueba lee sus
  `case` del fichero: es tosco, y a cambio no hay forma de que el modelo y el
  reparto se separen sin que algo se queje. Se leen todos los `case` del fichero,
  no sólo los de ese switch, así que un `id` que coincida con el `case` de otro
  switch pasaría; para lo que esto vigila -un `id` mal escrito o una orden que ya
  no existe- basta.
*/
const APP = resolve(__dirname, '..', 'src', 'renderer', 'App.tsx');

const aplanar = (entradas: readonly AppMenuEntry[]): AppMenuEntry[] =>
  entradas.flatMap((e) => (e.submenu && e.submenu.length > 0 ? aplanar(e.submenu) : [e]));

describe('el menú de Android', () => {
  it('sólo ofrece órdenes que el pintor reparte', async () => {
    const fuente = readFileSync(APP, 'utf8');
    const atendidas = new Set([...fuente.matchAll(/case '([A-Za-z]+)':/g)].map((m) => m[1]));
    expect(atendidas.size).toBeGreaterThan(20);

    const modelo = (await (menuEnLaPagina().appMenuModel as () => Promise<AppMenuEntry[]>)()) as AppMenuEntry[];
    const sueltas = aplanar(modelo)
      .map((e) => e.id)
      .filter((id): id is string => typeof id === 'string')
      .filter((id) => !atendidas.has(id));
    expect(sueltas).toEqual([]);
  });

  it('cada línea tiene su id, su nombre y nada repetido', async () => {
    const modelo = (await (menuEnLaPagina().appMenuModel as () => Promise<AppMenuEntry[]>)()) as AppMenuEntry[];
    const hojas = aplanar(modelo);
    expect(hojas.length).toBeGreaterThan(20);
    for (const hoja of hojas) {
      expect(hoja.id, `una línea sin id: ${hoja.label}`).toBeTruthy();
      // Sin traducir, `t` devuelve la clave: lo que no vale es que esté vacío.
      expect(hoja.label.length, `una línea sin nombre: ${hoja.id}`).toBeGreaterThan(0);
      expect(hoja.enabled).toBe(true);
    }
    const ids = hojas.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Y los grupos: ninguno vacío, porque un grupo vacío no se ve y engaña al leerlo.
    for (const grupo of modelo) {
      expect(grupo.type).toBe('submenu');
      expect(grupo.submenu?.length ?? 0).toBeGreaterThan(0);
    }
  });
});
