import { exportarEnLaPagina } from './exportar';
import { menuEnLaPagina } from './menu';
import { proyectosEnLaPagina } from './proyectos';
import { REPARTO, type Forma, type Monton } from './reparto.generated';

/**
 * El puente del pintor cuando no hay Electron debajo.
 *
 * En el escritorio, `window.filmora` lo pone el preload y cada método cruza a
 * un `ipcMain`. En Android no hay preload ni proceso principal, así que aquí se
 * fabrica un `FilmoraApi` entero con un Proxy, y cada miembro se comporta según
 * el montón en que cayó al contar los 166 canales (src/android/reparto.generated.ts):
 *
 *   nucleo - se contesta aquí mismo, con lo que el navegador ya sabe hacer.
 *   nativo - hace falta y todavía no existe: se rechaza, y queda apuntado.
 *   apagar - la Fase 1 no lo promete: se rechaza, y queda apuntado aparte.
 *
 * Y además según su **forma**, que es tan importante como el montón: un miembro
 * que en el preload es `ipcRenderer.send` devuelve `undefined`, no una promesa.
 * Devolverle al pintor una promesa rechazada donde esperaba `undefined` no lo
 * degrada: lo rompe. El primer arranque reventó por ahí, en `menuState` y en
 * `setWindowFullScreen`, y por eso el reparto sale ahora del propio preload
 * (tools/android-port/reparto-api.mjs) en vez de adivinarse desde las claves.
 *
 * El Proxy no es pereza, es el instrumento: `FilmoraApi` tiene 168 miembros, y
 * escribirlos a mano sería escribir 168 veces la misma suposición sobre cuáles
 * hacen falta. Así el editor arranca y **él mismo dice** a cuáles llama, en qué
 * orden y cuántas veces. Eso es un dato; una lista escrita a mano no lo es.
 */

export interface LlamadaAlPuente {
  /** El miembro de FilmoraApi que se pidió. */
  nombre: string;
  /** En qué montón cayó, o 'ninguno' si ni siquiera está en el inventario. */
  monton: Monton | 'ninguno';
  /** Milisegundos desde que se instaló el puente. */
  cuando: number;
  /** Qué hizo el puente. `callada` es la de un aviso de ida, que no espera nada. */
  respuesta: 'contestada' | 'rechazada' | 'suscripcion' | 'callada';
}

const llamadas: LlamadaAlPuente[] = [];
const desde = performance.now();

/** Lo que se contesta cuando algo todavía no existe en Android. */
export class NoDisponibleEnAndroid extends Error {
  constructor(
    readonly miembro: string,
    readonly monton: Monton | 'ninguno',
  ) {
    super(
      monton === 'apagar'
        ? `«${miembro}» está apagado en Android: la Fase 1 no lo entrega.`
        : `«${miembro}» necesita código nativo que todavía no está escrito.`,
    );
    this.name = 'NoDisponibleEnAndroid';
  }
}

/**
 * La forma de un miembro. Sale del preload para los 150 que éste implementa; de
 * los 16 restantes - que el preload no tiene - se deduce por el nombre, porque
 * equivocarse aquí es romper la aplicación: un `onAlgo(h)` que devuelve una
 * promesa en vez de la función de cancelar revienta al montar el componente.
 */
function formaDe(nombre: string): Forma {
  const entrada = REPARTO[nombre];
  if (entrada) return entrada[1];
  return /^on[A-Z]/.test(nombre) ? 'on' : 'invoke';
}

