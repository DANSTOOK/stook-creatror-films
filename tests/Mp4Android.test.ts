import { describe, expect, it } from 'vitest';
import {
  aAvcc,
  cabeceraMdat,
  ftyp,
  moov,
  nalesDe,
  POSICION_TAMANO_MDAT,
  tamanoMdat,
  tipoNal,
  type Pista,
} from '../src/android/mp4';

/**
 * El empaquetador MP4 del puerto a Android.
 *
 * Lo que de verdad prueba que funciona es un fichero que se reproduce, y eso
 * se midió en el navegador: 60 fotogramas codificados con WebCodecs salieron
 * como un MP4 de 2,000 s exactos a 640x360 que decodifica, y con una pista de
 * sonido que AudioContext lee a 48 kHz y dos canales. Lo de aquí es lo que esa
 * prueba no puede vigilar en cada cambio: que las cajas midan lo que dicen
 * medir y que el Annex-B se parta por donde toca.
 */

const texto = (b: Uint8Array, i: number): string => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
const u32 = (b: Uint8Array, i: number): number => new DataView(b.buffer, b.byteOffset).getUint32(i);

/** Recorre las cajas de un nivel y devuelve sus nombres, comprobando tamaños. */
function cajas(b: Uint8Array): string[] {
  const nombres: string[] = [];
  let i = 0;
  while (i + 8 <= b.length) {
    const tamano = u32(b, i);
    expect(tamano).toBeGreaterThanOrEqual(8);
    expect(i + tamano).toBeLessThanOrEqual(b.length);
    nombres.push(texto(b, i + 4));
    i += tamano;
  }
  expect(i).toBe(b.length);
  return nombres;
}

const unaPista = (muestras: number): Pista => ({
  tipo: 'video',
  ancho: 1920,
  alto: 1080,
  escala: 30000,
  config: { sps: new Uint8Array([0x67, 0x42, 0xc0, 0x1e, 0x11]), pps: new Uint8Array([0x68, 0xce, 0x3c, 0x80]) },
  muestras: Array.from({ length: muestras }, (_, i) => ({ offset: 100 + i * 10, size: 10, duration: 1000, clave: i % 30 === 0 })),
});

describe('las cabeceras del fichero', () => {
  it('el ftyp se declara como un MP4 con H.264', () => {
    const b = ftyp();
    expect(texto(b, 4)).toBe('ftyp');
    expect(u32(b, 0)).toBe(b.length);
    expect(texto(b, 8)).toBe('isom');
    // Las marcas compatibles incluyen avc1, que es lo que lleva dentro.
    expect([texto(b, 16), texto(b, 20), texto(b, 24), texto(b, 28)]).toContain('avc1');
  });

  it('el mdat deja hueco de 64 bits para un tamaño que aún no se sabe', () => {
    const b = cabeceraMdat();
    expect(b.length).toBe(16);
    // Un 1 en el tamaño de 32 bits significa "mira el de 64".
    expect(u32(b, 0)).toBe(1);
    expect(texto(b, 4)).toBe('mdat');
    expect(POSICION_TAMANO_MDAT).toBe(8);
    expect(b.slice(8)).toEqual(new Uint8Array(8));
  });

  it('y el tamaño se escribe luego en esos ocho bytes', () => {
    const b = tamanoMdat(0x1_0000_0003);
    expect(b.length).toBe(8);
    expect(u32(b, 0)).toBe(1);
    expect(u32(b, 4)).toBe(3);
  });
});

describe('el moov', () => {
  it('lleva una cabecera de película y una pista por cada una', () => {
    const b = moov([unaPista(60)]);
    expect(texto(b, 4)).toBe('moov');
    expect(u32(b, 0)).toBe(b.length);
    expect(cajas(b.subarray(8))).toEqual(['mvhd', 'trak']);
  });

  it('la pista de vídeo trae sus cinco tablas y la lista de claves', () => {
    const b = moov([unaPista(60)]);
    // trak > mdia > minf > stbl, bajando por los nombres.
    const dentro = (padre: Uint8Array, nombre: string): Uint8Array => {
      let i = 0;
      while (i + 8 <= padre.length) {
        const tamano = u32(padre, i);
        if (texto(padre, i + 4) === nombre) return padre.subarray(i + 8, i + tamano);
        i += tamano;
      }
      throw new Error(`no hay ${nombre}`);
    };
    const stbl = dentro(dentro(dentro(dentro(b.subarray(8), 'trak'), 'mdia'), 'minf'), 'stbl');
    expect(cajas(stbl)).toEqual(['stsd', 'stts', 'stss', 'stsc', 'stsz', 'stco']);
  });

  it('sin fotogramas intermedios no hace falta decir cuáles son clave', () => {
    const pista = unaPista(4);
    for (const m of pista.muestras) m.clave = true;
    const b = moov([pista]);
    expect(b.length).toBeGreaterThan(0);
    // El stss se omite: todas lo son, y la norma dice que entonces sobra.
    const comoTexto = [...b].map((n) => String.fromCharCode(n)).join('');
    expect(comoTexto).not.toContain('stss');
  });

  it('una pista de sonido se describe como mp4a', () => {
    const sonido: Pista = {
      tipo: 'audio',
      canales: 2,
      muestreo: 48000,
      escala: 48000,
      config: new Uint8Array([0x11, 0x90]),
      bitrate: 128000,
      muestras: [{ offset: 0, size: 400, duration: 1024, clave: true }],
    };
    const b = moov([unaPista(30), sonido]);
    expect(cajas(b.subarray(8))).toEqual(['mvhd', 'trak', 'trak']);
    const comoTexto = [...b].map((n) => String.fromCharCode(n)).join('');
    expect(comoTexto).toContain('mp4a');
    expect(comoTexto).toContain('esds');
    expect(comoTexto).toContain('soun');
  });
});

describe('Annex-B', () => {
  it('se parte por los códigos de arranque, de tres y de cuatro bytes', () => {
    const datos = new Uint8Array([0, 0, 0, 1, 0x67, 0xaa, 0, 0, 1, 0x68, 0xbb, 0, 0, 0, 1, 0x65, 0xcc, 0xdd]);
    const nales = nalesDe(datos);
    expect(nales.map((n) => [...n])).toEqual([
      [0x67, 0xaa],
      [0x68, 0xbb],
      [0x65, 0xcc, 0xdd],
    ]);
  });

  it('y cada NAL dice de qué tipo es', () => {
    expect(tipoNal(new Uint8Array([0x67]))).toBe(7); // SPS
    expect(tipoNal(new Uint8Array([0x68]))).toBe(8); // PPS
    expect(tipoNal(new Uint8Array([0x65]))).toBe(5); // imagen clave
    expect(tipoNal(new Uint8Array([0x41]))).toBe(1); // imagen normal
  });

  it('pasar a AVCC cambia el arranque por la longitud, sin tocar los bytes', () => {
    const uno = new Uint8Array([0x65, 1, 2, 3]);
    const dos = new Uint8Array([0x41, 9]);
    const salida = aAvcc([uno, dos]);
    expect(salida.length).toBe(4 + 4 + 4 + 2);
    expect(u32(salida, 0)).toBe(4);
    expect([...salida.subarray(4, 8)]).toEqual([0x65, 1, 2, 3]);
    expect(u32(salida, 8)).toBe(2);
    expect([...salida.subarray(12)]).toEqual([0x41, 9]);
  });

  it('un trozo sin ningún código de arranque no inventa muestras', () => {
    expect(nalesDe(new Uint8Array([1, 2, 3, 4]))).toEqual([]);
  });
});
