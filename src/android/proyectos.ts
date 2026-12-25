/**
 * Guardar y abrir proyectos dentro del WebView.
 *
 * En el escritorio un proyecto es un fichero en una carpeta que el usuario
 * elige, y el proceso principal lo escribe. En Android no hay proceso
 * principal, y hasta aquí eso quería decir que `projectsSave` se rechazaba -
 * con lo cual el botón grande de la pantalla de inicio, «Crear proyecto»,
 * salía apagado y no había forma de empezar un trabajo con una resolución y
 * unos fotogramas elegidos. Sólo «Proyecto en blanco» funcionaba, porque ése
 * no guarda nada.
 *
 * El navegador sí tiene dónde escribir: el OPFS (origin-private file system),
 * que son ficheros de verdad, privados de la aplicación, que sobreviven a
 * cerrarla y no piden ningún permiso al usuario. Es lo más cercano que hay a
 * «la carpeta de la aplicación» del escritorio, y por eso es lo que se usa
 * aquí: no es un apaño para callar un error, es la misma idea en el
 * almacenamiento que esta plataforma ofrece.
 *
 * El índice - qué proyectos hay, cuándo se abrió cada uno, de qué tamaño son -
 * va en localStorage, porque es una lista corta que se lee en el arranque y
 * leerla de OPFS obligaría a abrir cada fichero para contar sus clips.
 */

import type { ProjectBackup, ProjectRecovery, RecentProject, RecentProjectInput } from '@shared/types/ipc';
import { elegirFichero } from '@renderer/media/pickFile';

/** La carpeta, tal como se le enseña al usuario. */
export const CARPETA = 'Proyectos del teléfono';

const INDICE = 'scf:proyectos';
const RECUPERACION = 'scf:recuperacion';

interface Ficha extends RecentProject {
  /** El nombre del fichero dentro del OPFS. */
  fichero: string;
}

function leerIndice(): Ficha[] {
  try {
    const crudo = globalThis.localStorage?.getItem(INDICE);
    const fichas = crudo ? (JSON.parse(crudo) as Ficha[]) : [];
    return Array.isArray(fichas) ? fichas : [];
  } catch {
    return [];
  }
}

function escribirIndice(fichas: readonly Ficha[]): void {
  try {
    globalThis.localStorage?.setItem(INDICE, JSON.stringify(fichas));
  } catch {
    /* Sin almacenamiento no hay lista de recientes, y el editor sigue. */
  }
}

/** La raíz del OPFS, o null donde no lo haya. */
async function raiz(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const almacen = navigator.storage as { getDirectory?: () => Promise<FileSystemDirectoryHandle> } | undefined;
    if (!almacen?.getDirectory) return null;
    const dir = await almacen.getDirectory();
    return await dir.getDirectoryHandle('proyectos', { create: true });
  } catch {
    return null;
  }
}

/**
 * El nombre del fichero, sacado del del proyecto.
 *
 * El primer intento usó un UUID, con el argumento de que el nombre visible
 * vive en el índice. Pero no vive sólo ahí: el editor saca el título de la
 * ventana de la ruta (projectNameFromPath), así que el proyecto recién creado
 * se llamó «e105555d-f43c-41a6-b5c4-d26771e48a51». El nombre del fichero es
 * parte de lo que se ve, como en el escritorio, y se escribe igual: el título
 * limpiado, y un número detrás si ya había uno así.
 */
function nuevoFichero(nombre: string, usados: readonly string[]): string {
  const limpio =
    nombre
      .trim()
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 60)
      .trim() || 'Proyecto';
  let intento = `${limpio}.scf`;
  for (let n = 2; usados.includes(intento); n += 1) intento = `${limpio} ${n}.scf`;
  return intento;
}

/** La ruta que ve el editor. No es una ruta del sistema, y no pretende serlo. */
const rutaDe = (fichero: string): string => `${CARPETA}/${fichero}`;

const ficheroDe = (ruta: string): string => ruta.slice(ruta.lastIndexOf('/') + 1);

async function escribir(fichero: string, contenido: string): Promise<void> {
  const dir = await raiz();
  if (!dir) {
    // Sin OPFS queda localStorage: cabe menos, pero un proyecto sin medios
    // incrustados son unas decenas de kilobytes.
    globalThis.localStorage?.setItem(`scf:proyecto:${fichero}`, contenido);
    return;
  }
  const handle = await dir.getFileHandle(fichero, { create: true });
  const salida = await handle.createWritable();
  await salida.write(contenido);
  await salida.close();
}