/** Lo que se puede contestar aquí dentro, sin proceso principal ni permisos. */
function nucleo(): Record<string, unknown> {
  // La carpeta privada de la app: en el navegador, lo que haya. Es deliberado
  // que sea poco - cada cosa que se añada aquí hay que poder defenderla como
  // «esto es lo mismo que hace el escritorio», no como «esto calla el error».
  const guardado = (clave: string): string | null => {
    try {
      return globalThis.localStorage?.getItem(clave) ?? null;
    } catch {
      return null;
    }
  };
  const guardar = (clave: string, valor: string): void => {
    try {
      globalThis.localStorage?.setItem(clave, valor);
    } catch {
      /* Sin almacenamiento: se pierde, y no pasa nada que importe. */
    }
  };

  return {
    // Guardar y abrir proyectos, sobre el almacenamiento privado del WebView.
    ...proyectosEnLaPagina(),

    // Exportar: WebCodecs comprime y las cajas del MP4 se escriben aquí.
    ...exportarEnLaPagina(),

    // El menú de la aplicación, que es de donde el buscador de órdenes saca
    // todo lo que sabe. Sin esto salía vacío.
    ...menuEnLaPagina(),

    // El registro: en el escritorio va a un fichero de la carpeta de la app;
    // aquí a la consola, que es donde se lee un WebView por cable.
    logWrite: async (nivel: string, mensaje: string) => {
      console.log(`[scf:${nivel}]`, mensaje);
    },
    logState: async () => ({ enabled: true, path: '(consola del WebView)', bytes: 0 }),
    logReport: async () => '',
    logOpen: async () => {},

    // La GPU: en Android no hay preferencia que elegir, se contesta lo que hay.
    // La forma de GpuReport, entera: { devices, preference, appliedPreference,
    // encoders }. Lo que había aquí era otra cosa -vendor, renderer, blocked- y
    // el diálogo de exportación hace `gpu?.devices.find(...)` en cuanto se
    // abre. Con `devices` sin definir eso es un TypeError durante el pintado,
    // y React se lleva por delante la aplicación entera: pantalla negra al
    // tocar Export. El teléfono no elige tarjeta ni codificador del sistema,
    // así que las dos listas van vacías a propósito.
    gpuReport: async () => ({
      devices: [] as unknown[],
      preference: 'default' as const,
      appliedPreference: 'default' as const,
      encoders: [] as unknown[],
    }),
    setGpuPreference: async () => {},

    // Plantillas: JSON en el almacenamiento de la página.
    templatesList: async () => JSON.parse(guardado('scf:templates') ?? '[]') as unknown[],
    templateRead: async (id: string) => JSON.parse(guardado(`scf:template:${id}`) ?? 'null') as unknown,
    templateSave: async (id: string, contenido: unknown) => {
      guardar(`scf:template:${id}`, JSON.stringify(contenido));
    },
    templateDelete: async () => {},

    // El armazón: sin ventana propia que mandar, estas no hacen nada y eso es
    // la respuesta correcta, no un apaño.
    documentState: async () => {},
    setAppearance: async () => {},
    windowFullScreen: async () => {},
    focusPanelWindow: async () => {},
    relaunch: async () => {},

    // El portapapeles del sistema, que el navegador sí tiene.
    clipboardWrite: async (texto: string) => {
      try {
        await navigator.clipboard?.writeText(texto);
      } catch {
        /* Sin permiso: no se copia. */
      }
    },
  };
}

/** Cada llamada que ha recibido el puente, en orden. */
export function llamadasAlPuente(): readonly LlamadaAlPuente[] {
  return llamadas;
}

/** El recuento: cuántas veces se pidió cada miembro y qué contestó el puente. */
export function resumenDelPuente(): {
  total: number;
  porMonton: Record<string, number>;
  miembros: Array<{ nombre: string; monton: string; veces: number; respuesta: string }>;
} {
  const porMonton: Record<string, number> = {};
  const porMiembro = new Map<string, { nombre: string; monton: string; veces: number; respuesta: string }>();
  for (const l of llamadas) {
    porMonton[l.monton] = (porMonton[l.monton] ?? 0) + 1;
    const ya = porMiembro.get(l.nombre);
    if (ya) ya.veces += 1;
    else porMiembro.set(l.nombre, { nombre: l.nombre, monton: l.monton, veces: 1, respuesta: l.respuesta });
  }
  return {
    total: llamadas.length,
    porMonton,
    miembros: [...porMiembro.values()].sort((a, b) => b.veces - a.veces),
  };
}

