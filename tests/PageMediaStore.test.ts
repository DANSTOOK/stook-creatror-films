import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@shared/types';
import {
  canStoreMedia,
  MEDIA_FOLDER,
  referencedMedia,
  sweepUnreferenced,
  isStoredMedia,
  listStoredMedia,
  megabytes,
  readStoredMedia,
  storeMedia,
  storedMediaUsage,
  sweepStoredMedia,
} from '@renderer/media/pageStore';
import { rehydrateAssets } from '@renderer/media/importMedia';

/**
 * Que un proyecto guardado en el teléfono valga algo al reabrirlo.
 *
 * Antes de esto, `rehydrateAssets` marcaba **todos** los medios como perdidos
 * en cuanto no había proceso principal: el selector de archivos de Android
 * entrega un `File` y nada más, el `blob:` muere con la página, y volver a
 * vincular necesita un diálogo nativo que allí no hay. La prueba que importa
 * es la del viaje entero: se guarda una copia, se simula cerrar la aplicación
 * (otra sesión, otras URL) y el medio vuelve.
 */

/** Un OPFS de mentira: carpetas de verdad no hay en Node, pero su forma sí. */
function fingeOpfs(opciones: { quota?: number; usage?: number; sinEntries?: boolean } = {}): Map<string, Blob> {
  const ficheros = new Map<string, Blob>();

  const carpeta = {
    async getFileHandle(nombre: string, opts?: { create?: boolean }) {
      if (!ficheros.has(nombre)) {
        if (!opts?.create) throw new Error('NotFoundError');
        ficheros.set(nombre, new Blob([]));
      }
      return {
        kind: 'file' as const,
        getFile: async () => ficheros.get(nombre) ?? new Blob([]),
        createWritable: async () => ({
          async write(datos: Blob | BufferSource) {
            ficheros.set(nombre, datos instanceof Blob ? datos : new Blob([datos as BlobPart]));
          },
          async close() {},
        }),
      };
    },
    async removeEntry(nombre: string) {
      if (!ficheros.delete(nombre)) throw new Error('NotFoundError');
    },
    ...(opciones.sinEntries
      ? {}
      : {
          entries: async function* () {
            for (const [nombre, blob] of [...ficheros]) {
              yield [nombre, { kind: 'file', getFile: async () => blob }] as [string, { kind: string; getFile: () => Promise<Blob> }];
            }
          },
        }),
  };

  vi.stubGlobal('navigator', {
    storage: {
      getDirectory: async () => ({ getDirectoryHandle: async () => carpeta }),
      estimate: async () => ({
        usage: opciones.usage ?? [...ficheros.values()].reduce((suma, b) => suma + b.size, 0),
        quota: opciones.quota ?? 1024 * 1024 * 1024,
      }),
    },
  });

  let n = 0;
  vi.stubGlobal('URL', Object.assign(Object.create(URL), URL, { createObjectURL: () => `blob:sesion-nueva/${(n += 1)}` }));

  return ficheros;
}

const medio = (bytes: number): Blob => new Blob([new Uint8Array(bytes)], { type: 'video/mp4' });

const activo = (sourcePath: string | undefined): MediaAsset =>
  ({
    id: 'asset-1',
    name: 'toma.mp4',
    uri: 'blob:la-sesion-de-antes/1',
    kind: 'video',
    durationFrames: 90,
    durationSeconds: 3,
    width: 1920,
    height: 1080,
    hasAlphaChannel: false,
    ...(sourcePath ? { sourcePath } : {}),
  }) as MediaAsset;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('canStoreMedia', () => {
  it('es que sí donde hay OPFS y no hay proceso principal', () => {
    fingeOpfs();
    expect(canStoreMedia()).toBe(true);
  });

  it('es que no bajo Electron, donde copiar duplicaría cada importación para nada', () => {
    fingeOpfs();
    vi.stubGlobal('window', { filmora: { native: true } });
    expect(canStoreMedia()).toBe(false);
  });

  it('es que no en un navegador sin OPFS, donde no hay dónde copiar', () => {
    vi.stubGlobal('navigator', {});
    expect(canStoreMedia()).toBe(false);
  });
});

