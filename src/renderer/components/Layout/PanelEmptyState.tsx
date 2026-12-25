import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

/**
 * What a panel says when it has nothing to show: a picture of what belongs
 * there, a line saying so, and one saying how to fill it - centred in the
 * room it has, so a big window on a second screen does not read as broken.
 * Apple's guidance for an empty view is the same three things.
 */
export function PanelEmptyState({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  children?: ReactNode;
}): JSX.Element {
  /*
    Centrado cuando cabe, y alcanzable cuando no.

    Era una caja centrada a secas. Centrar lo que no cabe reparte lo que sobra
    por arriba Y por abajo, y con el desbordamiento escondido lo de abajo no
    hay manera de alcanzarlo: en la ficha de subtítulos de un teléfono -icono,
    título, dos líneas de explicación y tres botones, unos 300 px en un panel
    de 300- el tercer botón, «Pista de subtítulos nueva», quedaba fuera. Lo
    encontró el recorrido con el dedo en cuanto el carril de la biblioteca se
    puso cruzado y se llevó 45 px de alto.

    Así que el que se desplaza es el de fuera y el de dentro mide `min-h-full`:
    con sitio de sobra sigue centrado, y sin él crece hacia abajo y se
    desplaza, sin perder nada por arriba.
  */
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="flex min-h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <span aria-hidden className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-panel-700 bg-panel-800 text-slate-400">
        <Icon size={18} />
      </span>
      <p className="text-sm font-semibold text-slate-200">{title}</p>
      <p className="max-w-[300px] text-xs text-slate-400">{hint}</p>
      {children}
    </div>
    </div>
  );
}

export default PanelEmptyState;
