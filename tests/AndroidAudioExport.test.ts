import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sacar el sonido solo en un teléfono.
 *
 * El diálogo de exportación tenía dos botones para esto -MP3 y WAV- y en
 * Android los dos acababan igual: `exportDeliver` es del montón «nativo» y se
 * rechazaba. Eran 44 px de botón cuyo único final posible era un error.
 *
 * Lo que se prueba aquí:
 *
 *   - que el WAV sale bien **byte a byte**, porque es una cabecera de 44 bytes
 *     con cuentas exactas dentro y una mal hecha da un fichero que unos
 *     reproductores abren y otros no;
 *   - que los picos se recortan antes de convertir, que es lo que separa un
 *     recorte limpio de un chasquido;
 *   - que `exportDeliver` entrega con su nombre y su extensión, y que el GIF
 *     se niega **diciendo por qué** en vez de «necesita código nativo».
 */

const avisos: Array<{ texto: string; tono: string }> = [];

vi.mock('@renderer/notifications/notifications', () => ({
  notify: (texto: string, tono = 'info') => {
    avisos.push({ texto, tono });
    return avisos.length;
  },
  dismissNotification: () => undefined,
}));

const { empaquetarWav, exportarEnLaPagina } = await import('../src/android/exportar');

/** Una mezcla como la que deja el pintor: float intercalados, en trozos. */
const mezcla = (trozos: number[][], muestreo = 48000, canales = 2) => ({
  trozos: trozos.map((t) => new Float32Array(t)),
  muestreo,
  canales,
});

const leer = async (blob: Blob): Promise<DataView> => new DataView(await blob.arrayBuffer());
const texto = (vista: DataView, en: number, largo: number): string =>
  Array.from({ length: largo }, (_, i) => String.fromCharCode(vista.getUint8(en + i))).join('');

