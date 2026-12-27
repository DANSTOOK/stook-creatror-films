/**
 * Exportar desde Android, sin ffmpeg y sin salir del WebView.
 *
 * Lo que ya había: el pintor comprime con WebCodecs cuando puede, y en el
 * escritorio ffmpeg sólo empaqueta los trozos comprimidos que le llegan. El
 * reparto de canales mandó los ocho miembros de exportación al montón
 * «nativo», o sea «hace falta código que no está escrito», y por eso exportar
 * en Android devolvía un error.
 *
 * Pero el único que hacía falta de verdad era el empaquetador, y eso no es
 * código nativo: es escribir cajas (src/android/mp4.ts). El codificador ya lo
 * pone el aparato - WebCodecs sobre MediaCodec, el mismo hardware que usan los
 * editores de la Play Store - y el sonido lo codifica el `AudioEncoder` del
 * mismo WebCodecs.
 *
 * Lo que sigue faltando es **dónde dejar el fichero**. Una descarga `blob:` no
 * funciona en el WebView de Tauri (tauri#10280, wry#349), así que el MP4 se
 * guarda primero en el almacenamiento privado de la página, que siempre
 * funciona, y desde ahí se intenta sacarlo al teléfono. Si eso falla, el
 * trabajo no se pierde: está escrito.
 */

import type { ExportSettings } from '@shared/types';
import { t } from '@renderer/i18n';
import { notify } from '@renderer/notifications/notifications';
import {
  aAvcc,
  cabeceraMdat,
  ftyp,
  moov,
  nalesDe,
  POSICION_TAMANO_MDAT,
  tamanoMdat,
  tipoNal,
  type Muestra,
  type Pista,
} from './mp4';
import { Gif } from './gif';

/** La carpeta, tal como se le enseña al usuario. */
export const CARPETA_SALIDA = 'Vídeos exportados';

/** El sonido que el pintor va dejando antes de empezar con la imagen. */
interface Mezcla {
  trozos: Float32Array<ArrayBuffer>[];
  muestreo: number;
  canales: number;
}

const mezclas = new Map<string, Mezcla>();

interface Trabajo {
  id: string;
  ajustes: ExportSettings;
  nombre: string;
  salida: FileSystemWritableFileStream | null;
  /** Cuando no hay OPFS, todo esto se queda en memoria. */
  enMemoria: Uint8Array<ArrayBuffer>[] | null;
  /** Lo escrito hasta ahora, desde el principio del fichero. */
  posicion: number;
  muestras: Muestra[];
  sps: Uint8Array<ArrayBuffer> | null;
  pps: Uint8Array<ArrayBuffer> | null;
  cancelado: boolean;
  /** Para medir, que es lo que pide cualquier editor de Android serio. */
  empezado: number;
  /** Puesto cuando esto no acaba en MP4 sino en GIF, y entonces manda él. */
  gif: {
    escritor: Gif;
    paso: number;
    siguiente: number;
    vistos: number;
    ms: number;
    /** De qué tamaño vienen los cuadros, que no es el de los ajustes. */
    ancho: number;
    alto: number;
  } | null;
}

const trabajos = new Map<string, Trabajo>();

/** Los GIF ya escritos, esperando a que `exportDeliver` les ponga nombre. */
const gifsHechos = new Map<string, { blob: Blob; segundos: number; fotogramas: number; fps: number }>();

/**
 * La ruta que `exportTempVideo` devuelve en Android.
 *
 * En el escritorio es un MP4 de verdad en una carpeta temporal, porque el GIF
 * se hace después a partir de él. Aquí no hay fichero intermedio ninguno: es
 * una señal para que `exportStart` sepa que lo que viene es un GIF y encienda
 * el otro camino.
 */
const RUTA_GIF = `${CARPETA_SALIDA}/.gif-en-curso`;

/** El último fichero terminado, para que la interfaz pueda ofrecerlo. */
export interface Entregado {
  nombre: string;
  bytes: number;
  /** Segundos de reloj que tardó, y cuántos fotogramas salieron. */
  segundos: number;
  fotogramas: number;
  /** Cuántas veces más rápido que el tiempo real. Por debajo de 1 va lento. */
  factorTiempoReal: number;
  /** Dónde quedó: una URL que la página puede abrir. */
  url: string;
  /** Si además se consiguió sacar del WebView, dónde. */
  enElTelefono: string | null;
}

let ultimo: Entregado | null = null;
/** Los bytes del último, para volver a ofrecerlo sin renderizar otra vez. */
let ultimoBlob: Blob | null = null;
export const ultimaExportacion = (): Entregado | null => ultimo;

