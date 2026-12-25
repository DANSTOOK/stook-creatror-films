/**
 * The app's own folder, when the app is a page.
 *
 * On the desktop an imported file is never copied: the project stores the path
 * it came from and the main process streams it through `media://` again next
 * time. On the phone there is no path. The system file picker hands the page a
 * `File` and nothing else - no name on disk, no URI, no permission that
 * outlives the pick - and `URL.createObjectURL` turns it into a `blob:` URL
 * that dies with the page.
 *
 * So a project saved on the phone pointed at URLs that no longer resolved, and
 * `rehydrateAssets` flagged every asset `missing` the moment it was reopened.
 * The media panel listed the clips, the timeline rendered nothing, and
 * relinking - the way out of that on the desktop - needs a native file dialog
 * that Android does not give a page. Saving a project was theatre.
 *
 * The fix is the one thing a page can do: keep its own copy. The OPFS
 * (origin-private file system) holds real files, private to the app, that
 * survive closing it and ask the user for no permission - the same storage
 * `src/android/proyectos.ts` already keeps projects in. An import writes the
 * bytes there and the asset stores that path instead of nothing; reopening
 * reads them back and builds a fresh URL.
 *
 * **It costs a second copy of every file,** which is the honest price and the
 * reason everything here is measurable: `storedMediaUsage` says how much is
 * taken, `sweepStoredMedia` gives back what no project refers to, and
 * `storeMedia` refuses before writing rather than half-filling the quota.
 */

import { t } from '@renderer/i18n';

/** The folder, as the user is shown it. Not a path on disk, and not pretending to be. */
export const MEDIA_FOLDER = 'Media on this device';

const PREFIX = `${MEDIA_FOLDER}/`;

/** Headroom over the file's own size, so a write never lands on the last byte of the quota. */
const MARGIN = 1.05;

/** Only what this module wrote, which is what `rehydrateAssets` may read back. */
export const isStoredMedia = (path: string | undefined): path is string =>
  typeof path === 'string' && path.startsWith(PREFIX);

const fileOf = (path: string): string => path.slice(PREFIX.length);

/**
 * Whether this build keeps its own copies.
 *
 * Two answers in one, and they have to stay separate from `hasNativeBridge`:
 * under Electron the files already live on disk and copying them would double
 * every import for nothing, and in a browser with no OPFS there is nowhere to
 * copy them to.
 *
 * The bridge question is asked here by hand, the same way `hasNativeBridge`
 * asks it, rather than imported: `importMedia` reads this module, and a cycle
 * between the two would be resolved at load time by whichever of them a test
 * happened to import first.
 */
export function canStoreMedia(): boolean {
  const bridge = (globalThis as { window?: { filmora?: { native?: boolean } } }).window?.filmora;
  if (bridge?.native === true) return false;
  const storage = globalThis.navigator?.storage as { getDirectory?: unknown } | undefined;
  return typeof storage?.getDirectory === 'function';
}

interface Enumerable {
  entries?: () => AsyncIterable<[string, { kind: string; getFile?: () => Promise<Blob> }]>;
}

/** The folder handle, or null where there is no OPFS. */
async function folder(): Promise<(FileSystemDirectoryHandle & Enumerable) | null> {
  try {
    const storage = globalThis.navigator?.storage as
      | { getDirectory?: () => Promise<FileSystemDirectoryHandle> }
      | undefined;
    if (!storage?.getDirectory) return null;
    const root = await storage.getDirectory();
    return (await root.getDirectoryHandle('medios', { create: true })) as FileSystemDirectoryHandle & Enumerable;
  } catch {
    return null;
  }
}

/**
 * A name for the copy, taken from the file's own.
 *
 * Same reasoning as the project files': the name is part of what gets shown -
 * it is what relinking and the inspector print - so a UUID would be a worse
 * answer than a cleaned name with a number after it. Collisions are settled by
 * asking the folder, not by listing it, because listing is the one part of the
 * OPFS interface a WebView might not have.
 */
async function freeName(dir: FileSystemDirectoryHandle, name: string): Promise<string> {
  const dot = name.lastIndexOf('.');
  const stem = (dot > 0 ? name.slice(0, dot) : name)
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 60)
    .trim();
  const extension = dot > 0 ? name.slice(dot).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '').slice(0, 12) : '';
  const base = stem || 'media';

  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? `${base}${extension}` : `${base} ${n}${extension}`;
    try {
      await dir.getFileHandle(candidate);
    } catch {
      return candidate; // Nothing there: this one is free.
    }
  }
  return `${base} ${Date.now().toString(36)}${extension}`;
}

/** What is left before the browser starts refusing writes. */
export async function remainingQuota(): Promise<number | null> {
  try {
    const storage = globalThis.navigator?.storage as
      | { estimate?: () => Promise<{ usage?: number; quota?: number }> }
      | undefined;
    if (!storage?.estimate) return null;
    const { usage, quota } = await storage.estimate();
    if (typeof quota !== 'number') return null;
    return Math.max(0, quota - (usage ?? 0));
  } catch {
    return null;
  }
}

/**
 * Copy an imported file into the app's folder. Returns the path to store on the
 * asset, which is what makes it survive closing the app.
 *
 * It throws rather than writing what will not fit: a quota error arrives in the
 * middle of the write, with a half file already on disk and no clear reason for
 * the user. Asking first turns that into one sentence, before anything is
 * touched.
 */