beforeEach(() => {
  avisos.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('el WAV, byte a byte', () => {
  it('escribe una cabecera que cuadra con lo que lleva dentro', async () => {
    const vista = await leer(empaquetarWav(mezcla([[0, 0, 0, 0]], 44100, 2)));

    expect(texto(vista, 0, 4)).toBe('RIFF');
    expect(texto(vista, 8, 4)).toBe('WAVE');
    expect(texto(vista, 12, 4)).toBe('fmt ');
    expect(texto(vista, 36, 4)).toBe('data');

    expect(vista.getUint32(16, true)).toBe(16); // tamaño del bloque fmt
    expect(vista.getUint16(20, true)).toBe(1); // PCM
    expect(vista.getUint16(22, true)).toBe(2); // canales
    expect(vista.getUint32(24, true)).toBe(44100);
    expect(vista.getUint32(28, true)).toBe(44100 * 2 * 2); // bytes por segundo
    expect(vista.getUint16(32, true)).toBe(4); // bytes por fotograma
    expect(vista.getUint16(34, true)).toBe(16); // bits
    expect(vista.getUint32(40, true)).toBe(8); // 4 muestras de 2 bytes
    expect(vista.getUint32(4, true)).toBe(36 + 8); // el tamaño RIFF, que es el resto del fichero
    expect(vista.byteLength).toBe(44 + 8);
  });

  it('convierte las muestras a 16 bits sin pasarse por arriba ni por abajo', async () => {
    const vista = await leer(empaquetarWav(mezcla([[0, 1, -1, 0.5]], 48000, 1)));

    expect(vista.getInt16(44, true)).toBe(0);
    expect(vista.getInt16(46, true)).toBe(32767); // el máximo positivo, no 32768
    expect(vista.getInt16(48, true)).toBe(-32768); // el mínimo, que sí llega
    expect(vista.getInt16(50, true)).toBe(16384); // la mitad
  });

  it('recorta los picos en vez de dejar que den la vuelta', async () => {
    // Un +1.5 convertido sin recortar da la vuelta y suena como un chasquido.
    const vista = await leer(empaquetarWav(mezcla([[1.5, -2.3]], 48000, 1)));

    expect(vista.getInt16(44, true)).toBe(32767);
    expect(vista.getInt16(46, true)).toBe(-32768);
  });

  it('pega los trozos en orden, que es el orden en que se mezclaron', async () => {
    const vista = await leer(empaquetarWav(mezcla([[1], [-1], [0.5]], 48000, 1)));

    expect(vista.getUint32(40, true)).toBe(6);
    expect([vista.getInt16(44, true), vista.getInt16(46, true), vista.getInt16(48, true)]).toEqual([32767, -32768, 16384]);
  });

  it('una mezcla vacía da un WAV válido y vacío, no un fichero roto', async () => {
    const vista = await leer(empaquetarWav(mezcla([], 48000, 2)));
    expect(vista.byteLength).toBe(44);
    expect(vista.getUint32(40, true)).toBe(0);
  });
});

describe('exportDeliver en la página', () => {
  const puente = () => exportarEnLaPagina() as Record<string, (...args: never[]) => Promise<unknown>>;

  it('entrega el sonido con su nombre limpio y su extensión', async () => {
    const api = puente();
    const clave = (await api.exportAudioOpen()) as string;
    await (api.exportAudioAppend as unknown as (c: string, b: ArrayBuffer) => Promise<void>)(
      clave,
      new Float32Array([0.25, -0.25, 0.5, -0.5]).buffer,
    );
    await (api.exportAudioClose as unknown as (c: string, d?: boolean) => Promise<void>)(clave, false);

    const ruta = (await (api.exportDeliver as unknown as (
      destino: string,
      nombre: string,
      tipo: string,
      fuente: string,
      opciones: { sampleRate?: number; channels?: number },
    ) => Promise<string>)('Vídeos exportados', 'mi: mezcla*.wav', 'wav', clave, { sampleRate: 48000, channels: 2 }));

    expect(ruta).toBe('Vídeos exportados/mi_ mezcla_.wav');
  });

  it('se niega con el GIF diciendo por qué, no con «falta código nativo»', async () => {
    const api = puente();
    await expect(
      (api.exportDeliver as unknown as (a: string, b: string, c: string, d: string, e: object) => Promise<string>)(
        'x',
        'y',
        'gif',
        'z',
        {},
      ),
    ).rejects.toThrow(/paleta|palette/i);
  });

  it('y si la mezcla ya no está, lo dice en vez de entregar un fichero mudo', async () => {
    const api = puente();
    await expect(
      (api.exportDeliver as unknown as (a: string, b: string, c: string, d: string, e: object) => Promise<string>)(
        'x',
        'y',
        'wav',
        'no-existe',
        {},
      ),
    ).rejects.toThrow();
  });

  /*
    El codificador de AAC del sistema admite una lista corta y cerrada de
    calidades. El de Windows -Media Foundation, que es lo que hay debajo de
    WebCodecs allí- sólo acepta 96, 128, 160 y 192 kbps a 48 kHz, y el
    aplicativo pedía 256 para estéreo (recommendedAudioBitrateKbps). Resultado
    medido en el empaquetado de Android: `isConfigSupported` contestaba que no,
    `codificarSonido` devolvía null y **el MP4 salía sin pista de sonido, sin
    decir una palabra**.
  */
  it('baja la calidad hasta una que el aparato acepte en vez de salir mudo', async () => {
    const pedidas: number[] = [];
    class CodificadorFalso {
      static async isConfigSupported(config: { bitrate: number }): Promise<{ supported: boolean }> {
        pedidas.push(config.bitrate);
        // Un aparato tacaño: de 128 kbps no pasa.
        return { supported: config.bitrate <= 128_000 };
      }

      encodeQueueSize = 0;
      private readonly salida: (trozo: unknown, meta: unknown) => void;
      constructor(opciones: { output: (trozo: unknown, meta: unknown) => void; error: (e: unknown) => void }) {
        this.salida = opciones.output;
      }
      configure(): void {}
      encode(): void {
        this.salida(
          {
            byteLength: 4,
            duration: (1024 / 48_000) * 1e6,
            copyTo: (destino: Uint8Array) => destino.set([1, 2, 3, 4]),
          },
          { decoderConfig: { description: new Uint8Array([0x12, 0x10]) } },
        );
      }
      async flush(): Promise<void> {}
      close(): void {}
    }
    vi.stubGlobal('AudioEncoder', CodificadorFalso);
    vi.stubGlobal('AudioData', class { constructor(_: unknown) {} });

    const api = puente();
    const clave = (await api.exportAudioOpen()) as string;
    await (api.exportAudioAppend as unknown as (c: string, b: ArrayBuffer) => Promise<void>)(
      clave,
      new Float32Array(2048).buffer,
    );
    await (api.exportAudioClose as unknown as (c: string, d?: boolean) => Promise<void>)(clave, false);

    const ruta = await (api.exportDeliver as unknown as (
      a: string,
      b: string,
      c: string,
      d: string,
      e: object,
    ) => Promise<string>)('Vídeos exportados', 'con-sonido', 'm4a', clave, {
      sampleRate: 48_000,
      channels: 2,
    });

    expect(ruta).toBe('Vídeos exportados/con-sonido.m4a');
    // Pidió primero la de siempre y fue bajando hasta la que entraba: eso es
    // la escalera. Antes se rendía en el primer «no» y el fichero salía mudo.
    expect(pedidas[0]).toBe(192_000);
    expect(pedidas).toContain(128_000);
  });

  it('pedir comprimido donde no hay codificador falla con su razón, no en silencio', async () => {
    // En Node no hay `AudioEncoder`, que es justo el caso del aparato que no
    // ofrece AAC a la página.
    const api = puente();
    const clave = (await api.exportAudioOpen()) as string;
    await (api.exportAudioAppend as unknown as (c: string, b: ArrayBuffer) => Promise<void>)(clave, new Float32Array([0, 0]).buffer);
    await (api.exportAudioClose as unknown as (c: string, d?: boolean) => Promise<void>)(clave, false);

    await expect(
      (api.exportDeliver as unknown as (a: string, b: string, c: string, d: string, e: object) => Promise<string>)(
        'Vídeos exportados',
        'solo-sonido',
        'm4a',
        clave,
        { sampleRate: 48000, channels: 2 },
      ),
    ).rejects.toThrow(/codificador|encoder/i);
  });
});
