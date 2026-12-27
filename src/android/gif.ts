/**
 * Un GIF escrito a mano, como el MP4 de al lado.
 *
 * En el escritorio el GIF lo hace ffmpeg en dos pasadas: `palettegen` mira el
 * vídeo entero y saca 256 colores, y `paletteuse` lo vuelve a recorrer
 * aplicándolos con difuminado. Aquí no hay ffmpeg, y el camino que parecía
 * obvio -exportar un MP4 y convertirlo- pide un demuxer y un decodificador
 * enteros para deshacer lo que se acaba de hacer.
 *
 * Lo que hay debajo es más corto: el pintor ya sabe entregar los fotogramas
 * **sin comprimir** -es el modo `rawvideo`, con el que alimenta a ffmpeg en el
 * escritorio-, así que el GIF se escribe según salen. Sin codificador de vídeo
 * por medio, sin pérdida doble y sin fichero intermedio.
 *
 * Tres piezas, y las tres se pueden probar sueltas:
 *
 * - `escalar`, que baja el cuadro a la caja del GIF promediando - el diálogo
 *   pinta al doble de ancho a propósito, y promediar cuatro píxeles en uno es
 *   medio difuminado gratis;
 * - `paleta` e `indexar`, que eligen 256 colores por cuadro y mandan cada
 *   píxel a uno. Paleta por cuadro, no una global: no hace falta guardar la
 *   película entera en memoria para mirarla antes, y en un teléfono eso son
 *   decenas de megas. De paso sale mejor, porque una escena oscura no comparte
 *   colores con la siguiente;
 * - `lzw`, la compresión que el formato lleva desde 1989.
 */

/** Hasta dónde se simplifica un color para buscarlo: 5 bits por canal. */
const CUBOS = 1 << 15;

const cubo = (r: number, g: number, b: number): number =>
  ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

/**
 * El cuadro, en la caja del GIF, promediando lo que cae en cada píxel.
 *
 * Un muestreo al vuelo -coger el píxel más cercano- deja los bordes dentados y
 * hace parpadear las líneas finas de un cuadro al siguiente, que en un GIF se
 * ve muchísimo. Promediar la caja entera cuesta lo mismo y no parpadea.
 */
export function escalar(
  rgba: Uint8Array,
  anchoO: number,
  altoO: number,
  anchoD: number,
  altoD: number,
): Uint8Array {
  if (anchoO === anchoD && altoO === altoD) return rgba;
  const salida = new Uint8Array(anchoD * altoD * 4);
  for (let y = 0; y < altoD; y += 1) {
    const y0 = Math.floor((y * altoO) / altoD);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * altoO) / altoD));
    for (let x = 0; x < anchoD; x += 1) {
      const x0 = Math.floor((x * anchoO) / anchoD);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * anchoO) / anchoD));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        let i = (sy * anchoO + x0) * 4;
        for (let sx = x0; sx < x1; sx += 1, i += 4) {
          r += rgba[i];
          g += rgba[i + 1];
          b += rgba[i + 2];
          n += 1;
        }
      }
      const d = (y * anchoD + x) * 4;
      salida[d] = r / n;
      salida[d + 1] = g / n;
      salida[d + 2] = b / n;
      salida[d + 3] = 255;
    }
  }
  return salida;
}

interface Caja {
  /** Los cubos de color que caen dentro, por índice. */
  ids: Int32Array;
  cuenta: number;
}

/**
 * Los colores del cuadro, hasta `max`, por corte mediano.
 *
 * Se empieza con una caja que contiene todos los colores que aparecen y se va
 * partiendo la más poblada por su lado más largo, por la mitad de **píxeles**
 * -no de volumen-, hasta tener las que se piden. Es lo que hace que un cielo
 * liso no se lleve media paleta y una cara se quede con cuatro tonos.
 */
