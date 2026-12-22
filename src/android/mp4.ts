/**
 * Un empaquetador MP4 escrito aquí, para que Android pueda exportar.
 *
 * En el escritorio el pintor ya comprime con WebCodecs - el fotograma no sale
 * de la GPU, el codificador de la plataforma lo comprime, y sólo los trozos
 * comprimidos cruzan al proceso principal, donde ffmpeg **únicamente los
 * empaqueta** (ver src/renderer/engine/WebCodecsEncoder.ts). En Android no hay
 * ffmpeg, pero tampoco hace falta para comprimir: el WebView tiene el mismo
 * WebCodecs, y por debajo el mismo MediaCodec por hardware que usan KineMaster,
 * LibreCuts u OpenCut. Lo único que faltaba era quien pusiera las cajas del MP4
 * alrededor. Eso es este fichero.
 *
 * Dos decisiones que vale la pena dejar escritas:
 *
 * - El `mdat` se escribe **a un fichero del OPFS según va llegando**, no a un
 *   array en memoria. Un minuto de 1080p a 10 Mb/s son 75 MB; diez minutos son
 *   750 y un teléfono no los tiene de sobra. Se escribe la cabecera del `mdat`
 *   con el tamaño a cero, se vuelca todo, y al final se vuelve atrás y se
 *   corrige el tamaño, que es para lo que `FileSystemWritableFileStream` tiene
 *   `write({ type: 'write', position })`.
 * - Las tablas (qué muestra, dónde, cuánto dura, cuál es clave) sí van en
 *   memoria, porque son unas decenas de bytes por fotograma.
 *
 * El `moov` va al final, detrás del `mdat`. Un MP4 así es válido y se
 * reproduce; lo que no es, es progresivo - no empieza a verse hasta
 * descargarlo entero. Para un fichero que se guarda en el teléfono, eso no
 * cambia nada.
 */

/** Una muestra ya escrita: dónde quedó y qué es. */
export interface Muestra {
  offset: number;
  size: number;
  /** En la escala de tiempo de su pista. */
  duration: number;
  clave: boolean;
}

/** Lo que hace falta saber de un flujo H.264 para describirlo en el `stsd`. */
export interface ConfiguracionAvc {
  sps: Uint8Array;
  pps: Uint8Array;
}

// --- Escritura de cajas --------------------------------------------------

class Escritor {
  private trozos: Uint8Array[] = [];
  private largo = 0;

  bytes(b: Uint8Array): this {
    this.trozos.push(b);
    this.largo += b.length;
    return this;
  }

  u8(n: number): this {
    return this.bytes(new Uint8Array([n & 0xff]));
  }

  u16(n: number): this {
    return this.bytes(new Uint8Array([(n >> 8) & 0xff, n & 0xff]));
  }

  u24(n: number): this {
    return this.bytes(new Uint8Array([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]));
  }

  u32(n: number): this {
    return this.bytes(new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]));
  }

  u64(n: number): this {
    const alto = Math.floor(n / 2 ** 32);
    return this.u32(alto).u32(n >>> 0);
  }

  texto(s: string): this {
    return this.bytes(new Uint8Array([...s].map((c) => c.charCodeAt(0))));
  }

  /** Un entero 16.16 con decimales, como los quiere la norma. */
  fijo1616(n: number): this {
    return this.u32(Math.round(n * 65536));
  }

  fijo88(n: number): this {
    return this.u16(Math.round(n * 256));
  }

  reserva(n: number): this {
    return this.bytes(new Uint8Array(n));
  }

  get longitud(): number {
    return this.largo;
  }

  juntar(): Uint8Array<ArrayBuffer> {
    const salida = new Uint8Array(this.largo);
    let i = 0;
    for (const t of this.trozos) {
      salida.set(t, i);
      i += t.length;
    }
    return salida;
  }
}

/** Una caja: tamaño, nombre y contenido. */
function caja(nombre: string, ...partes: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let dentro = 0;
  for (const p of partes) dentro += p.length;
  const e = new Escritor().u32(dentro + 8).texto(nombre);
  for (const p of partes) e.bytes(p);
  return e.juntar();
}

/** Una caja con versión y banderas, que es lo que son casi todas. */
function cajaCompleta(nombre: string, version: number, banderas: number, ...partes: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const cabecera = new Escritor().u8(version).u24(banderas).juntar();
  return caja(nombre, cabecera, ...partes);
}

