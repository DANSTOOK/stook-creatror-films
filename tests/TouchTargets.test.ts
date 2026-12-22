import { describe, expect, it } from 'vitest';
import { TOUCH_GAP_PX, TOUCH_RADIUS_PX, TOUCH_TARGET_PX, edgeGrabPx, pointGrabPx } from '@renderer/layout/pointerTargets';
import { EXPANDED_WINDOW_PX, MEDIUM_WINDOW_PX, PHONE_TIMELINE_MIN_PX, PHONE_VIEWER_FLOOR_PX, PHONE_VIEWER_MIN_PX, PHONE_VIEWER_MIN_WIDTH_PX, PHONE_VIEWER_WIDTH_SHARE, TRACK_HEADER_COMPACT_PX, TRACK_HEADER_PX, panelPlan, phoneSideBySide, phoneViewerHeight, phoneViewerWidth, trackButtonsInHeader, trackHeaderWidth, windowSizeClass } from '@renderer/layout/layoutSizes';

describe('how big a thing has to be to be hit with a finger', () => {
  it('is the 48dp floor Google asks for, with its 8dp of space', () => {
    expect(TOUCH_TARGET_PX).toBe(48);
    expect(TOUCH_GAP_PX).toBe(8);
    expect(TOUCH_RADIUS_PX).toBe(24);
  });

  it('leaves a mouse exactly the precision it had', () => {
    expect(edgeGrabPx(6, false, 40)).toBe(6);
    expect(edgeGrabPx(5, false)).toBe(5);
    expect(pointGrabPx(6, false)).toBe(6);
  });

  it('gives a finger half a touch target on a clip with room to spare', () => {
    expect(edgeGrabPx(6, true, 600)).toBe(TOUCH_RADIUS_PX);
  });

  it('never takes more than a third of a clip, so its middle stays grabbable', () => {
    // 60px wide: 20px each edge leaves 20px of middle.
    expect(edgeGrabPx(6, true, 60)).toBe(20);
    const span = 60;
    const grab = edgeGrabPx(6, true, span);
    expect(span - grab * 2).toBeGreaterThan(0);
  });

  it('never gives a finger less than the mouse had, however short the clip', () => {
    expect(edgeGrabPx(6, true, 3)).toBe(6);
    expect(edgeGrabPx(6, true, 0)).toBe(TOUCH_RADIUS_PX);
  });

  it('caps nothing around a point, which has no middle to keep clear', () => {
    expect(pointGrabPx(6, true)).toBe(TOUCH_RADIUS_PX);
    expect(pointGrabPx(30, true)).toBe(30);
  });
});

describe('how much editor a window can hold', () => {
  it('uses the cuts Android publishes, not numbers of our own', () => {
    expect(MEDIUM_WINDOW_PX).toBe(600);
    expect(EXPANDED_WINDOW_PX).toBe(840);
  });

  it('reads a phone as compact, a small tablet as medium, a big one as expanded', () => {
    expect(windowSizeClass(360)).toBe('compact');
    expect(windowSizeClass(599)).toBe('compact');
    expect(windowSizeClass(600)).toBe('medium');
    expect(windowSizeClass(839)).toBe('medium');
    expect(windowSizeClass(840)).toBe('expanded');
    expect(windowSizeClass(1280)).toBe('expanded');
  });

  it('reads an unmeasured window as expanded, so nothing folds before it is known', () => {
    expect(windowSizeClass(0)).toBe('expanded');
    expect(windowSizeClass(-1)).toBe('expanded');
  });

  it('leaves every desktop window the editor it has now', () => {
    // The window's own minimum is 1024x640, well inside expanded.
    expect(panelPlan(1024)).toEqual({ onePanelAtATime: false });
  });

  it('holds one panel at a time on a phone, but not on a tablet', () => {
    // A tablet needs nothing from this: below 1280px the editor already folds
    // its side panels into drawers over the picture, which is what the medium
    // class asks for. Measured in the app at 700px - touch.mjs step 11.
    expect(panelPlan(700)).toEqual({ onePanelAtATime: false });
    expect(panelPlan(360)).toEqual({ onePanelAtATime: true });
  });
});

describe('the picture on a phone, with one panel under it', () => {
  it('takes a share of the height, not a fixed number of pixels', () => {
    // A tall phone upright: 40% of the workspace.
    expect(phoneViewerHeight(1000)).toBe(400);
    expect(phoneViewerHeight(800)).toBe(320);
  });

  it('never drops below a picture worth looking at, where there is room for one', () => {
    expect(phoneViewerHeight(800)).toBeGreaterThanOrEqual(PHONE_VIEWER_MIN_PX);
    expect(phoneViewerHeight(0)).toBe(PHONE_VIEWER_MIN_PX);
  });

  it('and never disappears, however short the window', () => {
    for (const height of [300, 384, 400]) {
      expect(phoneViewerHeight(height)).toBeGreaterThanOrEqual(PHONE_VIEWER_FLOOR_PX);
    }
  });

  it('leaves the panel under it the timeline minimum and the tab bar', () => {
    /*
     * A phone on its side: short. The picture gives way, not the timeline -
     * and this test used to say exactly that in a comment and then assert the
     * opposite, that the picture keeps its 210. At 420 px of workspace that
     * leaves the panel 210, of which the tab bar takes 48: 162 for a timeline
     * whose own minimum is 170. The other assertion was too weak to notice,
     * because subtracting the 210 back out made it ask for 8 px.
     *
     * What it should ask is the thing itself: whatever is left under the
     * picture is enough for a timeline and the tabs.
     */
    for (const space of [300, 384, 420, 520]) {
      const picture = phoneViewerHeight(space);
      expect(space - picture).toBeGreaterThanOrEqual(PHONE_TIMELINE_MIN_PX + TOUCH_TARGET_PX);
    }
  });

  it('gives the picture less than half the window, always', () => {
    for (const height of [420, 600, 740, 900, 1200]) {
      expect(phoneViewerHeight(height)).toBeLessThanOrEqual(Math.max(PHONE_VIEWER_MIN_PX, height / 2));
    }
  });
});