export function paleta(
  rgba: Uint8Array,
  max: number,
): { colores: Uint8Array; n: number } {
  const cuentas = new Uint32Array(CUBOS);
  const sumaR = new Float64Array(CUBOS);
  const sumaG = new Float64Array(CUBOS);
  const sumaB = new Float64Array(CUBOS);
  for (let i = 0; i < rgba.length; i += 4) {
    const c = cubo(rgba[i], rgba[i + 1], rgba[i + 2]);
    cuentas[c] += 1;
    sumaR[c] += rgba[i];
    sumaG[c] += rgba[i + 1];
    sumaB[c] += rgba[i + 2];
  }

  const presentes: number[] = [];
  let total = 0;
  for (let c = 0; c < CUBOS; c += 1) {
    if (cuentas[c] > 0) {
      presentes.push(c);
      total += cuentas[c];
    }
  }
  if (presentes.length === 0) return { colores: new Uint8Array([0, 0, 0]), n: 1 };

  let cajas: Caja[] = [{ ids: Int32Array.from(presentes), cuenta: total }];
  while (cajas.length < max) {
    // La más poblada que todavía se pueda partir.
    let mejor = -1;
    for (let i = 0; i < cajas.length; i += 1) {
      if (cajas[i].ids.length < 2) continue;
      if (mejor < 0 || cajas[i].cuenta > cajas[mejor].cuenta) mejor = i;
    }
    if (mejor < 0) break;

    const caja = cajas[mejor];
    let minR = 255;
    let maxR = 0;
    let minG = 255;
    let maxG = 0;
    let minB = 255;
    let maxB = 0;
    for (const c of caja.ids) {
      const r = (c >> 10) & 31;
      const g = (c >> 5) & 31;
      const b = c & 31;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (g < minG) minG = g;
      if (g > maxG) maxG = g;
      if (b < minB) minB = b;
      if (b > maxB) maxB = b;
    }
    // El ojo no pesa igual los tres canales, y la paleta se nota: partir por
    // donde más se ve es lo que hace cualquier cuantizador decente.
    const anchoR = (maxR - minR) * 299;
    const anchoG = (maxG - minG) * 587;
    const anchoB = (maxB - minB) * 114;
    const eje = anchoG >= anchoR && anchoG >= anchoB ? 5 : anchoR >= anchoB ? 10 : 0;
    const orden = Array.from(caja.ids).sort((a, b) => ((a >> eje) & 31) - ((b >> eje) & 31));

    let acumulado = 0;
    let corte = 0;
    for (; corte < orden.length - 1; corte += 1) {
      acumulado += cuentas[orden[corte]];
      if (acumulado * 2 >= caja.cuenta) break;
    }
    const izquierda = orden.slice(0, corte + 1);
    const derecha = orden.slice(corte + 1);
    if (derecha.length === 0) {
      // No se pudo partir de verdad: se deja como está y se busca otra.
      cajas[mejor] = { ids: Int32Array.from(izquierda), cuenta: caja.cuenta };
      break;
    }
    const pesar = (ids: number[]): number => {
      let suma = 0;
      for (const c of ids) suma += cuentas[c];
      return suma;
    };
    cajas[mejor] = { ids: Int32Array.from(izquierda), cuenta: pesar(izquierda) };
    cajas.push({ ids: Int32Array.from(derecha), cuenta: pesar(derecha) });
  }

  cajas = cajas.filter((c) => c.ids.length > 0);
  const colores = new Uint8Array(cajas.length * 3);
  for (let i = 0; i < cajas.length; i += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (const c of cajas[i].ids) {
      r += sumaR[c];
      g += sumaG[c];
      b += sumaB[c];
      n += cuentas[c];
    }
    colores[i * 3] = Math.round(r / n);
    colores[i * 3 + 1] = Math.round(g / n);
    colores[i * 3 + 2] = Math.round(b / n);
  }
  return { colores, n: cajas.length };
}

/**
 * Cada píxel al color de la paleta que más se le parezca.
 *
 * Con difuminado de Floyd-Steinberg: lo que se pierde al redondear un píxel se
 * reparte entre los que todavía no se han mirado, y así un degradado de cielo
 * no sale a franjas. Es la diferencia visible entre esto y un GIF de 1995.
 *
 * La búsqueda del color más parecido se recuerda por cubo de 15 bits. Sin esa
 * caché serían 256 restas por píxel; con ella, una por cubo distinto que
 * aparezca, que en un cuadro real son unos pocos miles.
 */