const MATRIZ_UNIDAD = new Escritor()
  .u32(0x00010000)
  .u32(0)
  .u32(0)
  .u32(0)
  .u32(0x00010000)
  .u32(0)
  .u32(0)
  .u32(0)
  .u32(0x40000000)
  .juntar();

/**
 * Segundos desde 1904, que es de donde cuenta el MP4.
 *
 * Se recorta a 32 bits sin signo porque las cajas de versión 0 no tienen más
 * sitio, y la fecha sólo es un dato informativo del fichero.
 */
function cuando(): number {
  return Math.floor(Date.now() / 1000) + 2082844800;
}

// --- Las tablas de muestras ----------------------------------------------

/** `stts`: cuánto dura cada muestra, agrupando las iguales. */
function stts(muestras: readonly Muestra[]): Uint8Array {
  const grupos: Array<[number, number]> = [];
  for (const m of muestras) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo[1] === m.duration) ultimo[0] += 1;
    else grupos.push([1, m.duration]);
  }
  const e = new Escritor().u32(grupos.length);
  for (const [cuantas, dura] of grupos) e.u32(cuantas).u32(dura);
  return cajaCompleta('stts', 0, 0, e.juntar());
}

/** `stss`: cuáles son clave. Se omite cuando lo son todas. */
function stss(muestras: readonly Muestra[]): Uint8Array | null {
  const claves: number[] = [];
  muestras.forEach((m, i) => {
    if (m.clave) claves.push(i + 1);
  });
  if (claves.length === muestras.length) return null;
  const e = new Escritor().u32(claves.length);
  for (const n of claves) e.u32(n);
  return cajaCompleta('stss', 0, 0, e.juntar());
}

/** `stsz`: el tamaño de cada una. */
function stsz(muestras: readonly Muestra[]): Uint8Array {
  const e = new Escritor().u32(0).u32(muestras.length);
  for (const m of muestras) e.u32(m.size);
  return cajaCompleta('stsz', 0, 0, e.juntar());
}

/** `stsc`: cada muestra es su propio trozo, que es lo más simple y es válido. */
function stsc(): Uint8Array {
  return cajaCompleta('stsc', 0, 0, new Escritor().u32(1).u32(1).u32(1).u32(1).juntar());
}

/** `stco`/`co64`: dónde empieza cada una. */
function tablaOffsets(muestras: readonly Muestra[]): Uint8Array {
  const grande = muestras.some((m) => m.offset > 0xffffffff);
  const e = new Escritor().u32(muestras.length);
  for (const m of muestras) {
    if (grande) e.u64(m.offset);
    else e.u32(m.offset);
  }
  return cajaCompleta(grande ? 'co64' : 'stco', 0, 0, e.juntar());
}

// --- Las descripciones de pista ------------------------------------------

function avcC({ sps, pps }: ConfiguracionAvc): Uint8Array {
  // Los tres bytes del perfil salen del propio SPS: byte 0 es la cabecera NAL.
  const e = new Escritor()
    .u8(1)
    .u8(sps[1] ?? 0x42)
    .u8(sps[2] ?? 0x00)
    .u8(sps[3] ?? 0x1e)
    // Seis bits a uno y «las longitudes ocupan 4 bytes».
    .u8(0xff)
    // Tres bits a uno y «un SPS».
    .u8(0xe1)
    .u16(sps.length)
    .bytes(sps)
    .u8(1)
    .u16(pps.length)
    .bytes(pps);
  return caja('avcC', e.juntar());
}

function avc1(ancho: number, alto: number, config: ConfiguracionAvc): Uint8Array {
  const e = new Escritor()
    .reserva(6)
    .u16(1) // índice de la referencia de datos
    .u16(0) // versión previa
    .u16(0)
    .reserva(12)
    .u16(ancho)
    .u16(alto)
    .u32(0x00480000) // 72 ppp
    .u32(0x00480000)
    .u32(0)
    .u16(1) // un fotograma por muestra
    .reserva(32) // el nombre del compresor, vacío
    .u16(0x0018) // profundidad de color
    .u16(0xffff);
  return caja('avc1', e.juntar(), avcC(config));
}

/**
 * `esds`: la descripción del AAC, con la configuración que da el AudioEncoder.
 *
 * Son descriptores anidados con longitudes de un byte, que es lo que son
 * mientras la configuración mida menos de 128 bytes - y mide cinco.
 */