async function carpeta(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const almacen = navigator.storage as { getDirectory?: () => Promise<FileSystemDirectoryHandle> } | undefined;
    if (!almacen?.getDirectory) return null;
    return await (await almacen.getDirectory()).getDirectoryHandle('exportaciones', { create: true });
  } catch {
    return null;
  }
}

const nombreDe = (ruta: string): string => {
  const corte = Math.max(ruta.lastIndexOf('/'), ruta.lastIndexOf('\\'));
  return (corte >= 0 ? ruta.slice(corte + 1) : ruta) || 'video.mp4';
};

async function escribir(trabajo: Trabajo, datos: Uint8Array<ArrayBuffer>): Promise<void> {
  if (trabajo.salida) await trabajo.salida.write(datos);
  else trabajo.enMemoria?.push(datos);
  trabajo.posicion += datos.length;
}

/**
 * Los bitrates que se prueban, en orden, hasta que uno entre.
 *
 * Esto no es un gusto: es que los codificadores de AAC del sistema aceptan una
 * lista corta y cerrada. El de Windows (Media Foundation, que es el que hay
 * debajo de WebCodecs aquí) sólo admite 96, 128, 160 y 192 kbps a 48 kHz, y el
 * aplicativo pedía 256 para estéreo (recommendedAudioBitrateKbps), así que
 * `isConfigSupported` contestaba que no y **el vídeo salía mudo sin decir una
 * palabra**. Medido: el MP4 exportado en la página no traía pista de sonido
 * ninguna.
 */
const BITRATES = [192, 160, 128, 96];

/**
 * La primera configuración de AAC que el aparato acepte.
 *
 * Se pide primero la que quiere el proyecto, y si no entra se baja por la
 * escalera. Un MediaCodec de Android admite más que el de Windows, así que esto
 * no rebaja a nadie: sólo deja de rendirse cuando el primer intento no vale.
 */
async function negociarSonido(mezcla: Mezcla, bitrate: number): Promise<AudioEncoderConfig | null> {
  const pedidos = [...new Set([Math.max(32, Math.round(bitrate)), ...BITRATES])];
  for (const kbps of pedidos) {
    const configuracion: AudioEncoderConfig = {
      codec: 'mp4a.40.2',
      sampleRate: mezcla.muestreo,
      numberOfChannels: mezcla.canales,
      bitrate: kbps * 1000,
    };
    try {
      if ((await AudioEncoder.isConfigSupported(configuracion)).supported) return configuracion;
    } catch {
      // Una configuración que ni se puede preguntar no es la buena.
    }
  }
  return null;
}

/**
 * El sonido de la mezcla, codificado en AAC.
 *
 * Se hace al final y de una vez: un minuto de estéreo a 48 kHz son 23 MB de
 * float, y comprimirlo son unas décimas de segundo. Si el aparato no sabe
 * codificar AAC se devuelve null y el vídeo sale mudo, que es mejor que no
 * salir.
 */
async function codificarSonido(
  mezcla: Mezcla,
  bitrate: number,
): Promise<{ trozos: Uint8Array<ArrayBuffer>[]; duraciones: number[]; config: Uint8Array<ArrayBuffer> } | null> {
  if (typeof AudioEncoder === 'undefined' || mezcla.trozos.length === 0) return null;
  const configuracion = await negociarSonido(mezcla, bitrate);
  if (!configuracion) return null;

  const trozos: Uint8Array<ArrayBuffer>[] = [];
  const duraciones: number[] = [];
  let descripcion: Uint8Array<ArrayBuffer> | null = null;
  let fallo = false;

  const codificador = new AudioEncoder({
    output: (trozo, metadatos) => {
      const bytes = new Uint8Array(trozo.byteLength);
      trozo.copyTo(bytes);
      trozos.push(bytes);
      // La duración viene en microsegundos; las tablas la quieren en muestras.
      duraciones.push(Math.round(((trozo.duration ?? 0) / 1e6) * mezcla.muestreo));
      const dada = metadatos?.decoderConfig?.description;
      if (dada && !descripcion) {
        // Puede venir como búfer o como vista sobre uno; se copia en ambos
        // casos, porque el codificador reutiliza su memoria.
        const bytes = ArrayBuffer.isView(dada)
          ? new Uint8Array(dada.buffer as ArrayBuffer, dada.byteOffset, dada.byteLength)
          : new Uint8Array(dada as ArrayBuffer);
        descripcion = new Uint8Array(bytes);
      }
    },
    error: () => {
      fallo = true;
    },
  });
  codificador.configure(configuracion);

  // Un paquete por vez, con el reloj en microsegundos desde el principio.
  let muestrasDadas = 0;
  for (const trozo of mezcla.trozos) {
    if (fallo) break;
    const porCanal = Math.floor(trozo.length / mezcla.canales);
    if (porCanal === 0) continue;
    codificador.encode(
      new AudioData({
        format: 'f32',
        sampleRate: mezcla.muestreo,
        numberOfFrames: porCanal,
        numberOfChannels: mezcla.canales,
        timestamp: Math.round((muestrasDadas / mezcla.muestreo) * 1e6),
        data: trozo as BufferSource,
      }),
    );
    muestrasDadas += porCanal;
    if (codificador.encodeQueueSize > 16) await new Promise((listo) => setTimeout(listo, 0));
  }
  try {
    await codificador.flush();
  } catch {
    return null;
  }
  codificador.close();
  if (fallo || !descripcion || trozos.length === 0) return null;
  return { trozos, duraciones, config: descripcion };
}