export function indexar(
  rgba: Uint8Array,
  ancho: number,
  alto: number,
  colores: Uint8Array,
  n: number,
  difuminar = true,
): Uint8Array {
  const indices = new Uint8Array(ancho * alto);
  const cache = new Int16Array(CUBOS).fill(-1);
  const cercano = (r: number, g: number, b: number): number => {
    const c = cubo(r, g, b);
    const visto = cache[c];
    if (visto >= 0) return visto;
    let mejor = 0;
    let mejorD = Infinity;
    for (let i = 0; i < n; i += 1) {
      const dr = r - colores[i * 3];
      const dg = g - colores[i * 3 + 1];
      const db = b - colores[i * 3 + 2];
      const d = dr * dr * 299 + dg * dg * 587 + db * db * 114;
      if (d < mejorD) {
        mejorD = d;
        mejor = i;
      }
    }
    cache[c] = mejor;
    return mejor;
  };

  if (!difuminar) {
    for (let p = 0, i = 0; p < indices.length; p += 1, i += 4) {
      indices[p] = cercano(rgba[i], rgba[i + 1], rgba[i + 2]);
    }
    return indices;
  }

  // El error se lleva en coma flotante y sólo de dos filas: la que se está
  // mirando y la de debajo. Copiar el cuadro entero a float serían cuatro
  // veces su tamaño en memoria por nada.
  const anchoE = ancho + 2;
  let fila = new Float32Array(anchoE * 3);
  let siguiente = new Float32Array(anchoE * 3);
  for (let y = 0; y < alto; y += 1) {
    siguiente.fill(0);
    for (let x = 0; x < ancho; x += 1) {
      const i = (y * ancho + x) * 4;
      const e = (x + 1) * 3;
      const r = Math.min(255, Math.max(0, rgba[i] + fila[e]));
      const g = Math.min(255, Math.max(0, rgba[i + 1] + fila[e + 1]));
      const b = Math.min(255, Math.max(0, rgba[i + 2] + fila[e + 2]));
      const idx = cercano(r, g, b);
      indices[y * ancho + x] = idx;
      const er = r - colores[idx * 3];
      const eg = g - colores[idx * 3 + 1];
      const eb = b - colores[idx * 3 + 2];
      const derecha = e + 3;
      fila[derecha] += (er * 7) / 16;
      fila[derecha + 1] += (eg * 7) / 16;
      fila[derecha + 2] += (eb * 7) / 16;
      const abajoIzq = e - 3;
      siguiente[abajoIzq] += (er * 3) / 16;
      siguiente[abajoIzq + 1] += (eg * 3) / 16;
      siguiente[abajoIzq + 2] += (eb * 3) / 16;
      siguiente[e] += (er * 5) / 16;
      siguiente[e + 1] += (eg * 5) / 16;
      siguiente[e + 2] += (eb * 5) / 16;
      siguiente[derecha] += er / 16;
      siguiente[derecha + 1] += eg / 16;
      siguiente[derecha + 2] += eb / 16;
    }
    const cambio = fila;
    fila = siguiente;
    siguiente = cambio;
  }
  return indices;
}

/** Cuántos bits hacen falta para `n` colores, con el mínimo que pide el formato. */
export function bitsDe(n: number): number {
  let bits = 2;
  while (1 << bits < n) bits += 1;
  return Math.min(8, bits);
}

/**
 * La compresión del GIF: LZW de ancho variable, con los bits al revés.
 *
 * Los códigos se empaquetan del bit menos significativo hacia arriba, y el
 * ancho crece de uno en uno según se llena el diccionario. Encoder y decoder
 * tienen que crecer en el mismo código exacto o el resto del fichero es ruido,
 * así que el momento de crecer -antes de dar de alta el código, no después- es
 * el único detalle delicado de todo esto.
 */
let tablaLzw: Int32Array | null = null;
const diccionario = (): Int32Array => (tablaLzw ??= new Int32Array(4096 * 256));

