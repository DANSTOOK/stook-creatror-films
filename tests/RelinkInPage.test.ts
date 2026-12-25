import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@shared/types';

/**
 * Volver a vincular un medio sin diálogo nativo.
 *
 * En el teléfono todo lo que un proyecto nombra es una copia que guarda la
 * aplicación, así que un proyecto que venga de otro aparato se abre con todo
 * perdido - y `canRelink()` decía que no, porque preguntaba por el proceso
 * principal. Era un callejón sin salida: el aviso decía «no se encuentran 3
 * archivos» y no había nada que tocar.
 *
 * Aquí se prueba el camino de la página entero: el selector del sistema, la
 * comprobación de que lo elegido es del mismo tipo, la copia nueva y el corte
 * de la línea de tiempo siguiendo a la URL.
 */

const elegido: { fichero: File | null } = { fichero: null };
const guardadas: Array<{ name: string; bytes: number }> = [];
const avisos: Array<{ texto: string; tono: string }> = [];

vi.mock('@renderer/media/pickFile', () => ({
  elegirFichero: async () => elegido.fichero,
}));

vi.mock('@renderer/media/pageStore', () => ({
  canStoreMedia: () => true,
  storeMedia: async (name: string, blob: Blob) => {
    guardadas.push({ name, bytes: blob.size });
    return `Media on this device/${name}`;
  },
}));

vi.mock('@renderer/notifications/notifications', () => ({
  notify: (texto: string, tono = 'info') => {
    avisos.push({ texto, tono });
    return avisos.length;
  },
  dismissNotification: () => undefined,
}));

const { canRelink, relinkMissing } = await import('@renderer/media/relink');
const { useProjectStore } = await import('@renderer/store/useProjectStore');

const perdido = (): MediaAsset => ({
  id: 'asset-1',
  name: 'toma.mp4',
  uri: 'blob:la-sesion-de-antes/1',
  sourcePath: 'Media on this device/toma.mp4',
  kind: 'video',
  durationFrames: 90,
  durationSeconds: 3,
  width: 1920,
  height: 1080,
  hasAlphaChannel: false,
  missing: true,
});

/** Un fichero como lo entrega el selector del sistema. */
const fichero = (nombre: string, tipo: string, bytes = 32): File =>
  new File([new Uint8Array(bytes)], nombre, { type: tipo });

beforeEach(() => {
  elegido.fichero = null;
  guardadas.length = 0;
  avisos.length = 0;
  vi.stubGlobal('URL', Object.assign(Object.create(URL), URL, { createObjectURL: () => 'blob:la-de-ahora/1' }));
  useProjectStore.getState().loadDocument({
    assets: [perdido()],
    project: {
      ...useProjectStore.getState().project,
      clips: {},
    },
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('canRelink', () => {
  it('es que sí donde la aplicación guarda copias, aunque no haya proceso principal', () => {
    expect(canRelink()).toBe(true);
  });
});

describe('relinkMissing en la página', () => {
  it('no hace nada si no se elige fichero, y no deja copias por ahí', async () => {
    expect(await relinkMissing(perdido())).toBe(0);
    expect(guardadas).toEqual([]);
  });

  it('se niega si lo elegido es de otro tipo, y lo dice', async () => {
    elegido.fichero = fichero('musica.mp3', 'audio/mpeg');

    expect(await relinkMissing(perdido())).toBe(0);
    expect(guardadas).toEqual([]);
    expect(avisos.at(-1)?.tono).toBe('error');
  });

  it('guarda la copia nueva y deja el medio vinculado', async () => {
    elegido.fichero = fichero('toma.mp4', 'video/mp4', 64);

    expect(await relinkMissing(perdido())).toBe(1);
    expect(guardadas).toEqual([{ name: 'toma.mp4', bytes: 64 }]);

    const vuelto = useProjectStore.getState().assets[0];
    expect(vuelto.missing).toBe(false);
    expect(vuelto.uri).toBe('blob:la-de-ahora/1');
    expect(vuelto.sourcePath).toBe('Media on this device/toma.mp4');
    expect(avisos.at(-1)?.tono).toBe('success');
  });

  it('y los cortes de la línea de tiempo siguen a la URL nueva', async () => {
    const estado = useProjectStore.getState();
    const pista = estado.project.tracks[0];
    estado.loadDocument({
      assets: [perdido()],
      project: {
        ...estado.project,
        // Un corte hecho a mano: de todo lo que tiene un corte, lo único que
        // esta prueba mira es a qué URL apunta.
        clips: {
          'clip-1': { id: 'clip-1', trackId: pista.id, sourceUri: 'blob:la-sesion-de-antes/1', startFrame: 0, durationFrames: 90 },
        },
      },
    } as never);
    const antes = useProjectStore.getState().project.clips['clip-1'];
    expect(antes?.sourceUri).toBe('blob:la-sesion-de-antes/1');

    elegido.fichero = fichero('toma.mp4', 'video/mp4');
    expect(await relinkMissing(perdido())).toBe(1);

    expect(useProjectStore.getState().project.clips['clip-1'].sourceUri).toBe('blob:la-de-ahora/1');
  });

  it('un fichero sin tipo se guarda igual, con el que le toca por la extensión', async () => {
    elegido.fichero = new File([new Uint8Array(16)], 'toma.mp4', { type: '' });

    expect(await relinkMissing(perdido())).toBe(1);
    expect(guardadas).toEqual([{ name: 'toma.mp4', bytes: 16 }]);
  });
});
