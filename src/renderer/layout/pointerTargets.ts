/**
 * How big a thing has to be to be hit with a finger.
 *
 * Google's accessibility guidance is a floor of 48x48 dp with 8 dp between
 * targets, and it says the part you can hit may be bigger than the part you
 * can see: "Touch targets extend beyond the visual bounds of an element: An
 * element like an icon may appear to be 24x24dp but the padding surrounding it
 * comprises the full 48x48dp touch target."
 *
 * That is exactly the escape this editor needs. A clip's trim handle is drawn
 * 6 px wide because a wider one would be a stripe down the timeline; under a
 * finger 6 px is nothing. So the DRAWING stays as it is and only the grab zone
 * grows, and only for a coarse pointer - a mouse keeps the precision it has,
 * because a mouse that grabbed the edge from 24 px away could never grab the
 * middle of a short clip.
 *
 * Pure except `coarsePointer`, which asks the window and answers false where
 * there is nothing to ask.
 */

/** The floor, in CSS pixels, which are dp at the default density. */
export const TOUCH_TARGET_PX = 48;

/** The space Google asks for between two of them. */
export const TOUCH_GAP_PX = 8;

/** Half a target: how far from the centre of a thing a finger may land. */
export const TOUCH_RADIUS_PX = TOUCH_TARGET_PX / 2;

/**
 * Whether the thing pointing at the screen is blunt - a finger or a stylus
 * rather than a mouse. A touch laptop reports coarse while a finger is on it
 * and fine when the mouse moves, so this is asked at the moment of the
 * gesture, not once at startup.
 */
export function coarsePointer(): boolean {
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

/**
 * How far from an edge a grab still counts.
 *
 * `basePx` is what a mouse gets. A finger gets half a touch target - but never
 * more than a third of the thing itself, so that the middle of a short clip
 * stays reachable: two edges at a third each leave a third in the middle,
 * which is the smallest share that can still be grabbed at all.
 */
export function edgeGrabPx(basePx: number, coarse: boolean, spanPx = Number.POSITIVE_INFINITY): number {
  if (!coarse) return basePx;
  const room = spanPx > 0 && Number.isFinite(spanPx) ? spanPx / 3 : Number.POSITIVE_INFINITY;
  return Math.max(basePx, Math.min(TOUCH_RADIUS_PX, room));
}

/**
 * How far from a point - a marker, a keyframe - a tap still counts. There is
 * no span to share here: a point has no middle to keep clear.
 */
export function pointGrabPx(basePx: number, coarse: boolean): number {
  return coarse ? Math.max(basePx, TOUCH_RADIUS_PX) : basePx;
}

/**
 * How far from a grip on a box - a corner or an edge of the transform gizmo -
 * a finger may land.
 *
 * Unlike a marker on the timeline, these come in a ring of nine, and two
 * grips that overlap are worse than two that are small: SVG gives the press
 * to whichever was painted last, so the one painted first silently stops
 * answering. `neighbourPx` is the distance to the nearest other grip, and no
 * zone reaches more than halfway there - which is the point where the two
 * meet and neither has swallowed the other.
 */
export function gripGrabPx(basePx: number, coarse: boolean, neighbourPx: number): number {
  if (!coarse) return basePx;
  const room = neighbourPx > 0 && Number.isFinite(neighbourPx) ? neighbourPx / 2 : Number.POSITIVE_INFINITY;
  return Math.max(basePx, Math.min(TOUCH_RADIUS_PX, room));
}