/**
 * El sonido solo, en WAV: las mismas muestras que ya están en memoria.
 *
 * Se exporta para poder comprobar sus bytes uno a uno: es una cabecera de 44
 * bytes con cuentas exactas dentro, y una cuenta mal hecha ahí da un fichero
 * que algunos reproductores abren y otros no.
 *
 * Es el único formato de sonido que no depende de ningún codificador: la
 * mezcla ya son float intercalados, y un WAV de 16 bits es esa misma cuenta
 * con una cabecera de 44 bytes delante. Por eso es el que siempre funciona.
 *
 * Cuesta memoria: diez minutos de estéreo a 48 kHz son 115 MB de PCM, encima
 * de los 230 que ya ocupan los float de la mezcla. Es del orden de lo que la
 * mezcla misma cuesta, no un orden más.
 */
export function empaquetarWav(mezcla: Mezcla): Blob {
  const canales = Math.max(1, mezcla.canales);
  let muestras = 0;
  for (const trozo of mezcla.trozos) muestras += trozo.length;

  const bytes = new ArrayBuffer(44 + muestras * 2);
  const vista = new DataView(bytes);
  const texto = (en: number, cadena: string): void => {
    for (let i = 0; i < cadena.length; i += 1) vista.setUint8(en + i, cadena.charCodeAt(i));
  };

  texto(0, 'RIFF');
  vista.setUint32(4, 36 + muestras * 2, true);
  texto(8, 'WAVE');
  texto(12, 'fmt ');
  vista.setUint32(16, 16, true); // tamaño de este bloque
  vista.setUint16(20, 1, true); // PCM sin comprimir
  vista.setUint16(22, canales, true);
  vista.setUint32(24, mezcla.muestreo, true);
  vista.setUint32(28, mezcla.muestreo * canales * 2, true); // bytes por segundo
  vista.setUint16(32, canales * 2, true); // bytes por fotograma de sonido
  vista.setUint16(34, 16, true); // bits por muestra
  texto(36, 'data');
  vista.setUint32(40, muestras * 2, true);

  let en = 44;
  for (const trozo of mezcla.trozos) {
    for (let i = 0; i < trozo.length; i += 1) {
      // Recortado antes de convertir: un pico por encima de 1 daría la vuelta
      // y sonaría como un chasquido, que es lo que hace un recorte mal hecho.
      const valor = Math.max(-1, Math.min(1, trozo[i]));
      vista.setInt16(en, Math.round(valor < 0 ? valor * 0x8000 : valor * 0x7fff), true);
      en += 2;
    }
  }

  return new Blob([bytes], { type: 'audio/wav' });
}

/**
 * El sonido solo, comprimido: un MP4 con una sola pista de sonido, que es lo
 * que es un .m4a.
 *
 * Aquí no hay MP3 y no lo va a haber: `AudioEncoder` no ofrece ningún
 * codificador de MP3 en ningún navegador, y meter uno en la página serían
 * cientos de kilobytes de código para un formato que el AAC del propio aparato
 * sustituye con mejor sonido al mismo tamaño. El diálogo ofrece M4A donde no
 * hay MP3, en vez de un botón que falla.
 */
async function empaquetarM4a(mezcla: Mezcla, bitrate: number): Promise<Blob | null> {
  const aac = await codificarSonido(mezcla, bitrate);
  if (!aac) return null;

  const cabecera = ftyp();
  const encabezadoMdat = cabeceraMdat();
  const partes: Uint8Array<ArrayBuffer>[] = [cabecera, encabezadoMdat];
  let posicion = cabecera.length + encabezadoMdat.length;

  const muestras: Muestra[] = [];
  for (let i = 0; i < aac.trozos.length; i += 1) {
    muestras.push({ offset: posicion, size: aac.trozos[i].length, duration: aac.duraciones[i] || 1024, clave: true });
    partes.push(aac.trozos[i]);
    posicion += aac.trozos[i].length;
  }

  // El tamaño del `mdat` cuenta su propia cabecera y todo lo que lleva dentro,
  // igual que en el vídeo: desde el final del `ftyp` hasta aquí.
  const corregida: Uint8Array<ArrayBuffer> = new Uint8Array(encabezadoMdat);
  corregida.set(tamanoMdat(posicion - cabecera.length), POSICION_TAMANO_MDAT);
  partes[1] = corregida;

  partes.push(
    moov([
      {
        tipo: 'audio',
        canales: mezcla.canales,
        muestreo: mezcla.muestreo,
        escala: mezcla.muestreo,
        config: aac.config,
        bitrate: bitrate * 1000,
        muestras,
      },
    ]),
  );

  return new Blob(partes as BlobPart[], { type: 'audio/mp4' });
}

