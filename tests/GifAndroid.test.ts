import { describe, expect, it } from 'vitest';
import { bitsDe, escalar, Gif, indexar, lzw, paleta } from '../src/android/gif';

/**
 * El GIF del puerto a Android.
 *
 * Que un GIF «se escribe» no lo prueba nadie mirando los bytes: lo prueba
 * volver a leerlos. Así que aquí hay un decodificador de LZW y de la estructura
 * del fichero, cortito, y lo que se comprueba es que lo que entra sale -los
 * mismos píxeles, los mismos colores, la misma duración-. Un fallo de un bit en
 * el ancho de los códigos convierte el resto del fichero en ruido, y eso se ve
 * aquí en el acto.
 */

/** LZW de GIF, al revés. */
function deslzw(datos: Uint8Array, minimo: number, cuantos: number): number[] {
  const limpiar = 1 << minimo;
  const fin = limpiar + 1;
  let ancho = minimo + 1;
  let diccionario: number[][] = [];
  const reiniciar = (): void => {
    diccionario = [];
    for (let i = 0; i < limpiar; i += 1) diccionario.push([i]);
    diccionario.push([], []);
    ancho = minimo + 1;
  };
  reiniciar();

  let acumulado = 0;
  let bits = 0;
  let i = 0;
  const salida: number[] = [];
  let previo: number[] | null = null;
  for (;;) {
    while (bits < ancho) {
      if (i >= datos.length) return salida;
      acumulado |= datos[i] << bits;
      i += 1;
      bits += 8;
    }
    const codigo = acumulado & ((1 << ancho) - 1);
    acumulado >>= ancho;
    bits -= ancho;

    if (codigo === fin) return salida;
    if (codigo === limpiar) {
      reiniciar();
      previo = null;
      continue;
    }
    let entrada: number[];
    if (codigo < diccionario.length && diccionario[codigo].length > 0) entrada = diccionario[codigo];
    else if (previo) entrada = [...previo, previo[0]];
    else throw new Error(`código ${codigo} sin diccionario`);
    salida.push(...entrada);
    if (previo) {
      diccionario.push([...previo, entrada[0]]);
      if (diccionario.length >= 1 << ancho && ancho < 12) ancho += 1;
    }
    previo = entrada;
    if (salida.length > cuantos * 2) throw new Error('se desbocó');
  }
}

/** Quita las cuentas de los sub-bloques. */
function sinBloques(bytes: Uint8Array, desde: number): { datos: Uint8Array; fin: number } {
  const trozos: number[] = [];
  let i = desde;
  for (;;) {
    if (i >= bytes.length) throw new Error(`sub-bloques fuera del fichero, en ${i} de ${bytes.length}`);
    const n = bytes[i];
    i += 1;
    if (n === 0) break;
    for (let k = 0; k < n; k += 1) trozos.push(bytes[i + k]);
    i += n;
  }
  return { datos: Uint8Array.from(trozos), fin: i };
}

interface CuadroLeido {
  centesimas: number;
  ancho: number;
  alto: number;
  colores: Uint8Array;
  indices: number[];
}

/** El GIF entero, leído: cabecera, bucle y cada cuadro con su paleta. */
function leer(bytes: Uint8Array): { ancho: number; alto: number; bucle: boolean; cuadros: CuadroLeido[] } {
  expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe('GIF89a');
  const u16 = (i: number): number => bytes[i] | (bytes[i + 1] << 8);
  const ancho = u16(6);
  const alto = u16(8);
  expect(bytes[10] & 0x80).toBe(0); // sin paleta global
  let i = 13;
  let bucle = false;
  const cuadros: CuadroLeido[] = [];
  let centesimas = 0;
  for (;;) {
    if (i >= bytes.length) throw new Error(`se acabó el fichero sin su marca de fin, en ${i}`);
    const marca = bytes[i];
    if (marca === 0x3b) break;
    if (marca === 0x21) {
      const etiqueta = bytes[i + 1];
      if (etiqueta === 0xff) {
        expect(String.fromCharCode(...bytes.subarray(i + 3, i + 14))).toBe('NETSCAPE2.0');
        bucle = true;
        i = sinBloques(bytes, i + 14).fin;
        continue;
      }
      if (etiqueta === 0xf9) {
        centesimas = u16(i + 4);
        i = sinBloques(bytes, i + 2).fin;
        continue;
      }
      i = sinBloques(bytes, i + 2).fin;
      continue;
    }
    expect(marca).toBe(0x2c);
    const anchoC = u16(i + 5);
    const altoC = u16(i + 7);
    const empaquetado = bytes[i + 9];
    expect(empaquetado & 0x80).toBe(0x80); // paleta propia
    const entradas = 1 << ((empaquetado & 7) + 1);
    const colores = bytes.slice(i + 10, i + 10 + entradas * 3);
    const minimo = bytes[i + 10 + entradas * 3];
    const { datos, fin } = sinBloques(bytes, i + 11 + entradas * 3);
    cuadros.push({ centesimas, ancho: anchoC, alto: altoC, colores, indices: deslzw(datos, minimo, anchoC * altoC) });
    i = fin;
  }
  return { ancho, alto, bucle, cuadros };
}