async function leer(fichero: string): Promise<string | null> {
  const dir = await raiz();
  if (!dir) return globalThis.localStorage?.getItem(`scf:proyecto:${fichero}`) ?? null;
  try {
    const handle = await dir.getFileHandle(fichero);
    return await (await handle.getFile()).text();
  } catch {
    return null;
  }
}

async function borrar(fichero: string): Promise<void> {
  const dir = await raiz();
  try {
    await dir?.removeEntry(fichero);
  } catch {
    /* Ya no estaba. */
  }
  globalThis.localStorage?.removeItem(`scf:proyecto:${fichero}`);
}

function ahora(): string {
  return new Date().toISOString();
}

function apunta(ficha: Partial<Ficha> & { fichero: string; path: string; name: string }): void {
  const fichas = leerIndice();
  const i = fichas.findIndex((f) => f.fichero === ficha.fichero);
  const antes = i >= 0 ? fichas[i] : null;
  const nueva: Ficha = {
    fichero: ficha.fichero,
    path: ficha.path,
    name: ficha.name,
    lastOpened: ficha.lastOpened ?? ahora(),
    width: ficha.width ?? antes?.width ?? 1920,
    height: ficha.height ?? antes?.height ?? 1080,
    fps: ficha.fps ?? antes?.fps ?? 30,
    durationFrames: ficha.durationFrames ?? antes?.durationFrames ?? 0,
    clipCount: ficha.clipCount ?? antes?.clipCount ?? 0,
    exists: true,
  };
  if (i >= 0) fichas[i] = nueva;
  else fichas.unshift(nueva);
  escribirIndice(fichas);
}

/**
 * Los miembros de `FilmoraApi` que esto contesta.
 *
 * Se devuelven sueltos para que el puente los mezcle con el resto del núcleo;
 * el puente mira primero aquí y sólo si no encuentra nada consulta el reparto,
 * así que no hace falta regenerar nada para que dejen de rechazarse.
 */