/**
 * Sacar el fichero del WebView y dejarlo donde el usuario lo vea.
 *
 * El camino bueno en Android es el selector del sistema (SAF): el usuario
 * elige la carpeta y el sistema da permiso sólo para ese sitio. Tauri lo
 * ofrece con sus complementos de diálogo y de ficheros, y se les llama por el
 * puente que Tauri inyecta siempre, sin necesidad de añadir paquetes de npm al
 * pintor.
 *
 * **Distingue tres finales, porque antes los tres eran `null`.** Guardado,
 * cancelado por el usuario, o fallado - y en el tercero decía exactamente lo
 * mismo que en los otros dos: nada. El vídeo quedaba escrito dentro de la
 * aplicación, invisible, y el usuario se quedaba mirando «Exportación
 * terminada» sin un fichero en el teléfono ni una razón.
 */
interface Entrega {
  destino: string | null;
  cancelada: boolean;
  fallo: string | null;
  /**
   * Que aquí no hay selector del sistema siquiera.
   *
   * No es lo mismo que uno que falla: en un navegador de escritorio -y en las
   * pruebas- no hay Tauri debajo, y eso no es una avería que contar, es que el
   * fichero se queda dentro de la aplicación y ya está. Contándolo como fallo
   * salía un aviso con el texto crudo de un Error, en español, dentro de una
   * interfaz en inglés.
   */
  sinSelector: boolean;
}

async function sacarDelWebView(nombre: string, datos: Blob): Promise<Entrega> {
  const tauri = (globalThis as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown, opciones?: unknown) => Promise<unknown> } })
    .__TAURI_INTERNALS__;
  if (!tauri?.invoke) return { destino: null, cancelada: false, fallo: null, sinSelector: true };
  try {
    // El filtro sale de la extensión del nombre y no de una constante: con
    // «MP4» fijo, guardar un GIF o un M4A ofrecía el tipo equivocado, y hay
    // gestores de ficheros que entonces le pegan un `.mp4` detrás. El nombre
    // del filtro lo pinta el sistema, y aquí no hay a qué idioma atenerse:
    // «MP4» o «GIF» se leen igual en todos.
    const extension = (nombre.split('.').pop() || 'mp4').toLowerCase();
    const destino = (await tauri.invoke('plugin:dialog|save', {
      options: {
        defaultPath: nombre,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      },
    })) as string | null;
    if (!destino) return { destino: null, cancelada: true, fallo: null, sinSelector: false };
    const bytes = new Uint8Array(await datos.arrayBuffer());
    await tauri.invoke('plugin:fs|write_file', bytes, {
      headers: { path: encodeURIComponent(destino) },
    });
    return { destino, cancelada: false, fallo: null, sinSelector: false };
  } catch (error) {
    return {
      destino: null,
      cancelada: false,
      fallo: error instanceof Error ? error.message : String(error),
      sinSelector: false,
    };
  }
}

/**
 * Dejar constancia de un fichero terminado y ofrecer sacarlo al aparato.
 *
 * Lo comparten el vídeo y el sonido: los dos acaban con un Blob, los dos lo
 * guardan dentro de la aplicación -que siempre funciona- y los dos intentan el
 * selector del sistema, que es lo único que lo pone donde el usuario lo vea.
 */
async function entregar(
  nombre: string,
  blob: Blob,
  medidas: { segundos: number; fotogramas: number; fps: number },
): Promise<Entregado> {
  // Dentro de la aplicación primero: si el selector falla, el trabajo no se
  // pierde, está escrito.
  try {
    const dir = await carpeta();
    if (dir) {
      const handle = await dir.getFileHandle(nombre, { create: true });
      const salida = await handle.createWritable();
      await salida.write(blob);
      await salida.close();
    }
  } catch {
    /* Sin sitio dentro: queda el Blob en memoria, que es de donde sale el SAF. */
  }

  ultimo = {
    nombre,
    bytes: blob.size,
    segundos: medidas.segundos,
    fotogramas: medidas.fotogramas,
    factorTiempoReal:
      medidas.segundos > 0 && medidas.fps > 0 ? medidas.fotogramas / medidas.fps / medidas.segundos : 0,
    url: URL.createObjectURL(blob),
    enElTelefono: null,
  };
  ultimoBlob = blob;
  (globalThis as { __scfExportacion?: Entregado | null }).__scfExportacion = ultimo;

  const entrega = await sacarDelWebView(nombre, blob);
  ultimo.enElTelefono = entrega.destino;
  if (entrega.destino) notify(t('export.savedTo', { path: entrega.destino }), 'success');
  else if (entrega.cancelada || entrega.sinSelector) notify(t('export.keptInApp'), 'info');
  else notify(t('export.couldNotSave', { detail: entrega.fallo ?? '' }), 'warning');

  return ultimo;
}

