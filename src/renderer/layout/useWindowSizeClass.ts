import { windowSizeClass, type WindowSizeClass } from './layoutSizes';
import { useViewportSize } from './useViewportSize';

/**
 * Which of Android's three size classes this window is in, kept up to date.
 *
 * App.tsx watches the window itself because it needs the pixels; anything that
 * only needs to know "is there room" asks this instead of growing its own
 * listener. Before the window is measured it answers `expanded`, so nothing
 * folds on the first paint and then unfolds.
 */
export function useWindowSizeClass(): WindowSizeClass {
  const { width, height } = useViewportSize();
  return width === 0 ? 'expanded' : windowSizeClass(width, height);
}