export function proyectosEnLaPagina(): Record<string, unknown> {
  return {
    projectsDefaultFolder: async (): Promise<string> => CARPETA,
    // Hay una sola carpeta y es la de la aplicación: no hay nada que elegir,
    // y decir que se eligió otra sería mentir sobre dónde está el fichero.
    projectsChooseFolder: async (): Promise<string | null> => null,

    projectsList: async (): Promise<RecentProject[]> => {
      const fichas = leerIndice();
      return fichas
        .slice()
        .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))
        .map(({ fichero: _fichero, ...resto }) => resto);
    },

    projectsCreate: async (_carpeta: string, nombre: string, contenido: string): Promise<string> => {
      const fichero = nuevoFichero(nombre, leerIndice().map((f) => f.fichero));
      await escribir(fichero, contenido);
      apunta({ fichero, path: rutaDe(fichero), name: nombre });
      return rutaDe(fichero);
    },

    /*
      Guardar un proyecto que todavía no es un fichero.

      El pintor llama aquí siempre que no hay ruta -o sea, «Proyecto en blanco»
      y luego Guardar, y también Guardar como-, y hasta ahora se rechazaba: el
      canal es del montón `dialog:`, que en Android es el SAF. O sea que se
      podía trabajar una hora sobre un proyecto en blanco y no había manera de
      guardarlo.

      Sin diálogo del sistema no se le puede pedir al usuario dónde ni con qué
      nombre, así que se usa el que trae sugerido -el nombre del proyecto, que
      él mismo eligió o que la pantalla de inicio propuso- y se guarda en la
      única carpeta que hay. No se pisa nada: si ya había uno así, lleva un
      número detrás. El nombre se cambia luego desde la barra de título, que es
      `projectsRename` y sí existe aquí.
    */
    saveProjectAs: async (contenido: string, sugerido?: string): Promise<string> => {
      const base = (sugerido ?? 'Proyecto').replace(/\.scf$/i, '');
      const fichero = nuevoFichero(base, leerIndice().map((f) => f.fichero));
      await escribir(fichero, contenido);
      apunta({ fichero, path: rutaDe(fichero), name: base || 'Proyecto' });
      return rutaDe(fichero);
    },

    /*
      Abrir un .scf que está en el teléfono y no en la aplicación.

      El selector del sistema entrega el contenido y nada más - ni ruta ni
      permiso que dure más que la elección -, así que el proyecto se copia
      dentro de la aplicación y a partir de ahí es uno más: sale en la lista de
      recientes, se guarda con Ctrl+S y sobrevive a cerrarla. Eso es lo que un
      WebView puede prometer de verdad; decir que se está editando el fichero de
      fuera sería mentira, porque el siguiente guardado no podría tocarlo.

      Los medios que nombre serán los de *aquel* aparato, así que al abrirlo
      saldrán como perdidos. Es la verdad, y es la misma que da el escritorio
      cuando el disco donde estaban no está puesto.
    */
    openProject: async (): Promise<{ path: string; contents: string } | null> => {
      const fichero = await elegirFichero('.scf,application/json');
      if (!fichero) return null;
      const contenido = await fichero.text();
      const nombre = fichero.name.replace(/\.scf$/i, '') || 'Proyecto';
      const destino = nuevoFichero(nombre, leerIndice().map((f) => f.fichero));
      await escribir(destino, contenido);
      apunta({ fichero: destino, path: rutaDe(destino), name: nombre });
      return { path: rutaDe(destino), contents: contenido };
    },

    projectsSave: async (ruta: string, contenido: string): Promise<string> => {
      const fichero = ficheroDe(ruta) || nuevoFichero('Proyecto', leerIndice().map((f) => f.fichero));
      await escribir(fichero, contenido);
      const ficha = leerIndice().find((f) => f.fichero === fichero);
      apunta({ fichero, path: rutaDe(fichero), name: ficha?.name ?? 'Proyecto' });
      return rutaDe(fichero);
    },

    projectsOpenRecent: async (ruta: string): Promise<{ path: string; contents: string } | null> => {
      const fichero = ficheroDe(ruta);
      const contenido = await leer(fichero);
      if (contenido === null) {
        // El índice decía que estaba y no está: que la lista lo refleje en
        // vez de ofrecer para siempre algo que no se puede abrir.
        escribirIndice(leerIndice().map((f) => (f.fichero === fichero ? { ...f, exists: false } : f)));
        return null;
      }
      // Leer un proyecto no es abrirlo: el escritorio tampoco toca la lista
      // aquí, y el pintor apunta el reciente él mismo (`projectsRecord`) en
      // cuanto el documento está en pantalla. Bumpear la fecha aquí hacía que
      // cualquier cosa que lea los proyectos -el barrido de copias, sin ir más
      // lejos- reordenara la pantalla de inicio sin que nadie abriera nada.
      return { path: ruta, contents: contenido };
    },

    projectsForget: async (ruta: string): Promise<void> => {
      const fichero = ficheroDe(ruta);
      escribirIndice(leerIndice().filter((f) => f.fichero !== fichero));
      await borrar(fichero);
    },

    projectsRename: async (ruta: string, nombre: string): Promise<{ path: string; name: string }> => {
      const fichero = ficheroDe(ruta);
      escribirIndice(leerIndice().map((f) => (f.fichero === fichero ? { ...f, name: nombre } : f)));
      return { path: ruta, name: nombre };
    },

    projectsRecord: async (entrada: RecentProjectInput): Promise<void> => {
      const fichero = ficheroDe(entrada.path);
      if (!fichero) return;
      apunta({ ...entrada, fichero, path: entrada.path, lastOpened: ahora() });
    },

    // Copias de seguridad: el escritorio guarda una cada pocos minutos en una
    // subcarpeta. Aquí todavía no, y devolver una lista vacía es la verdad.
    projectsBackups: async (): Promise<ProjectBackup[]> => [],
    projectsBackupRead: async (): Promise<string | null> => null,

    projectsRecoveryWrite: async (instantanea: { name: string; path: string | null; contents: string }): Promise<void> => {
      try {
        globalThis.localStorage?.setItem(RECUPERACION, JSON.stringify({ ...instantanea, savedAt: ahora() }));
      } catch {
        /* Un proyecto grande puede no caber; el trabajo guardado sí está. */
      }
    },
    projectsRecoveryRead: async (): Promise<ProjectRecovery | null> => {
      try {
        const crudo = globalThis.localStorage?.getItem(RECUPERACION);
        return crudo ? (JSON.parse(crudo) as ProjectRecovery) : null;
      } catch {
        return null;
      }
    },
    projectsRecoveryClear: async (): Promise<void> => {
      globalThis.localStorage?.removeItem(RECUPERACION);
    },
  };
}