const bytesDe = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());

/** Un cuadro de prueba: franjas verticales de colores, con un degradado. */
function pintar(ancho: number, alto: number, giro: number): Uint8Array {
  const rgba = new Uint8Array(ancho * alto * 4);
  for (let y = 0; y < alto; y += 1) {
    for (let x = 0; x < ancho; x += 1) {
      const i = (y * ancho + x) * 4;
      rgba[i] = (x * 255) / ancho;
      rgba[i + 1] = (y * 255) / alto;
      rgba[i + 2] = giro;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

describe('el GIF de Android', () => {
  it('el LZW vuelve a salir igual que entró', () => {
    const indices = new Uint8Array(5000);
    for (let i = 0; i < indices.length; i += 1) indices[i] = (i * 7 + Math.floor(i / 97)) & 255;
    const comprimido = lzw(indices, 8);
    const { datos } = sinBloques(comprimido, 0);
    expect(deslzw(datos, 8, indices.length)).toEqual([...indices]);
  });

  it('el LZW aguanta un diccionario lleno, que es cuando se reinicia', () => {
    // Ruido: ninguna pareja se repite, así que el diccionario llega a 4096 y
    // hay que mandar un código de limpieza en mitad del cuadro.
    let semilla = 12345;
    const indices = new Uint8Array(60000);
    for (let i = 0; i < indices.length; i += 1) {
      semilla = (semilla * 1103515245 + 12345) & 0x7fffffff;
      indices[i] = (semilla >> 16) & 255;
    }
    const { datos } = sinBloques(lzw(indices, 8), 0);
    expect(deslzw(datos, 8, indices.length)).toEqual([...indices]);
  });

  it('con pocos colores gasta menos bits', () => {
    expect(bitsDe(2)).toBe(2);
    expect(bitsDe(5)).toBe(3);
    expect(bitsDe(256)).toBe(8);
    const indices = new Uint8Array(1000).fill(1);
    const { datos } = sinBloques(lzw(indices, 2), 0);
    expect(deslzw(datos, 2, 1000)).toEqual([...indices]);
  });

  it('escalar promedia, no coge el más cercano', () => {
    // Dos por dos, blanco y negro en damero: la mitad exacta es gris medio.
    const rgba = new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    const bajado = escalar(rgba, 2, 2, 1, 1);
    expect([...bajado.subarray(0, 3)]).toEqual([127, 127, 127]);
  });

  it('la paleta no se come un color raro aunque sea poca cosa', () => {
    const ancho = 64;
    const alto = 64;
    const rgba = new Uint8Array(ancho * alto * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 10;
      rgba[i + 1] = 10;
      rgba[i + 2] = 10;
      rgba[i + 3] = 255;
    }
    // Un solo píxel rojo entre 4.095 casi negros.
    rgba[0] = 250;
    rgba[1] = 20;
    rgba[2] = 20;
    const { colores, n } = paleta(rgba, 256);
    expect(n).toBe(2);
    const rojo = [];
    for (let i = 0; i < n; i += 1) rojo.push([...colores.subarray(i * 3, i * 3 + 3)]);
    expect(rojo).toContainEqual([250, 20, 20]);
  });

  it('indexar deja cada píxel en su color cuando la paleta le llega', () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
    const { colores, n } = paleta(rgba, 256);
    expect(n).toBe(4);
    const indices = indexar(rgba, 4, 1, colores, n, false);
    for (let p = 0; p < 4; p += 1) {
      const c = indices[p];
      expect([...colores.subarray(c * 3, c * 3 + 3)]).toEqual([rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]]);
    }
  });

  it('un GIF de tres cuadros se vuelve a leer entero', async () => {
    const gif = new Gif(32, 18);
    gif.cuadro(pintar(64, 36, 0), 64, 36, 1000 / 15);
    gif.cuadro(pintar(64, 36, 128), 64, 36, 1000 / 15);
    gif.cuadro(pintar(64, 36, 255), 64, 36, 1000 / 15);
    expect(gif.cuenta).toBe(3);

    const leido = leer(await bytesDe(gif.terminar()));
    expect(leido.ancho).toBe(32);
    expect(leido.alto).toBe(18);
    expect(leido.bucle).toBe(true);
    expect(leido.cuadros).toHaveLength(3);
    for (const cuadro of leido.cuadros) {
      expect(cuadro.ancho).toBe(32);
      expect(cuadro.alto).toBe(18);
      expect(cuadro.indices).toHaveLength(32 * 18);
    }

    // El tercero es azul del todo donde el primero no lo es: los cuadros no se
    // repiten ni se mezclan.
    const azulDe = (c: CuadroLeido): number => c.colores[c.indices[0] * 3 + 2];
    expect(azulDe(leido.cuadros[0])).toBeLessThan(60);
    expect(azulDe(leido.cuadros[2])).toBeGreaterThan(200);
  });

  it('los píxeles salen parecidos a los que entraron', async () => {
    const ancho = 48;
    const alto = 32;
    const fuente = pintar(ancho, alto, 90);
    const gif = new Gif(ancho, alto);
    gif.cuadro(fuente, ancho, alto, 100);
    const [cuadro] = leer(await bytesDe(gif.terminar())).cuadros;

    let suma = 0;
    let peor = 0;
    for (let p = 0; p < ancho * alto; p += 1) {
      const c = cuadro.indices[p];
      for (let canal = 0; canal < 3; canal += 1) {
        const error = Math.abs(cuadro.colores[c * 3 + canal] - fuente[p * 4 + canal]);
        suma += error;
        peor = Math.max(peor, error);
      }
    }
    /*
      Lo que se mide es el error **medio**, no el del peor píxel.

      Con difuminado el peor píxel no dice nada: Floyd-Steinberg empuja a
      propósito lo que sobra de un píxel a los de al lado, así que uno suelto
      puede acabar lejos de su color de origen -y es justo eso lo que hace que
      el conjunto se vea bien-. Medir el peor es medir el difuminado y llamarlo
      fallo. Aquí: 256 colores para un degradado de dos ejes, menos de dos
      de cinco niveles de error de media sobre 255, medido 3,0.

      Y ese 3,0 es el que sale de la cuenta: 48x32 son 1.536 colores distintos
      para 256 sitios, o sea unos 2,4 pasos de paleta por eje, y el degradado
      sube de 5,3 en 5,3. Si esto se disparara, el cuantizador estaría
      repartiendo mal las cajas, no difuminando de más.
    */
    expect(suma / (ancho * alto * 3)).toBeLessThan(5);
    expect(peor).toBeLessThan(64);
  });

  it('la duración no se pierde en el redondeo a centésimas', async () => {
    const gif = new Gif(8, 8);
    const cuadros = 150; // diez segundos a quince por segundo
    for (let i = 0; i < cuadros; i += 1) gif.cuadro(pintar(8, 8, i), 8, 8, 1000 / 15);
    const leido = leer(await bytesDe(gif.terminar()));
    const total = leido.cuadros.reduce((suma, c) => suma + c.centesimas, 0);
    // Redondeando cada cuadro por su cuenta saldrían 1.050 (10,5 s).
    expect(total).toBe(1000);
    expect(new Set(leido.cuadros.map((c) => c.centesimas))).toEqual(new Set([6, 7]));
  });
});