function esds(config: Uint8Array, bitrate: number): Uint8Array {
  const dsi = new Escritor().u8(0x05).u8(config.length).bytes(config).juntar();
  const dcd = new Escritor()
    .u8(0x04)
    .u8(13 + dsi.length)
    .u8(0x40) // MPEG-4 Audio
    .u8(0x15) // flujo de audio
    .u24(0) // tamaño del búfer
    .u32(bitrate) // máximo
    .u32(bitrate) // medio
    .bytes(dsi)
    .juntar();
  const sl = new Escritor().u8(0x06).u8(1).u8(0x02).juntar();
  const es = new Escritor()
    .u8(0x03)
    .u8(3 + dcd.length + sl.length)
    .u16(1) // identificador
    .u8(0) // sin prioridad ni dependencias
    .bytes(dcd)
    .bytes(sl)
    .juntar();
  return cajaCompleta('esds', 0, 0, es);
}

function mp4a(canales: number, muestreo: number, config: Uint8Array, bitrate: number): Uint8Array {
  const e = new Escritor()
    .reserva(6)
    .u16(1)
    .u32(0)
    .u32(0)
    .u16(canales)
    .u16(16) // bits por muestra
    .u16(0)
    .u16(0)
    // El muestreo va en 16.16, y por encima de 65535 Hz no cabe; 48000 sí.
    .fijo1616(Math.min(muestreo, 65535));
  return caja('mp4a', e.juntar(), esds(config, bitrate));
}

// --- Las pistas ----------------------------------------------------------

export interface PistaVideo {
  tipo: 'video';
  ancho: number;
  alto: number;
  escala: number;
  config: ConfiguracionAvc;
  muestras: Muestra[];
}

export interface PistaAudio {
  tipo: 'audio';
  canales: number;
  muestreo: number;
  escala: number;
  config: Uint8Array;
  bitrate: number;
  muestras: Muestra[];
}

export type Pista = PistaVideo | PistaAudio;

const duracionDe = (pista: Pista): number => pista.muestras.reduce((suma, m) => suma + m.duration, 0);

function trak(pista: Pista, id: number, duracionPelicula: number): Uint8Array {
  const duracion = duracionDe(pista);
  const tkhd = cajaCompleta(
    'tkhd',
    0,
    // activada, en la película, en la vista previa
    0x000007,
    new Escritor()
      .u32(cuando())
      .u32(cuando())
      .u32(id)
      .u32(0)
      .u32(duracionPelicula)
      .reserva(8)
      .u16(0) // capa
      .u16(0) // grupo alternativo
      .u16(pista.tipo === 'audio' ? 0x0100 : 0) // volumen
      .u16(0)
      .bytes(MATRIZ_UNIDAD)
      .fijo1616(pista.tipo === 'video' ? pista.ancho : 0)
      .fijo1616(pista.tipo === 'video' ? pista.alto : 0)
      .juntar(),
  );

  const mdhd = cajaCompleta(
    'mdhd',
    0,
    0,
    new Escritor()
      .u32(cuando())
      .u32(cuando())
      .u32(pista.escala)
      .u32(duracion)
      .u16(0x55c4) // «und», sin idioma declarado
      .u16(0)
      .juntar(),
  );

  const hdlr = cajaCompleta(
    'hdlr',
    0,
    0,
    new Escritor()
      .u32(0)
      .texto(pista.tipo === 'video' ? 'vide' : 'soun')
      .reserva(12)
      .texto(pista.tipo === 'video' ? 'VideoHandler' : 'SoundHandler')
      .u8(0)
      .juntar(),
  );

  const cabeceraMedio =
    pista.tipo === 'video'
      ? cajaCompleta('vmhd', 0, 1, new Escritor().u16(0).reserva(6).juntar())
      : cajaCompleta('smhd', 0, 0, new Escritor().u16(0).u16(0).juntar());

  const dinf = caja('dinf', cajaCompleta('dref', 0, 0, new Escritor().u32(1).juntar(), cajaCompleta('url ', 0, 1)));

  const descripcion =
    pista.tipo === 'video'
      ? avc1(pista.ancho, pista.alto, pista.config)
      : mp4a(pista.canales, pista.muestreo, pista.config, pista.bitrate);

  const cajas = [
    cajaCompleta('stsd', 0, 0, new Escritor().u32(1).juntar(), descripcion),
    stts(pista.muestras),
    stsc(),
    stsz(pista.muestras),
    tablaOffsets(pista.muestras),
  ];
  const sincronia = pista.tipo === 'video' ? stss(pista.muestras) : null;
  if (sincronia) cajas.splice(2, 0, sincronia);

  return caja('trak', tkhd, caja('mdia', mdhd, hdlr, caja('minf', cabeceraMedio, dinf, caja('stbl', ...cajas))));
}