/** Los miembros de `FilmoraApi` que esto contesta. */
export function exportarEnLaPagina(): Record<string, unknown> {
  return {
    defaultExportFolder: async (): Promise<string> => CARPETA_SALIDA,
    chooseExportFolder: async (): Promise<string | null> => null,

    /*
      Dónde va a parar el fichero, y con qué nombre.

      Sin esto el diálogo de exportación no arranca. `outputPath` se queda
      vacío y su primera comprobación es `if (!folder || !settings.outputPath)`,
      así que respondía «elige antes la carpeta donde guardar» con la carpeta
      ya elegida y a la vista. Era el último cerrojo del camino: el botón ya
      se veía, el diálogo ya abría, y aquí se paraba.

      Mismas reglas que en el escritorio: el nombre se limpia para que no
      pueda salirse de la carpeta, y la extensión la decide el formato, no lo
      que se haya tecleado. `inUse` no aplica - aquí nadie lo tiene abierto.
    */
    resolveExportTarget: async (
      destino: string,
      nombre: string,
      formato: string,
    ): Promise<{ path: string; exists: boolean; inUse: boolean }> => {
      const limpio =
        nombre
          .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
          .replace(/\.(mp4|mov|webm|png)$/i, '')
          .replace(/[. ]+$/, '')
          .trim()
          .slice(0, 180) || 'export';
      const extension = formato === 'prores4444' ? 'mov' : formato === 'webm-vp9' ? 'webm' : 'mp4';
      const fichero = formato === 'png-sequence' ? limpio : `${limpio}.${extension}`;
      let existe = false;
      try {
        const donde = await carpeta();
        if (donde) {
          await donde.getFileHandle(fichero);
          existe = true;
        }
      } catch {
        existe = false;
      }
      return { path: `${destino}/${fichero}`, exists: existe, inUse: false };
    },
    // No hay codificadores de ffmpeg que elegir: el del aparato lo pone
    // WebCodecs, y una lista vacía es lo que hace que el plan lo prefiera.
    detectEncoders: async (): Promise<string[]> => [],

    // --- El sonido, que el pintor deja antes de empezar con la imagen ---
    exportAudioOpen: async (): Promise<string> => {
      const clave = `mezcla-${trabajos.size}-${Date.now()}`;
      mezclas.set(clave, { trozos: [], muestreo: 48000, canales: 2 });
      return clave;
    },
    exportAudioAppend: async (clave: string, muestras: ArrayBuffer): Promise<void> => {
      mezclas.get(clave)?.trozos.push(new Float32Array(muestras.slice(0)));
    },
    exportAudioClose: async (clave: string, descartar?: boolean): Promise<void> => {
      if (descartar) mezclas.delete(clave);
    },

    /*
      Dónde pedir el sitio para el GIF.

      En el escritorio esto devuelve un MP4 en una carpeta temporal, que es de
      donde ffmpeg saca después el GIF. Aquí no hay fichero intermedio: se
      devuelve una señal, y `exportStart` la reconoce y escribe el GIF según
      salen los fotogramas. El diálogo no se entera de la diferencia.
    */
    exportTempVideo: async (): Promise<string> => RUTA_GIF,

    /*
      Lo que una exportación terminada se convierte en otra cosa.

      En el escritorio los tres los hace ffmpeg: el GIF a partir de un MP4
      temporal, y el MP3 o el WAV a partir de la mezcla cruda. Aquí:

      - **WAV y M4A**, sin ffmpeg: las muestras ya están en memoria, y el AAC
        lo codifica el propio aparato. Los dos botones del diálogo tenían 44 px
        y no hacían nada más que fallar.
      - **GIF**: ya está escrito cuando se llega aquí -se fue haciendo cuadro a
        cuadro mientras se renderizaba-, así que esto sólo le pone el nombre y
        lo saca al teléfono. Lo que había antes era un error que decía que esto
        no se podía hacer en un teléfono.
    */
    exportDeliver: async (
      destino: string,
      nombre: string,
      tipo: 'gif' | 'mp3' | 'wav' | 'm4a',
      fuente: string,
      opciones: { fps?: number; width?: number; sampleRate?: number; channels?: number },
    ): Promise<string> => {
      if (tipo === 'gif') {
        const hecho = gifsHechos.get(fuente);
        if (!hecho) throw new Error('El GIF no llegó a escribirse.');
        gifsHechos.delete(fuente);
        const limpio =
          nombre
            .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
            .replace(/\.(gif|mp4|mov|webm)$/i, '')
            .replace(/[. ]+$/, '')
            .trim()
            .slice(0, 180) || 'export';
        const fichero = `${limpio}.gif`;
        await entregar(fichero, hecho.blob, {
          segundos: hecho.segundos,
          fotogramas: hecho.fotogramas,
          fps: hecho.fps,
        });
        return `${destino}/${fichero}`;
      }

      const mezcla = mezclas.get(fuente);
      if (!mezcla) throw new Error(t('export.noSound'));
      if (opciones.sampleRate) mezcla.muestreo = opciones.sampleRate;
      if (opciones.channels) mezcla.canales = opciones.channels;

      const empezado = performance.now();
      const extension = tipo === 'wav' ? 'wav' : 'm4a';
      const limpio =
        nombre
          .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
          .replace(/\.(mp3|wav|m4a|mp4)$/i, '')
          .replace(/[. ]+$/, '')
          .trim()
          .slice(0, 180) || 'export';
      const fichero = `${limpio}.${extension}`;

      // MP3 no existe en esta plataforma; M4A es lo que el aparato sí sabe
      // comprimir. Pedir MP3 aquí entrega M4A y lo dice en el nombre.
      const blob = tipo === 'wav' ? empaquetarWav(mezcla) : await empaquetarM4a(mezcla, 192);
      if (!blob) throw new Error(t('export.noAudioEncoder'));
      mezclas.delete(fuente);

      const muestrasPorCanal = (() => {
        let total = 0;
        for (const trozo of mezcla.trozos) total += trozo.length;
        return total / Math.max(1, mezcla.canales);
      })();
      await entregar(fichero, blob, {
        segundos: (performance.now() - empezado) / 1000,
        fotogramas: Math.round(muestrasPorCanal / Math.max(1, mezcla.muestreo)),
        fps: 1,
      });

      return `${destino}/${fichero}`;
    },

    // --- La imagen ---
    exportStart: async (ajustes: ExportSettings): Promise<{ jobId: string }> => {
      /*
        El GIF: fotogramas en crudo, sin codificador de vídeo por medio.

        El modo `rawvideo` es el que el pintor usa para alimentar a ffmpeg en
        el escritorio, y entrega el cuadro sin comprimir. Para un MP4 aquí eso
        no sirve de nada -no hay nada que comprima H.264 en la página-, pero
        para un GIF es justo lo que hace falta: el formato trae su propia
        compresión, así que el camino corto es escribirlo según salen los
        cuadros, sin MP4 intermedio que luego habría que volver a decodificar.
      */
      if (ajustes.pipeMode === 'rawvideo' && ajustes.gifTarget && ajustes.outputPath === RUTA_GIF) {
        const id = `gif-${Date.now().toString(36)}`;
        const origen = {
          ancho: Math.max(1, Math.round(ajustes.gifTarget.source?.width || ajustes.width)),
          alto: Math.max(1, Math.round(ajustes.gifTarget.source?.height || ajustes.height)),
        };
        const ancho = Math.max(2, Math.min(origen.ancho, Math.round(ajustes.gifTarget.width)));
        const alto = Math.max(2, Math.round((ancho * origen.alto) / origen.ancho));
        const destino = Math.max(1, ajustes.gifTarget.fps);
        const fuente = Math.max(1, ajustes.fps);
        trabajos.set(id, {
          id,
          ajustes,
          nombre: 'animacion.gif',
          salida: null,
          enMemoria: null,
          posicion: 0,
          muestras: [],
          sps: null,
          pps: null,
          cancelado: false,
          empezado: performance.now(),
          gif: {
            escritor: new Gif(ancho, alto),
            // Cuántos fotogramas del proyecto caben en uno del GIF. A 30 por
            // segundo y pidiendo 15, uno de cada dos; pidiendo 12, uno sí y
            // dos no, alternando, que es lo que hace que el reparto cuadre.
            paso: fuente / destino,
            siguiente: 0,
            vistos: 0,
            ms: 1000 / destino,
            ancho: origen.ancho,
            alto: origen.alto,
          },
        });
        return { jobId: id };
      }
      if (ajustes.pipeMode === 'rawvideo') {
        throw new Error(
          'Este aparato no ofrece un codificador de vídeo al navegador, y sin él no hay con qué comprimir.',
        );
      }
      if (ajustes.pipeMode !== 'annexb-h264') {
        throw new Error('De momento sólo se empaqueta H.264 (MP4); el HEVC necesita otras cajas.');
      }
      const id = `and-${Date.now().toString(36)}`;
      const nombre = nombreDe(ajustes.outputPath);
      const dir = await carpeta();
      let salida: FileSystemWritableFileStream | null = null;
      if (dir) {
        const handle = await dir.getFileHandle(nombre, { create: true });
        salida = await handle.createWritable();
      }
      const trabajo: Trabajo = {
        id,
        ajustes,
        nombre,
        salida,
        enMemoria: salida ? null : [],
        posicion: 0,
        muestras: [],
        sps: null,
        pps: null,
        cancelado: false,
        empezado: performance.now(),
        gif: null,
      };
      trabajos.set(id, trabajo);
      await escribir(trabajo, ftyp());
      await escribir(trabajo, cabeceraMdat());
      return { jobId: id };
    },

    exportFrame: async (id: string, datos: ArrayBuffer): Promise<void> => {
      const trabajo = trabajos.get(id);
      if (!trabajo || trabajo.cancelado) return;

      // El GIF recibe el cuadro en crudo, no nales: RGBA del tamaño que se
      // esté pintando, y se queda con los que le tocan por su cadencia.
      const { gif } = trabajo;
      if (gif) {
        const indice = gif.vistos;
        gif.vistos += 1;
        if (indice < gif.siguiente) return;
        gif.siguiente += gif.paso;
        // Ceder el hilo entre cuadros: cuantizar y comprimir es trabajo de
        // CPU, y sin esto la interfaz se queda clavada hasta el final.
        await new Promise((listo) => setTimeout(listo, 0));
        /*
          El tamaño del cuadro se comprueba, no se supone.

          Aquí llegó a leerse con el ancho de los ajustes, y el pintor dibuja
          al del proyecto: cada fila se leía desplazada y el GIF salía a rayas
          -con la fuente siendo barras de color planas-. Si lo que llega no
          cuadra, se deduce del número de píxeles manteniendo la proporción
          antes que escribir basura.
        */
        const pixeles = datos.byteLength / 4;
        if (pixeles !== gif.ancho * gif.alto) {
          const escala = Math.sqrt(pixeles / (gif.ancho * gif.alto));
          const ancho = Math.round(gif.ancho * escala);
          const alto = Math.round(gif.alto * escala);
          if (ancho * alto !== pixeles) {
            throw new Error(`El cuadro trae ${pixeles} píxeles y no cuadran con ${gif.ancho}x${gif.alto}.`);
          }
          gif.ancho = ancho;
          gif.alto = alto;
        }
        gif.escritor.cuadro(new Uint8Array(datos), gif.ancho, gif.alto, gif.ms);
        return;
      }

      const nales = nalesDe(new Uint8Array(datos));
      const delCuadro: Uint8Array[] = [];
      let clave = false;
      for (const nal of nales) {
        const tipo = tipoNal(nal);
        // El SPS y el PPS no son muestras: son la descripción de la pista, y
        // van en el `avcC`. El codificador los repite en cada clave.
        if (tipo === 7) trabajo.sps ??= nal.slice();
        else if (tipo === 8) trabajo.pps ??= nal.slice();
        else {
          if (tipo === 5) clave = true;
          delCuadro.push(nal);
        }
      }
      if (delCuadro.length === 0) return;
      const cuerpo = aAvcc(delCuadro);
      const offset = trabajo.posicion;
      await escribir(trabajo, cuerpo);
      trabajo.muestras.push({ offset, size: cuerpo.length, duration: 1000, clave });
    },

    exportFinish: async (id: string): Promise<void> => {
      const trabajo = trabajos.get(id);
      if (!trabajo) return;
      trabajos.delete(id);
      const { ajustes } = trabajo;

      // El GIF ya está escrito; sólo le falta el nombre, y ése lo trae
      // `exportDeliver` justo después. Aquí se guarda y se espera.
      if (trabajo.gif) {
        if (trabajo.gif.escritor.cuenta === 0) throw new Error('No salió ningún fotograma.');
        if (ajustes.audioPath) mezclas.delete(ajustes.audioPath);
        gifsHechos.set(RUTA_GIF, {
          blob: trabajo.gif.escritor.terminar(),
          segundos: (performance.now() - trabajo.empezado) / 1000,
          fotogramas: trabajo.gif.escritor.cuenta,
          fps: Math.max(1, ajustes.gifTarget?.fps ?? 15),
        });
        return;
      }

      if (!trabajo.sps || !trabajo.pps || trabajo.muestras.length === 0) {
        await trabajo.salida?.close();
        throw new Error('El codificador no entregó ningún fotograma.');
      }

      const pistas: Pista[] = [
        {
          tipo: 'video',
          ancho: ajustes.width,
          alto: ajustes.height,
          escala: Math.max(1, Math.round(ajustes.fps * 1000)),
          config: { sps: trabajo.sps, pps: trabajo.pps },
          muestras: trabajo.muestras,
        },
      ];

      // El sonido, detrás de la imagen dentro del mismo `mdat`.
      const mezcla = ajustes.audioPath ? mezclas.get(ajustes.audioPath) : undefined;
      if (mezcla) {
        if (ajustes.audioRawFormat) {
          mezcla.muestreo = ajustes.audioRawFormat.sampleRate;
          mezcla.canales = ajustes.audioRawFormat.channels;
        }
        const aac = await codificarSonido(mezcla, ajustes.audioBitrateKbps ?? 192);
        // Un vídeo mudo sin avisar es lo peor de los dos mundos: el trabajo
        // sale, pero sin la mitad que se oye, y nadie lo sabe hasta abrirlo.
        if (!aac) notify(t('export.cameOutMute'), 'warning');
        if (aac) {
          const muestras: Muestra[] = [];
          for (let i = 0; i < aac.trozos.length; i += 1) {
            const offset = trabajo.posicion;
            await escribir(trabajo, aac.trozos[i]);
            muestras.push({ offset, size: aac.trozos[i].length, duration: aac.duraciones[i] || 1024, clave: true });
          }
          pistas.push({
            tipo: 'audio',
            canales: mezcla.canales,
            muestreo: mezcla.muestreo,
            escala: mezcla.muestreo,
            config: aac.config,
            bitrate: (ajustes.audioBitrateKbps ?? 192) * 1000,
            muestras,
          });
        }
        mezclas.delete(ajustes.audioPath ?? '');
      }

      // El `mdat` ya está entero: se corrige su tamaño y detrás va el `moov`.
      const bytesMdat = trabajo.posicion - ftyp().length;
      const cajas = moov(pistas);
      await escribir(trabajo, cajas);

      let blob: Blob;
      if (trabajo.salida) {
        await trabajo.salida.write({
          type: 'write',
          position: ftyp().length + POSICION_TAMANO_MDAT,
          data: tamanoMdat(bytesMdat),
        });
        await trabajo.salida.close();
        const dir = await carpeta();
        const handle = await dir!.getFileHandle(trabajo.nombre);
        blob = await handle.getFile();
      } else {
        const partes = trabajo.enMemoria ?? [];
        // En memoria se corrige a mano: la cabecera es el segundo trozo.
        partes[1] = (() => {
          const cabecera: Uint8Array<ArrayBuffer> = new Uint8Array(partes[1]);
          cabecera.set(tamanoMdat(bytesMdat), POSICION_TAMANO_MDAT);
          return cabecera;
        })();
        blob = new Blob(partes as BlobPart[], { type: 'video/mp4' });
      }

      // El factor de tiempo real que mide esto -fotogramas salidos entre los
      // fotogramas por segundo del proyecto, entre los segundos de reloj- es la
      // medida que usan las pruebas de rendimiento de Android, y la que dice si
      // este aparato puede con el proyecto.
      await entregar(trabajo.nombre, blob, {
        segundos: (performance.now() - trabajo.empezado) / 1000,
        fotogramas: trabajo.muestras.length,
        fps: ajustes.fps,
      });
    },

    exportCancel: async (id: string): Promise<void> => {
      const trabajo = trabajos.get(id);
      if (!trabajo) return;
      trabajo.cancelado = true;
      trabajos.delete(id);
      await trabajo.salida?.close().catch(() => undefined);
      const dir = await carpeta();
      await dir?.removeEntry(trabajo.nombre).catch(() => undefined);
    },

    /*
      «Mostrar en la carpeta», que en un teléfono es «guardarlo en el teléfono».

      No hay explorador de ficheros que abrir, así que este botón no hacía
      nada: se quedaba de adorno justo donde el usuario busca su vídeo. Ahora
      vuelve a abrir el selector del sistema con el último exportado, que es
      para lo que de verdad sirve aquí - y es la segunda oportunidad cuando el
      primer intento se canceló o falló. Si no se puede, lo dice en vez de
      tragárselo: el diálogo de exportación enseña el error de esta llamada.
    */
    showExportInFolder: async (): Promise<void> => {
      if (!ultimo || !ultimoBlob) throw new Error(t('export.nothingToSave'));
      const entrega = await sacarDelWebView(ultimo.nombre, ultimoBlob);
      if (entrega.destino) {
        ultimo.enElTelefono = entrega.destino;
        notify(t('export.savedTo', { path: entrega.destino }), 'success');
        return;
      }
      if (entrega.cancelada) return;
      throw new Error(t('export.couldNotSave', { detail: entrega.fallo ?? '' }));
    },
    playExport: async (): Promise<void> => {
      if (ultimo) globalThis.open?.(ultimo.url, '_blank');
    },
  };
}
