import { useEffect, useRef } from 'react';
import type { MediaAsset } from '@shared/types';
import { useMediaStore } from '@renderer/store/useMediaStore';
import { useProjectStore } from '@renderer/store/useProjectStore';
import { Filmstrip, parsePeaksFile, parseThumbsFile } from './clipContent';
import { hasNativeBridge } from './importMedia';
import { tiraEnPagina } from './pageClipContent';

/**
 * Whether the main process makes waveforms and filmstrips (it does under Electron).
 *
 * The native check is not decoration. The Android bridge is a Proxy, so every
 * member of it is a function - `typeof window.filmora.contentPeaks` answered
 * 'function' there too, and both calls were then rejected. What that cost was
 * a timeline of flat coloured blocks: no picture of what is in a clip, no wave
 * to show where someone speaks. The page makes both itself now.
 */
export const mainMakesClipContent = (): boolean =>
  hasNativeBridge() && typeof window.filmora?.contentPeaks === 'function';

async function readArrayBuffer(url: string): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(url);
    return response.ok ? await response.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/**
 * Ask the main process for every file's waveform and filmstrip, once each.
 *
 * Nothing waits on these: the timeline draws a clip in its colour until its
 * pictures arrive, and a file already measured in an earlier session comes
 * straight from the disk cache. Keyed by the asset's URI, which is what clips
 * point at; a relinked file has a new URI and so is asked for again.
 */
export function useClipContent(): void {
  const assets = useProjectStore((state) => state.assets);
  const requested = useRef(new Set<string>());

  useEffect(() => {
    // En la página no hace falta `sourcePath`: se mide el propio `uri`, que es
    // lo que el corte ya está reproduciendo.
    if (!mainMakesClipContent()) {
      for (const asset of assets.filter((a) => !a.missing && a.uri && !requested.current.has(a.uri))) {
        requested.current.add(asset.uri);
        const { uri } = asset;
        const seconds = asset.durationSeconds ?? 0;
        // La onda NO se mide aquí: donde no hay proceso principal ya la saca la
        // reproducción del mismo buffer que descomprime de todas formas
        // (useAudioPlayback, `peaksHere`). Medirla otra vez era descomprimir
        // cada sonido dos veces, que es justo lo que ese camino evita.
        if (asset.kind !== 'audio') {
          void tiraEnPagina(uri, asset.kind === 'image' ? 'image' : 'video', seconds)
            .then((index) => {
              if (index) {
                useMediaStore.getState().setFilmstrip(uri, new Filmstrip(index, () => useMediaStore.getState().contentChanged()));
              }
            })
            .catch(() => undefined);
        }
      }
      return;
    }

    const wanted = (asset: MediaAsset): boolean => !asset.missing && Boolean(asset.sourcePath) && !requested.current.has(asset.uri);

    for (const asset of assets.filter(wanted)) {
      requested.current.add(asset.uri);
      const path = asset.sourcePath as string;
      const seconds = asset.durationSeconds ?? 0;

      if (asset.kind !== 'image') {
        void window.filmora.contentPeaks?.(path, seconds)
          .then(async (url) => {
            const buffer = url ? await readArrayBuffer(url) : null;
            const peaks = buffer ? parsePeaksFile(buffer) : null;
            if (peaks) useMediaStore.getState().setWaveform(asset.uri, peaks);
          })
          .catch(() => undefined);
      }
      if (asset.kind !== 'audio') {
        // The keyframes' filmstrip first, in a second or two; every frame's after, in its place.
        let full = false;
        const show = (quick: boolean) => async (url: string | null): Promise<void> => {
          const buffer = url ? await readArrayBuffer(url) : null;
          const index = buffer ? parseThumbsFile(buffer) : null;
          if (!index || (quick && full)) return;
          if (!quick) full = true;
          useMediaStore.getState().setFilmstrip(asset.uri, new Filmstrip(index, () => useMediaStore.getState().contentChanged()));
        };
        const kind = asset.kind === 'image' ? 'image' : 'video';
        if (kind === 'video') void window.filmora.contentThumbs?.(path, kind, seconds, true).then(show(true)).catch(() => undefined);
        void window.filmora.contentThumbs?.(path, kind, seconds).then(show(false)).catch(() => undefined);
      }
    }
  }, [assets]);
}