/**
 * Pone `window.filmora`. Hay que llamarla **antes** de que se importe nada del
 * pintor: algunos módulos leen el puente al cargarse, no al usarse.
 */
export function installAndroidBridge(): void {
  const real = nucleo();

  const apunta = (nombre: string, respuesta: LlamadaAlPuente['respuesta']): Monton | 'ninguno' => {
    const monton = REPARTO[nombre]?.[0] ?? 'ninguno';
    llamadas.push({ nombre, monton, cuando: Math.round(performance.now() - desde), respuesta });
    return monton;
  };

  const puente = new Proxy(
    {},
    {
      get(_destino, propiedad) {
        if (typeof propiedad !== 'string') return undefined;
        // El pintor pregunta `window.filmora?.algo` y también si el puente
        // mismo existe: nada de esto debe apuntarse como llamada.
        if (propiedad === 'then' || propiedad === 'toJSON') return undefined;

        // La pregunta que decide el camino del pintor en 28 sitios: detrás de
        // este puente no hay proceso principal, y decir otra cosa haría que
        // cada uno de ellos intentara lo que aquí no se puede hacer. Diciendo
        // la verdad, el pintor usa lo que el navegador sí tiene - el selector
        // de archivos en vez del diálogo del sistema - o esconde lo que no.
        if (propiedad === 'native') return false;

        /*
          Los otros dos miembros que no son funciones.

          El Proxy fabrica una función para todo lo que no conoce, y una
          función es cierta: `window.filmora.automated` daba verdadero, y el
          recorrido de bienvenida -que es lo primero que ve quien abre esto por
          primera vez- no apareció nunca en el teléfono. No estaba apagado a
          propósito; es que preguntarlo respondía que sí.

          Automatizado sólo cuando se pide por la dirección, que es como las
          baterías abren la página: un teléfono de verdad nunca lleva eso, y
          así las pruebas no se encuentran el recorrido por encima de todo.
        */
        if (propiedad === 'automated') {
          try {
            return new URLSearchParams(globalThis.location?.search ?? '').get('automatizado') === '1';
          } catch {
            return false;
          }
        }
        if (propiedad === 'systemReducedMotion') return false;

        // Pero sí hay dónde guardar un proyecto, y eso es una pregunta
        // aparte: ver canStoreProjects en el pintor.
        if (propiedad === 'projectsInPage') return true;
        if (propiedad === 'exportInPage') return true;

        const deNucleo = real[propiedad];
        if (typeof deNucleo === 'function') {
          return (...args: unknown[]) => {
            apunta(propiedad, 'contestada');
            return (deNucleo as (...a: unknown[]) => unknown)(...args);
          };
        }

        switch (formaDe(propiedad)) {
          case 'on':
            // Devuelve lo que devuelve el preload: la función de cancelar. El
            // aviso no llegará nunca, que es lo correcto - nada lo produce.
            return () => {
              apunta(propiedad, 'suscripcion');
              return () => {};
            };
          case 'send':
            // Un aviso de ida. El preload no devuelve nada y nadie lo espera,
            // así que aquí tampoco: queda apuntado y se acabó.
            return (..._args: unknown[]) => {
              apunta(propiedad, 'callada');
            };
          default:
            return (..._args: unknown[]) => {
              const monton = apunta(propiedad, 'rechazada');
              return Promise.reject(new NoDisponibleEnAndroid(propiedad, monton));
            };
        }
      },
      has: () => true,
    },
  );

  Object.assign(globalThis as Record<string, unknown>, { filmora: puente });
  // Para que la prueba lea desde fuera lo que el arranque tocó de verdad.
  Object.assign(globalThis as Record<string, unknown>, {
    __scfPuente: { llamadas: llamadasAlPuente, resumen: resumenDelPuente },
  });
}
