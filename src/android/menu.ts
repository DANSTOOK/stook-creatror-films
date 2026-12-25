import { t } from '@renderer/i18n';
import { invokeMenuCommand } from '@renderer/menuCommand';
import type { AppMenuEntry } from '@shared/types/ipc';

/**
 * El menú de la aplicación, hecho en la página.
 *
 * En el escritorio esto lo contesta el proceso principal: el menú de Electron,
 * serializado tal cual está, con lo que esté encendido o apagado en ese momento
 * (main/appMenu.ts). En Android no hay menú de Electron ni proceso principal, y
 * el canal `app:menu-model` está clasificado como *núcleo* -se contesta aquí-,
 * pero no lo contestaba nadie.
 *
 * Lo que costaba: **el buscador de órdenes salía vacío**. El buscador se llena
 * aplanando justo este modelo, y en el teléfono es la forma principal de llegar
 * a casi todo, porque allí no hay barra de menú ni botón del logo: lo que no
 * está en los tres puntos o en una de las tres fichas sólo se alcanza
 * escribiéndolo.
 *
 * Qué lleva: las órdenes que el pintor sabe atender sin código nativo, con el
 * mismo `id` con el que las reparte (`scf:menu-command`). Nada de lo que vive en
 * el proceso principal -el registro, el diagnóstico, los atajos en su ventana- y
 * nada de lo que esta fase no entrega, como las voces o los subtítulos
 * automáticos: ofrecer una orden que sólo sabe fallar es peor que no ofrecerla.
 *
 * Sin aceleradores a propósito: en un teléfono no hay teclado que los toque, y
 * el buscador los pinta al lado de cada línea.
 */

type Linea = [id: string, clave: string];

const ARCHIVO: Linea[] = [
  ['new', 'menu.new'],
  ['open', 'menu.open'],
  ['save', 'menu.save'],
  ['saveAs', 'menu.saveAs'],
  ['import', 'menu.import'],
  ['export', 'menu.export'],
  ['saveTemplate', 'menu.saveTemplate'],
  ['projectSettings', 'menu.projectSettings'],
  ['home', 'menu.home'],
];

const EDICION: Linea[] = [
  ['undo', 'menu.undo'],
  ['redo', 'menu.redo'],
  ['cut', 'menu.cut'],
  ['copy', 'menu.copy'],
  ['paste', 'menu.paste'],
];

const LINEA: Linea[] = [
  ['detachAudio', 'menu.detachAudio'],
  ['addTitle', 'menu.addTitle'],
  ['addLowerThird', 'menu.addLowerThird'],
  ['addCredits', 'menu.addCredits'],
  ['addTransition', 'menu.addTransition'],
];

const VISTA: Linea[] = [
  ['toggleMedia', 'menu.showMedia'],
  ['toggleInspector', 'menu.showInspector'],
  ['toggleTimeline', 'menu.showTimeline'],
  ['mixer', 'menu.mixer'],
  ['keyframes', 'menu.keyframes'],
  ['fullscreenViewer', 'menu.fullscreenViewer'],
  ['resetLayout', 'menu.resetLayout'],
  ['commandPalette', 'menu.commandPalette'],
];

const AYUDA: Linea[] = [
  ['preferences', 'menu.preferences'],
  ['fontLicenses', 'menu.fontLicenses'],
];

const lineas = (lista: Linea[]): AppMenuEntry[] =>
  lista.map(([id, clave]) => ({ id, label: t(clave as 'menu.new'), type: 'normal' as const, enabled: true }));

const grupo = (clave: string, lista: Linea[]): AppMenuEntry => ({
  label: t(clave as 'menu.file'),
  type: 'submenu' as const,
  enabled: true,
  submenu: lineas(lista),
});

/** Los miembros de `FilmoraApi` que esto contesta. */
export function menuEnLaPagina(): Record<string, unknown> {
  return {
    /*
      Y atenderlas, que es la otra mitad.

      En el escritorio el buscador no ejecuta nada: le pide al proceso principal
      que pulse esa línea del menú (`appMenuInvoke`), y el click del menú manda
      la orden de vuelta al pintor. Aquí no hay menú que pulsar, así que la orden
      se reparte directamente por donde ya se reparten las de los botones de la
      página. Sin esto el buscador salía lleno y no hacía nada: 29 órdenes, y el
      mezclador no se abría.

      Es un aviso de ida (`send`), como en el preload: no devuelve nada.
    */
    /*
      Cortar, copiar y pegar mientras se escribe en un campo.

      El pintor reparte estas tres por dos caminos: si hay un campo con el foco
      se las pasa al proceso principal, que es quien sabe hablar con el campo de
      texto; si no, son los cortes de la línea de tiempo. El segundo camino ya
      funcionaba aquí y el primero se perdía en silencio.

      `execCommand` está desaconsejado y aun así es lo que hay: el portapapeles
      moderno es asíncrono y pide permiso, y pegar desde él no se puede meter en
      el sitio del cursor sin reescribir el campo. En un teléfono esto es además
      el camino de repuesto: el menú del propio Android, el que sale al mantener
      el dedo sobre el texto, sigue siendo el que se usa de verdad.
    */
    editText: (operacion: unknown): void => {
      if (operacion !== 'cut' && operacion !== 'copy' && operacion !== 'paste') return;
      try {
        document.execCommand(operacion);
      } catch {
        /* Sin portapapeles: el menú del sistema sigue estando. */
      }
    },

    appMenuInvoke: (id: unknown): void => {
      if (typeof id === 'string') invokeMenuCommand(id as Parameters<typeof invokeMenuCommand>[0]);
    },

    appMenuModel: async (): Promise<AppMenuEntry[]> => [
      grupo('menu.file', ARCHIVO),
      grupo('menu.edit', EDICION),
      grupo('menu.timeline', LINEA),
      grupo('menu.view', VISTA),
      grupo('menu.help', AYUDA),
    ],
  };
}
