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
}

const trabajos = new Map<string, Trabajo>();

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
  const codec = 'mp4a.40.2';
  const configuracion: AudioEncoderConfig = {
    codec,
    sampleRate: mezcla.muestreo,
    numberOfChannels: mezcla.canales,
    bitrate: Math.max(32000, bitrate * 1000),
  };
  try {
    const soporte = await AudioEncoder.isConfigSupported(configuracion);
    if (!soporte.supported) return null;
  } catch {
    return null;
  }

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
}

async function sacarDelWebView(nombre: string, datos: Blob): Promise<Entrega> {
  const tauri = (globalThis as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown, opciones?: unknown) => Promise<unknown> } })
    .__TAURI_INTERNALS__;
  if (!tauri?.invoke) return { destino: null, cancelada: false, fallo: 'no hay puente de Tauri en esta página' };
  try {
    const destino = (await tauri.invoke('plugin:dialog|save', {
      options: { defaultPath: nombre, filters: [{ name: 'Vídeo MP4', extensions: ['mp4'] }] },
    })) as string | null;
    if (!destino) return { destino: null, cancelada: true, fallo: null };
    const bytes = new Uint8Array(await datos.arrayBuffer());
    await tauri.invoke('plugin:fs|write_file', bytes, {
      headers: { path: encodeURIComponent(destino) },
    });
    return { destino, cancelada: false, fallo: null };
  } catch (error) {
    return { destino: null, cancelada: false, fallo: error instanceof Error ? error.message : String(error) };
  }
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

    // --- La imagen ---
    exportStart: async (ajustes: ExportSettings): Promise<{ jobId: string }> => {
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
      };
      trabajos.set(id, trabajo);
      await escribir(trabajo, ftyp());
      await escribir(trabajo, cabeceraMdat());
      return { jobId: id };
    },

    exportFrame: async (id: string, datos: ArrayBuffer): Promise<void> => {
      const trabajo = trabajos.get(id);
      if (!trabajo || trabajo.cancelado) return;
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

      const segundos = (performance.now() - trabajo.empezado) / 1000;
      const fotogramas = trabajo.muestras.length;
      ultimo = {
        nombre: trabajo.nombre,
        bytes: blob.size,
        segundos,
        fotogramas,
        // Cuántas veces más rápido que mirarlo: la medida que usan las pruebas
        // de rendimiento de Android (CTS mide fotogramas por segundo; esto es
        // lo mismo dividido por los fotogramas por segundo del proyecto).
        factorTiempoReal: segundos > 0 ? fotogramas / ajustes.fps / segundos : 0,
        url: URL.createObjectURL(blob),
        enElTelefono: null,
      };
      ultimoBlob = blob;

      // Y dónde quedó, dicho: guardado donde el usuario eligió, o dentro de la
      // aplicación, con el botón del propio diálogo para sacarlo.
      const entrega = await sacarDelWebView(trabajo.nombre, blob);
      ultimo.enElTelefono = entrega.destino;
      if (entrega.destino) notify(t('export.savedTo', { path: entrega.destino }), 'success');
      else if (entrega.cancelada) notify(t('export.keptInApp'), 'info');
      else notify(t('export.couldNotSave', { detail: entrega.fallo ?? '' }), 'warning');
      (globalThis as { __scfExportacion?: Entregado | null }).__scfExportacion = ultimo;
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