describe('guardar una copia', () => {
  it('escribe los bytes y devuelve una ruta que se reconoce como suya', async () => {
    const ficheros = fingeOpfs();
    const ruta = await storeMedia('toma.mp4', medio(2048));

    expect(isStoredMedia(ruta)).toBe(true);
    expect(ruta.endsWith('toma.mp4')).toBe(true);
    expect(ficheros.size).toBe(1);
    expect((await readStoredMedia(ruta))?.size).toBe(2048);
  });

  it('no pisa una copia que ya estaba: numera la segunda', async () => {
    fingeOpfs();
    const uno = await storeMedia('toma.mp4', medio(10));
    const dos = await storeMedia('toma.mp4', medio(20));

    expect(uno).not.toBe(dos);
    expect(dos).toContain('toma 2.mp4');
    expect((await readStoredMedia(uno))?.size).toBe(10);
    expect((await readStoredMedia(dos))?.size).toBe(20);
  });

  it('limpia el nombre, que acaba siendo un nombre de fichero', async () => {
    fingeOpfs();
    const ruta = await storeMedia('a/b:c*?.mp4', medio(4));
    expect(ruta.slice(ruta.indexOf('/') + 1)).not.toMatch(/[\\/:*?"<>|]/);
  });

  it('se niega antes de escribir cuando no cabe, en vez de llenar la cuota a medias', async () => {
    const ficheros = fingeOpfs({ quota: 1_000_000, usage: 900_000 });
    await expect(storeMedia('grande.mp4', medio(500_000))).rejects.toThrow();
    expect(ficheros.size).toBe(0);
  });

  it('retira la copia a medias si la escritura se corta', async () => {
    const ficheros = fingeOpfs();
    // El fichero se crea antes de escribirlo, así que una escritura que revienta
    // deja una copia que parece importable y no lo es.
    const carpeta = await (
      globalThis.navigator as unknown as {
        storage: { getDirectory(): Promise<{ getDirectoryHandle(): Promise<{ getFileHandle(n: string, o?: unknown): Promise<unknown> }> }> };
      }
    ).storage
      .getDirectory()
      .then((raiz) => raiz.getDirectoryHandle());
    const antes = carpeta.getFileHandle.bind(carpeta);
    carpeta.getFileHandle = (async (nombre: string, opts?: { create?: boolean }) => {
      const handle = (await antes(nombre, opts)) as object;
      return {
        ...handle,
        createWritable: async () => ({
          write: async () => {
            throw new Error('quota');
          },
          close: async () => {},
        }),
      };
    }) as typeof carpeta.getFileHandle;

    await expect(storeMedia('corta.mp4', medio(8))).rejects.toThrow('quota');
    expect(ficheros.size).toBe(0);
  });
});

describe('reabrir el proyecto', () => {
  it('devuelve el medio con una URL nueva, no perdido', async () => {
    fingeOpfs();
    const ruta = await storeMedia('toma.mp4', medio(1024));

    const [vuelto] = await rehydrateAssets([activo(ruta)]);

    expect(vuelto.missing).toBe(false);
    expect(vuelto.uri).toMatch(/^blob:sesion-nueva\//);
    expect(vuelto.uri).not.toBe('blob:la-sesion-de-antes/1');
  });

  it('lo da por perdido si nunca hubo copia, que es la verdad', async () => {
    fingeOpfs();
    const [vuelto] = await rehydrateAssets([activo(undefined)]);
    expect(vuelto.missing).toBe(true);
  });

  it('lo da por perdido si la copia ya no está', async () => {
    const ficheros = fingeOpfs();
    const ruta = await storeMedia('toma.mp4', medio(16));
    ficheros.clear();

    const [vuelto] = await rehydrateAssets([activo(ruta)]);
    expect(vuelto.missing).toBe(true);
  });

  it('tira el sonido y el proxy de la sesión anterior, que nadie ha vuelto a escribir', async () => {
    fingeOpfs();
    const ruta = await storeMedia('toma.mp4', medio(16));
    const con = { ...activo(ruta), audioUri: 'blob:muerto/1', proxyUri: 'blob:muerto/2' } as MediaAsset;

    const [vuelto] = await rehydrateAssets([con]);

    expect(vuelto.audioUri).toBeUndefined();
    expect(vuelto.proxyUri).toBeUndefined();
    expect(vuelto.missing).toBe(false);
  });

  it('no toca una ruta de escritorio: eso no es una copia suya', async () => {
    fingeOpfs();
    const [vuelto] = await rehydrateAssets([activo('C:\\Users\\yo\\Vídeos\\toma.mp4')]);
    expect(vuelto.missing).toBe(true);
  });
});

describe('cuánto ocupa, y devolver lo que ya no sirve', () => {
  it('cuenta los ficheros y los bytes, y de mayor a menor', async () => {
    fingeOpfs();
    await storeMedia('chico.mp4', medio(100));
    await storeMedia('grande.mp4', medio(5000));

    const lista = await listStoredMedia();
    expect(lista.map((e) => e.bytes)).toEqual([5000, 100]);

    const uso = await storedMediaUsage();
    expect(uso.files).toBe(2);
    expect(uso.bytes).toBe(5100);
    expect(uso.quota).toBe(1024 * 1024 * 1024);
  });

  it('borra sólo lo que ningún proyecto nombra', async () => {
    const ficheros = fingeOpfs();
    const sigue = await storeMedia('en-uso.mp4', medio(10));
    await storeMedia('huerfano.mp4', medio(7000));

    const barrido = await sweepStoredMedia([sigue, 'C:\\otra\\cosa.mp4']);

    expect(barrido).toEqual({ removed: 1, bytes: 7000 });
    expect([...ficheros.keys()]).toEqual(['en-uso.mp4']);
  });

  it('no barre nada donde la carpeta no se puede listar, en vez de adivinar', async () => {
    const ficheros = fingeOpfs({ sinEntries: true });
    await storeMedia('a.mp4', medio(10));

    expect(await sweepStoredMedia([])).toEqual({ removed: 0, bytes: 0 });
    expect(await listStoredMedia()).toEqual([]);
    expect(ficheros.size).toBe(1);
  });
});

describe('megabytes', () => {
  it('no dice «0 MB» de una foto', () => {
    expect(megabytes(400 * 1024)).toBe('400 kB');
    expect(megabytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(megabytes(3 * 1024 * 1024 * 1024)).toBe('3.0 GB');
  });
});

describe('qué copias nombra cada proyecto', () => {
  const documento = (rutas: Array<string | undefined>): string =>
    JSON.stringify({ assets: rutas.map((sourcePath, i) => ({ id: `a${i}`, ...(sourcePath ? { sourcePath } : {}) })) });

  it('saca las suyas y deja fuera las del escritorio', () => {
    const { keep, unreadable } = referencedMedia([
      documento([`${MEDIA_FOLDER}/una.mp4`, 'C:\\Users\\yo\\otra.mp4', undefined]),
      documento([`${MEDIA_FOLDER}/dos.mp4`, `${MEDIA_FOLDER}/una.mp4`]),
    ]);

    expect([...keep].sort()).toEqual([`${MEDIA_FOLDER}/dos.mp4`, `${MEDIA_FOLDER}/una.mp4`]);
    expect(unreadable).toBe(0);
  });

  it('cuenta los proyectos que no se dejan leer en vez de tomarlos por vacíos', () => {
    const { keep, unreadable } = referencedMedia(['{esto no es json', documento([`${MEDIA_FOLDER}/una.mp4`])]);
    expect(keep.size).toBe(1);
    expect(unreadable).toBe(1);
  });

  it('un proyecto roto cancela el barrido entero: su metraje es lo único que podría arreglarlo', async () => {
    const ficheros = fingeOpfs();
    await storeMedia('suelta.mp4', medio(1000));

    const salida = await sweepUnreferenced(['{roto']);

    expect(salida).toEqual({ removed: 0, bytes: 0, refused: true });
    expect(ficheros.size).toBe(1);
  });

  it('y con los proyectos legibles devuelve lo que sobra', async () => {
    const ficheros = fingeOpfs();
    const usada = await storeMedia('en-uso.mp4', medio(10));
    await storeMedia('suelta.mp4', medio(1000));

    const salida = await sweepUnreferenced([documento([usada])]);

    expect(salida).toEqual({ removed: 1, bytes: 1000, refused: false });
    expect([...ficheros.keys()]).toEqual(['en-uso.mp4']);
  });
});
