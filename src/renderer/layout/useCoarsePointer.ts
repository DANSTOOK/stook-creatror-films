import { useEffect, useState } from 'react';

import { coarsePointer } from './pointerTargets';

/**
 * Whether the thing pointing at the screen is blunt, kept up to date.
 *
 * `coarsePointer()` is enough where the answer is wanted at the moment of a
 * gesture - the timeline asks it inside its own pointer handlers. Something
 * that DRAWS differently for a finger needs it at render time instead, and
 * needs to be told when it changes: a tablet with a keyboard folded away
 * goes from fine to coarse without the window ever resizing, and the grips
 * drawn for a mouse would stay mouse-sized until something else re-rendered.
 */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(coarsePointer);

  useEffect(() => {
    let query: MediaQueryList;
    try {
      query = window.matchMedia('(pointer: coarse)');
    } catch {
      return undefined;
    }
    const tell = (): void => setCoarse(query.matches);
    tell();
    query.addEventListener('change', tell);
    return () => query.removeEventListener('change', tell);
  }, []);

  return coarse;
}
