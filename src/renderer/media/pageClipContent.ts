import type { FilmstripIndex } from './clipContent';

/**
 * Las tiras de fotogramas de la línea de tiempo, hechas DENTRO de la página.
 *
 * En el escritorio las hace ffmpeg en el proceso principal y quedan en disco
 * (main/media/clipContent.ts). En el teléfono no hay proceso principal: la
 * sonda del recorrido enseñó `contentThumbs` y `contentPeaks` rechazadas, y lo
 * que se ve de eso es una línea de tiempo de cortes de color liso - ni una
 * imagen de lo que hay dentro, ni una onda que enseñe dónde habla alguien.
 *
 * Los dos canales están clasificados como *núcleo*: se contestan aquí. Y aquí
 * no hace falta ni el formato de fichero (SCFP/SCFT) ni leerlo: se construyen
 * directamente las mismas estructuras que el lienzo dibuja.
 *
 * De los dos sólo la tira se hace aquí. La onda ya la saca la reproducción del
 * mismo buffer que descomprime de todas formas (useAudioPlayback, `peaksHere`,
 * que mira este mismo interruptor): medirla otra vez era descomprimir cada
 * sonido dos veces.
 *
 * Y la tira se saca buscando fotograma a fotograma con un `<video>` oculto, que
 * es la única manera que da el navegador. Son decenas de búsquedas, así que van
 * de una en una y en una cola: importar diez ficheros no abre diez vídeos a la
 * vez.
 */

/** Fotogramas de una tira, como mucho. Uno cada dos segundos hasta ese techo. */
const FOTOGRAMAS_MAX = 48;

/** Alto de cada fotograma de la tira; el ancho sale de la forma del vídeo. */
const ALTO = 72;

/** Lo que tarda como mucho una búsqueda antes de darla por perdida. */
const ESPERA_MS = 8000;

/** Una promesa que termina en el suceso, o se rinde. */
function esperarSuceso(medio: HTMLMediaElement | HTMLImageElement, nombre: string): Promise<void> {
  return new Promise((listo, falla) => {
    const reloj = setTimeout(() => {
      limpiar();
      falla(new Error(`${nombre} no llegó`));
    }, ESPERA_MS);
    const bien = (): void => {
      limpiar();
      listo();
    };
    const mal = (): void => {
      limpiar();
      falla(new Error(`${nombre} falló`));
    };
    function limpiar(): void {
      clearTimeout(reloj);
      medio.removeEventListener(nombre, bien);
      medio.removeEventListener('error', mal);
    }
    medio.addEventListener(nombre, bien, { once: true });
    medio.addEventListener('error', mal, { once: true });
  });
}

/** Un lienzo a JPEG, en bytes. */
async function aJpeg(lienzo: HTMLCanvasElement): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((listo) => lienzo.toBlob(listo, 'image/jpeg', 0.6));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

/** Los trozos sueltos, pegados en un solo buffer con sus posiciones. */
function pegar(trozos: Array<{ segundo: number; bytes: Uint8Array }>, ancho: number, alto: number): FilmstripIndex | null {
  if (trozos.length === 0) return null;
  const total = trozos.reduce((suma, trozo) => suma + trozo.bytes.byteLength, 0);
  const datos = new Uint8Array(total);
  const spans: Array<[number, number]> = [];
  let puesto = 0;
  for (const trozo of trozos) {
    datos.set(trozo.bytes, puesto);
    spans.push([puesto, trozo.bytes.byteLength]);
    puesto += trozo.bytes.byteLength;
  }
  return { width: ancho, height: alto, times: trozos.map((trozo) => trozo.segundo), spans, data: datos.buffer };
}

/** Una imagen fija: un solo fotograma, que es toda su tira. */
async function tiraDeImagen(uri: string): Promise<FilmstripIndex | null> {
  const imagen = new Image();
  imagen.decoding = 'async';
  imagen.src = uri;
  try {
    await esperarSuceso(imagen, 'load');
  } catch {
    return null;
  }
  const forma = imagen.naturalWidth > 0 && imagen.naturalHeight > 0 ? imagen.naturalWidth / imagen.naturalHeight : 16 / 9;
  const ancho = Math.max(2, Math.round(ALTO * forma));
  const lienzo = document.createElement('canvas');
  lienzo.width = ancho;
  lienzo.height = ALTO;
  const pincel = lienzo.getContext('2d');
  if (!pincel) return null;
  pincel.drawImage(imagen, 0, 0, ancho, ALTO);
  const bytes = await aJpeg(lienzo);
  return bytes ? pegar([{ segundo: 0, bytes }], ancho, ALTO) : null;
}

/**
 * La tira de un vídeo, buscando fotograma a fotograma.
 *
 * El `<video>` va fuera de la vista pero dentro del documento: un elemento
 * suelto no pinta en algunos navegadores, y lo que no pinta no se puede
 * `drawImage`. Se quita siempre, salga bien o mal.
 */
async function tiraDeVideo(uri: string, segundos: number): Promise<FilmstripIndex | null> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  video.src = uri;
  document.body.appendChild(video);
  try {
    await esperarSuceso(video, 'loadedmetadata');
    const duracion = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : segundos;
    if (!(duracion > 0)) return null;
    const cuantos = Math.max(1, Math.min(FOTOGRAMAS_MAX, Math.ceil(duracion / 2)));
    const forma = video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 16 / 9;
    const ancho = Math.max(2, Math.round(ALTO * forma));
    const lienzo = document.createElement('canvas');
    lienzo.width = ancho;
    lienzo.height = ALTO;
    const pincel = lienzo.getContext('2d');
    if (!pincel) return null;

    const trozos: Array<{ segundo: number; bytes: Uint8Array }> = [];
    for (let i = 0; i < cuantos; i += 1) {
      // El primero en el 0 y no en medio del primer hueco: un corte empieza por
      // su principio, y es la imagen que se espera ver en él.
      const segundo = Math.min(duracion - 0.05, (i * duracion) / cuantos);
      try {
        video.currentTime = Math.max(0, segundo);
        await esperarSuceso(video, 'seeked');
        pincel.drawImage(video, 0, 0, ancho, ALTO);
        const bytes = await aJpeg(lienzo);
        if (bytes) trozos.push({ segundo: Math.max(0, segundo), bytes });
      } catch {
        // Un fotograma que no sale no tira la tira entera.
        break;
      }
    }
    return pegar(trozos, ancho, ALTO);
  } catch {
    return null;
  } finally {
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
}

/** Una cola de una sola fila: decodificar vídeo es caro y no se hace a la vez. */
let cola: Promise<unknown> = Promise.resolve();
function enCola<T>(trabajo: () => Promise<T>): Promise<T> {
  const mio = cola.then(trabajo, trabajo);
  cola = mio.catch(() => undefined);
  return mio;
}

/** La tira de fotogramas de un fichero, hecha aquí. */
export function tiraEnPagina(uri: string, tipo: 'video' | 'image', segundos: number): Promise<FilmstripIndex | null> {
  return enCola(() => (tipo === 'image' ? tiraDeImagen(uri) : tiraDeVideo(uri, segundos)));
}