export function lzw(indices: Uint8Array, minimo: number): Uint8Array {
  const limpiar = 1 << minimo;
  const fin = limpiar + 1;
  let ancho = minimo + 1;
  let siguiente = fin + 1;

  const salida: number[] = [];
  let acumulado = 0;
  let bits = 0;
  const soltar = (codigo: number): void => {
    acumulado |= codigo << bits;
    bits += ancho;
    while (bits >= 8) {
      salida.push(acumulado & 255);
      acumulado >>= 8;
      bits -= 8;
    }
  };

  // Un código nunca es 0 aquí -los que se dan de alta empiezan en `fin + 1`-,
  // así que el cero sirve de «esta pareja no está». La tabla se reaprovecha
  // entre cuadros: son cuatro megas, y pedirlos y soltarlos trescientas veces
  // seguidas le da trabajo al recolector en mitad de la exportación.
  const tabla = diccionario();
  tabla.fill(0);
  soltar(limpiar);
  if (indices.length > 0) {
    let previo = indices[0];
    for (let i = 1; i < indices.length; i += 1) {
      const k = indices[i];
      const llave = previo * 256 + k;
      const esta = tabla[llave];
      if (esta !== 0) {
        previo = esta;
        continue;
      }
      soltar(previo);
      if (siguiente === 4096) {
        soltar(limpiar);
        tabla.fill(0);
        siguiente = fin + 1;
        ancho = minimo + 1;
      } else {
        if (siguiente >= 1 << ancho) ancho += 1;
        tabla[llave] = siguiente;
        siguiente += 1;
      }
      previo = k;
    }
    soltar(previo);
  }
  soltar(fin);
  if (bits > 0) salida.push(acumulado & 255);

  // En bloques de 255 como máximo, cada uno con su cuenta delante, y un cero
  // al final para decir que no hay más.
  const bloques: number[] = [];
  for (let i = 0; i < salida.length; i += 255) {
    const trozo = salida.slice(i, i + 255);
    bloques.push(trozo.length, ...trozo);
  }
  bloques.push(0);
  return Uint8Array.from(bloques);
}

const texto = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const u16 = (n: number): number[] => [n & 255, (n >> 8) & 255];

/**
 * Un GIF animado que se va escribiendo cuadro a cuadro.
 *
 * No guarda los cuadros: cada uno se cuantiza y se comprime en cuanto llega, y
 * lo que queda en memoria son sus bytes finales. Un GIF de diez segundos ocupa
 * un par de megas; los mismos cuadros en crudo, trescientos.
 */
export class Gif {
  private readonly partes: Uint8Array[] = [];
  private cuadros = 0;
  /** Centisegundos ya repartidos, para que la duración no se vaya con el redondeo. */
  private reloj = 0;
  private escritos = 0;

  constructor(
    private readonly ancho: number,
    private readonly alto: number,
  ) {
    this.partes.push(
      Uint8Array.from([
        ...texto('GIF89a'),
        ...u16(ancho),
        ...u16(alto),
        // Sin paleta global: cada cuadro lleva la suya.
        0x00,
        0x00,
        0x00,
        // Que dé vueltas para siempre, que es lo que se espera de un GIF.
        0x21,
        0xff,
        0x0b,
        ...texto('NETSCAPE2.0'),
        0x03,
        0x01,
        0x00,
        0x00,
        0x00,
      ]),
    );
  }

  /**
   * Un cuadro RGBA, del tamaño que venga, con su duración en milésimas.
   *
   * La duración se lleva acumulada porque el GIF sólo sabe de centésimas: a 15
   * por segundo tocan 6,67 centésimas, y redondear cada una a 7 alargaría un
   * clip de diez segundos casi medio. Repartiendo el resto, la cuenta cuadra.
   */
  cuadro(rgba: Uint8Array, ancho: number, alto: number, milisegundos: number): void {
    const bajado = escalar(rgba, ancho, alto, this.ancho, this.alto);
    const { colores, n } = paleta(bajado, 256);
    const indices = indexar(bajado, this.ancho, this.alto, colores, n);
    const bits = bitsDe(n);
    const entradas = 1 << bits;

    this.reloj += milisegundos;
    const hasta = Math.round(this.reloj / 10);
    const centesimas = Math.max(1, hasta - this.escritos);
    this.escritos += centesimas;

    const tabla = new Uint8Array(entradas * 3);
    tabla.set(colores.subarray(0, Math.min(colores.length, tabla.length)));

    this.partes.push(
      Uint8Array.from([
        // Control: sin transparencia, y sin borrar lo anterior - cada cuadro
        // tapa el anterior entero.
        0x21,
        0xf9,
        0x04,
        0x04,
        ...u16(centesimas),
        0x00,
        0x00,
        // El cuadro: en 0,0 y del tamaño del lienzo, con paleta propia.
        0x2c,
        ...u16(0),
        ...u16(0),
        ...u16(this.ancho),
        ...u16(this.alto),
        0x80 | (bits - 1),
      ]),
      tabla,
      Uint8Array.from([Math.max(2, bits)]),
      lzw(indices, Math.max(2, bits)),
    );
    this.cuadros += 1;
  }

  get cuenta(): number {
    return this.cuadros;
  }

  terminar(): Blob {
    return new Blob([...this.partes, Uint8Array.from([0x3b])] as BlobPart[], { type: 'image/gif' });
  }
}
