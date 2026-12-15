import { create } from 'zustand';
import type { StreamSettings, StreamStatus } from '@shared/types/ipc';
import {
  TRANSITION_DEFAULT_MS,
  TRANSITION_MAX_MS,
  TRANSITION_MIN_MS,
  makeScene,
  makeSource,
  type LiveScene,
  type LiveSource,
  type Placement,
  type Rect,
  type SourceKind,
  type TransitionKind,
} from './model';

/**
 * What the Live workspace holds: the scenes, which one is on, where it is
 * being sent and how it is going.
 *
 * Kept apart from the project store on purpose. A stream is not an edit: it
 * has no undo, nothing about it belongs in a .scf file, and a scene list that
 * joined the project's history would put "switched scene" between two cuts in
 * the undo stack. What it does keep is the settings, in this computer's own
 * storage, because typing a stream key twice is a thing people hate.
 */

const SETTINGS_KEY = 'scf.live.settings.v1';
const SCENES_KEY = 'scf.live.scenes.v1';
const LOOK_KEY = 'scf.live.look.v1';
/**
 * Writing is put off this long.
 *
 * Dragging a volume slider or a source around the programme calls into this
 * store on every pointer move; writing the whole scene list to localStorage
 * on each one is a synchronous disk write per frame, which shows as a stutter
 * in the very preview being dragged. Nothing is lost by writing a moment
 * later - and closing the workspace flushes it.
 */
const SAVE_AFTER_MS = 400;

export interface LiveState {
  scenes: LiveScene[];
  activeId: string;
  settings: Omit<StreamSettings, 'key'>;
  /** The key is held apart and never written to disk. */
  key: string;
  status: StreamStatus;
  /** The encoder ffmpeg chose, once it is live. */
  encoder: string;
  /** How scenes give way to each other, and how long the fade lasts. */
  transition: TransitionKind;
  transitionMs: number;
  addScene(name: string): void;
  removeScene(id: string): void;
  renameScene(id: string, name: string): void;
  show(id: string): void;
  addSource(kind: SourceKind, over?: Partial<LiveSource>): void;
  updateSource(id: string, change: Partial<LiveSource>): void;
  removeSource(id: string): void;
  place(id: string, placement: Placement): void;
  /** A picture dragged or resized in the programme: its own box from now on. */
  drag(id: string, rect: Rect): void;
  setTransition(kind: TransitionKind, ms?: number): void;
  /** Everything still waiting to be written, written now. */
  flush(): void;
  setSettings(change: Partial<Omit<StreamSettings, 'key'>>): void;
  setKey(key: string): void;
  setStatus(status: StreamStatus): void;
  setEncoder(encoder: string): void;
}

const DEFAULT_SETTINGS: Omit<StreamSettings, 'key'> = {
  url: 'rtmp://',
  width: 1280,
  height: 720,
  fps: 30,
  // 4500 kbps at 720p30 is inside what every service takes and what a home
  // uplink carries; it is also what Twitch recommends for this size.
  videoKbps: 4500,
  audioKbps: 160,
  encoder: 'auto',
};

function kept<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

function keep(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A session without storage still streams; it just forgets.
  }
}

function startingScenes(): LiveScene[] {
  const stored = (() => {
    try {
      const raw = window.localStorage.getItem(SCENES_KEY);
      const read = raw ? (JSON.parse(raw) as LiveScene[]) : null;
      return Array.isArray(read) && read.length > 0 ? read : null;
    } catch {
      return null;
    }
  })();
  if (stored) return stored;
  const first = makeScene('Cámara');
  first.sources = [makeSource('camera', { name: 'Cámara' }), makeSource('microphone', { name: 'Micrófono' })];
  const second = makeScene('Pantalla');
  second.sources = [makeSource('microphone', { name: 'Micrófono' })];
  return [first, second];
}

export const useLiveStore = create<LiveState>((set, get) => {
  let pending = 0;
  const write = (): void => {
    pending = 0;
    keep(SCENES_KEY, get().scenes);
    keep(SETTINGS_KEY, get().settings);
  };
  const save = (now = false): void => {
    if (now) {
      if (pending) window.clearTimeout(pending);
      write();
      return;
    }
    if (pending) return;
    pending = window.setTimeout(write, SAVE_AFTER_MS);
  };
  const scenes = startingScenes();
  return {
    scenes,
    activeId: scenes[0].id,
    settings: kept(SETTINGS_KEY, DEFAULT_SETTINGS),
    key: '',
    ...kept(LOOK_KEY, { transition: 'fade' as TransitionKind, transitionMs: TRANSITION_DEFAULT_MS }),
    status: { live: false, seconds: 0, kbps: 0, frames: 0, dropped: 0 },
    encoder: '',

    addScene(name) {
      const scene = makeScene(name);
      set({ scenes: [...get().scenes, scene], activeId: scene.id });
      save();
    },
    removeScene(id) {
      const left = get().scenes.filter((scene) => scene.id !== id);
      // Never none: a stream with no scene has nothing to show.
      if (left.length === 0) return;
      set({ scenes: left, activeId: get().activeId === id ? left[0].id : get().activeId });
      save();
    },
    renameScene(id, name) {
      set({ scenes: get().scenes.map((scene) => (scene.id === id ? { ...scene, name } : scene)) });
      save();
    },
    show(id) {
      if (get().scenes.some((scene) => scene.id === id)) set({ activeId: id });
    },
    addSource(kind, over) {
      const source = makeSource(kind, over);
      set({ scenes: get().scenes.map((scene) => (scene.id === get().activeId ? { ...scene, sources: [...scene.sources, source] } : scene)) });
      save();
    },
    updateSource(id, change) {
      set({
        scenes: get().scenes.map((scene) => ({
          ...scene,
          sources: scene.sources.map((source) => (source.id === id ? { ...source, ...change } : source)),
        })),
      });
      save();
    },
    removeSource(id) {
      set({ scenes: get().scenes.map((scene) => ({ ...scene, sources: scene.sources.filter((source) => source.id !== id) })) });
      save();
    },
    place(id, placement) {
      // A named place wins back over a box the source was dragged to.
      get().updateSource(id, { placement, rect: undefined });
    },
    drag(id, rect) {
      get().updateSource(id, { rect });
    },
    setTransition(kind, ms) {
      const length = Math.max(TRANSITION_MIN_MS, Math.min(TRANSITION_MAX_MS, Math.round(ms ?? get().transitionMs)));
      set({ transition: kind, transitionMs: length });
      keep(LOOK_KEY, { transition: kind, transitionMs: length });
    },
    flush() {
      save(true);
    },
    setSettings(change) {
      set({ settings: { ...get().settings, ...change } });
      save();
    },
    setKey(key) {
      // Never kept: it lives for this session only.
      set({ key });
    },
    setStatus(status) {
      set({ status });
    },
    setEncoder(encoder) {
      set({ encoder });
    },
  };
});

export const activeScene = (state: LiveState): LiveScene | undefined => state.scenes.find((scene) => scene.id === state.activeId);