export async function storeMedia(name: string, blob: Blob): Promise<string> {
  const dir = await folder();
  if (!dir) throw new Error(t('store.unavailable'));

  const free = await remainingQuota();
  if (free !== null && blob.size * MARGIN > free) {
    throw new Error(t('store.full', { name, size: megabytes(blob.size), free: megabytes(free) }));
  }

  const file = await freeName(dir, name);
  try {
    const handle = await dir.getFileHandle(file, { create: true });
    const out = await handle.createWritable();
    try {
      await out.write(blob);
    } finally {
      await out.close();
    }
  } catch (error) {
    // A write that stopped halfway leaves a file that looks importable and is
    // not. Take it back out, and say what happened rather than returning a
    // path to a truncated copy.
    await dir.removeEntry(file).catch(() => undefined);
    throw error;
  }

  return `${PREFIX}${file}`;
}

/** The bytes back, or null if the copy is gone. */
export async function readStoredMedia(path: string): Promise<Blob | null> {
  const dir = await folder();
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(fileOf(path));
    return await handle.getFile();
  } catch {
    return null;
  }
}

/** A URL this session can use for a stored copy. Throws when the copy is gone, so the caller can flag the asset missing. */
export async function storedMediaUrl(path: string): Promise<string> {
  const blob = await readStoredMedia(path);
  if (!blob) throw new Error(t('store.gone', { name: fileOf(path) }));
  return URL.createObjectURL(blob);
}

export interface StoredMedia {
  path: string;
  bytes: number;
}

/** Every copy there is, with its size. Empty where the OPFS cannot be listed. */
export async function listStoredMedia(): Promise<StoredMedia[]> {
  const dir = await folder();
  if (!dir?.entries) return [];
  const found: StoredMedia[] = [];
  try {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== 'file' || !handle.getFile) continue;
      found.push({ path: `${PREFIX}${name}`, bytes: (await handle.getFile()).size });
    }
  } catch {
    return found;
  }
  return found.sort((a, b) => b.bytes - a.bytes);
}

export interface StoredMediaUsage {
  files: number;
  bytes: number;
  /** What the whole origin uses, copies included, and what it is allowed. Null where the browser will not say. */
  originBytes: number | null;
  quota: number | null;
}

export async function storedMediaUsage(): Promise<StoredMediaUsage> {
  const stored = await listStoredMedia();
  let originBytes: number | null = null;
  let quota: number | null = null;
  try {
    const storage = globalThis.navigator?.storage as
      | { estimate?: () => Promise<{ usage?: number; quota?: number }> }
      | undefined;
    if (storage?.estimate) {
      const estimate = await storage.estimate();
      originBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
      quota = typeof estimate.quota === 'number' ? estimate.quota : null;
    }
  } catch {
    /* The browser would rather not say; the per-file count above is still true. */
  }
  return {
    files: stored.length,
    bytes: stored.reduce((sum, entry) => sum + entry.bytes, 0),
    originBytes,
    quota,
  };
}

/**
 * Delete every copy no project refers to.
 *
 * The caller passes the paths that are still wanted - gathered from the saved
 * projects, not from the one on screen, because a copy is shared the moment two
 * projects use the same clip. Anything not on that list is a file no project
 * can reach any more, which on a phone is the difference between a gigabyte of
 * footage and a gigabyte of rubbish.
 */
export async function sweepStoredMedia(keep: Iterable<string>): Promise<{ removed: number; bytes: number }> {
  const dir = await folder();
  if (!dir?.entries) return { removed: 0, bytes: 0 };
  const wanted = new Set<string>();
  for (const path of keep) if (isStoredMedia(path)) wanted.add(fileOf(path));

  let removed = 0;
  let bytes = 0;
  for (const entry of await listStoredMedia()) {
    const name = fileOf(entry.path);
    if (wanted.has(name)) continue;
    try {
      await dir.removeEntry(name);
      removed += 1;
      bytes += entry.bytes;
    } catch {
      /* Held open by a player, or already gone: leave it for the next sweep. */
    }
  }
  return { removed, bytes };
}

/**
 * Which copies the saved projects still point at, read out of the project files.
 *
 * It parses rather than trusting an index, because the index is a list of
 * projects and the question is about files inside them, and a stale index would
 * mean deleting footage a project still needs. A file that will not parse
 * counts as referring to everything: the sweep then does nothing for it, which
 * is the safe way round.
 */
export function referencedMedia(documents: Iterable<string>): { keep: Set<string>; unreadable: number } {
  const keep = new Set<string>();
  let unreadable = 0;

  for (const text of documents) {
    try {
      const document = JSON.parse(text) as { assets?: Array<{ sourcePath?: unknown }> };
      for (const asset of document.assets ?? []) {
        if (isStoredMedia(typeof asset.sourcePath === 'string' ? asset.sourcePath : undefined)) {
          keep.add(asset.sourcePath as string);
        }
      }
    } catch {
      unreadable += 1;
    }
  }

  return { keep, unreadable };
}

export interface SweepOutcome {
  removed: number;
  bytes: number;
  /** Nothing was deleted because a project file would not parse. */
  refused: boolean;
}

/**
 * The sweep as the start screen runs it: from the project files straight to
 * the files given back.
 *
 * It refuses outright when any project will not parse. A project whose JSON is
 * broken may still be fixable, and its footage is the only thing that could fix
 * it - so a corrupt project costs some megabytes rather than the shoot.
 */
export async function sweepUnreferenced(documents: Iterable<string>): Promise<SweepOutcome> {
  const { keep, unreadable } = referencedMedia(documents);
  if (unreadable > 0) return { removed: 0, bytes: 0, refused: true };
  const swept = await sweepStoredMedia(keep);
  return { ...swept, refused: false };
}

/** One decimal, because "0 MB" for a 400 kB photo reads like a bug. */
export function megabytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} kB`;
}