/** El `moov` entero, con las pistas que haya. */
export function moov(pistas: readonly Pista[]): Uint8Array<ArrayBuffer> {
  // En milisegundos, que es la escala de la película.
  const duracion = Math.max(0, ...pistas.map((p) => Math.round((duracionDe(p) / p.escala) * 1000)));
  const mvhd = cajaCompleta(
    'mvhd',
    0,
    0,
    new Escritor()
      .u32(cuando())
      .u32(cuando())
      .u32(1000)
      .u32(duracion)
      .fijo1616(1) // velocidad
      .fijo88(1) // volumen
      .reserva(10)
      .bytes(MATRIZ_UNIDAD)
      .reserva(24)
      .u32(pistas.length + 1)
      .juntar(),
  );
  return caja('moov', mvhd, ...pistas.map((p, i) => trak(p, i + 1, duracion)));
}

/** El `ftyp`, que dice qué clase de MP4 es esto. */
export function ftyp(): Uint8Array<ArrayBuffer> {
  return caja('ftyp', new Escritor().texto('isom').u32(0x200).texto('isom').texto('iso2').texto('avc1').texto('mp41').juntar());
}

/**
 * La cabecera del `mdat`, con el tamaño a cero para corregirlo al final.
 *
 * Se usa la forma de 64 bits siempre: un vídeo largo pasa de 4 GB, y decidirlo
 * al final querría decir mover todo lo escrito ocho bytes.
 */
export function cabeceraMdat(): Uint8Array<ArrayBuffer> {
  return new Escritor().u32(1).texto('mdat').u64(0).juntar();
}

/** Los ocho bytes del tamaño del `mdat`, ya sabido. */
export function tamanoMdat(bytes: number): Uint8Array<ArrayBuffer> {
  return new Escritor().u64(bytes).juntar();
}

/** Dónde empieza el número de 64 bits dentro de la cabecera del `mdat`. */
export const POSICION_TAMANO_MDAT = 8;

// --- Annex-B a AVCC ------------------------------------------------------

/**
 * Los NAL de un trozo en Annex-B, sin los códigos de arranque.
 *
 * WebCodecs entrega Annex-B porque es lo que ffmpeg quiere por la tubería
 * (ver encoderConfigFor). El MP4 quiere lo contrario: cada NAL precedido de su
 * longitud en cuatro bytes. Separar por 00 00 01 y volver a escribir es todo
 * lo que hay entre una cosa y la otra.
 */
export function nalesDe(datos: Uint8Array): Uint8Array[] {
  const nales: Uint8Array[] = [];
  let i = 0;
  let inicio = -1;
  while (i < datos.length - 2) {
    if (datos[i] === 0 && datos[i + 1] === 0 && (datos[i + 2] === 1 || (datos[i + 2] === 0 && datos[i + 3] === 1))) {
      const salto = datos[i + 2] === 1 ? 3 : 4;
      if (inicio >= 0) nales.push(datos.subarray(inicio, i));
      i += salto;
      inicio = i;
      continue;
    }
    i += 1;
  }
  if (inicio >= 0 && inicio < datos.length) nales.push(datos.subarray(inicio));
  return nales.filter((n) => n.length > 0);
}

/** El tipo de un NAL: 7 es SPS, 8 PPS, 5 una imagen clave. */
export const tipoNal = (nal: Uint8Array): number => nal[0] & 0x1f;

/** Los NAL dados, cada uno precedido de su longitud. */
export function aAvcc(nales: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const n of nales) total += n.length + 4;
  const salida = new Uint8Array(total);
  const vista = new DataView(salida.buffer);
  let i = 0;
  for (const n of nales) {
    vista.setUint32(i, n.length);
    salida.set(n, i + 4);
    i += n.length + 4;
  }
  return salida;
}