describe('which way the phone layout turns', () => {
  it('puts the picture beside the panel on a phone held sideways', () => {
    // The real device: 2340x1080 at a ratio of 3, which is what came back
    // from the APK.
    expect(phoneSideBySide(780, 360)).toBe(true);
    expect(phoneSideBySide(832, 384)).toBe(true);
  });

  it('leaves it above the panel upright, which is where it belongs', () => {
    expect(phoneSideBySide(360, 780)).toBe(false);
    expect(phoneSideBySide(390, 844)).toBe(false);
  });

  it('never turns a window that is not a phone', () => {
    // A desktop window dragged wide and short is still a desktop window as
    // long as it clears the compact height; past that it is a phone's shape
    // and gets a phone's layout, which is the point.
    expect(phoneSideBySide(1280, 800)).toBe(false);
    expect(phoneSideBySide(1920, 1080)).toBe(false);
    expect(phoneSideBySide(1000, 600)).toBe(false);
  });

  it('gives the picture a little over half the width, and the panel the rest', () => {
    expect(PHONE_VIEWER_WIDTH_SHARE).toBeGreaterThan(0.5);
    expect(PHONE_VIEWER_WIDTH_SHARE).toBeLessThan(0.65);
    const picture = phoneViewerWidth(760);
    expect(picture).toBe(426);
    // What is left is a panel wide enough for a timeline worth reading: more
    // than the track headers and a few seconds of ruler.
    expect(760 - picture).toBeGreaterThan(TRACK_HEADER_COMPACT_PX * 2);
  });

  it('beats stacking by a wide margin on the device that complained', () => {
    // Sideways the window is 360 tall. Stacked, the picture got what was left
    // after the title bar, its own header, the transport and the tabs - about
    // 120 px for the whole viewer, so some 44 of actual picture. Beside the
    // panel it gets the full height instead.
    const stacked = phoneViewerHeight(360 - 44 - 48);
    expect(stacked).toBeLessThan(140);
    expect(phoneViewerWidth(760)).toBeGreaterThan(stacked * 3);
  });

  /*
    Y lo que el 56 % no sabía: qué forma tiene el vídeo.

    Medido en el teléfono de lado, con un proyecto 9:16: el visor se quedaba
    437 px de los 780, y la imagen dentro medía 186. Los otros 250 eran negro,
    mientras el panel de al lado tenía 322 y las seis pestañas del Inspector
    no cabían. El reparto no puede ser el mismo para un vídeo vertical que
    para uno apaisado.
  */
  it('un vídeo vertical no se queda con un ancho que no usa', () => {
    const reparto = phoneViewerWidth(760);
    const vertical = phoneViewerWidth(760, 310, 9 / 16);
    const apaisado = phoneViewerWidth(760, 310, 16 / 9);
    expect(vertical).toBeLessThan(apaisado);
    // Lo que gana el panel frente al reparto de siempre: más de 100 px, que
    // es lo que separaba a las seis pestañas de caber de no caber.
    expect(reparto - vertical).toBeGreaterThan(100);
  });

  it('pero nunca por debajo de lo que la fila de transporte necesita', () => {
    // Un proyecto cuadrado, o más estrecho todavía, pide muy poco ancho; el
    // suelo es el reloj, los cuatro botones y el de pantalla completa.
    expect(phoneViewerWidth(760, 310, 0.1)).toBe(PHONE_VIEWER_MIN_WIDTH_PX);
    expect(phoneViewerWidth(760, 310, 1)).toBeGreaterThanOrEqual(PHONE_VIEWER_MIN_WIDTH_PX);
  });

  it('ni por encima del reparto de siempre', () => {
    // Un vídeo muy ancho pediría más de la mitad de la pantalla; no la tiene.
    expect(phoneViewerWidth(760, 310, 4)).toBe(phoneViewerWidth(760));
  });

  it('y en una ventana tan estrecha que el suelo no cabe, manda el reparto', () => {
    // 400 px de ancho: el 56 % son 224, menos que el suelo de 320. Darle el
    // suelo dejaría al panel 80 px, que no es un panel.
    const estrecha = phoneViewerWidth(400, 310, 0.5);
    expect(estrecha).toBe(Math.round(400 * PHONE_VIEWER_WIDTH_SHARE));
  });

  it('sin proyecto todavía, contesta lo que contestaba antes', () => {
    expect(phoneViewerWidth(760, 310, 0)).toBe(426);
    expect(phoneViewerWidth(760, 0, 16 / 9)).toBe(426);
  });
});

describe('the track headers', () => {
  it('keep their width wherever the four buttons fit beside the name', () => {
    expect(trackHeaderWidth('expanded')).toBe(TRACK_HEADER_PX);
    expect(trackHeaderWidth('medium')).toBe(TRACK_HEADER_PX);
    expect(trackButtonsInHeader('expanded')).toBe(true);
    expect(trackButtonsInHeader('medium')).toBe(true);
  });

  it('hand the buttons to the track menu on a phone, and narrow to suit', () => {
    expect(trackButtonsInHeader('compact')).toBe(false);
    expect(trackHeaderWidth('compact')).toBe(TRACK_HEADER_COMPACT_PX);
    // Barely over a quarter of the narrowest phone this class covers, where
    // the full header was 43% of it.
    expect(TRACK_HEADER_COMPACT_PX / 390).toBeLessThan(0.28);
  });
});
