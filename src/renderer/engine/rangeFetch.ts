import type { ByteReader } from './mp4';

/**
 * Reading a local media file by byte range: over `media://`, or out of a blob.
 *
 * The MP4 readers work off byte ranges rather than whole files - that is the
 * point of them - and `media://` answers HTTP Range requests from a read
 * stream on disk. A server that ignored Range would send the whole file for
 * every read, so a non-206 answer is treated as "cannot stream this".
 *
 * There is no `media://` on Android: there is no main process to serve it, so
 * a file picked there is a `blob:` URL. Everything that reads an MP4 by its
 * tables was written against the scheme rather than against the bytes, so on
 * the phone all of it switched itself off - and that, not the codecs, is why
 * exporting failed there. A Blob slices, which is the same reading by range
 * from the same disk, so the readers get their bytes either way.
 */

/**
 * The Blob behind a `blob:` URL, once per URL.
 *
 * Holding it also outlives the URL being revoked, and it is not a copy: a
 * blob of any size is Chrome's own storage, on disk past a few megabytes,
 * and `slice` reads only the part asked for.
 */
const blobs = new Map<string, Promise<Blob>>();

function blobFor(url: string): Promise<Blob> {
  let pending = blobs.get(url);
  if (!pending) {
    pending = fetch(url).then((response) => response.blob());
    blobs.set(url, pending);
  }
  return pending;
}

/** Whether this URL's bytes can be read a range at a time. */
export function readableByRange(url: string): boolean {
  return url.startsWith('media:') || url.startsWith('blob:');
}

/** A reader that fetches `length` bytes at `offset`. */
export function rangeReader(url: string): ByteReader {
  if (url.startsWith('blob:')) {
    return async (offset, length) => {
      const blob = await blobFor(url);
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    };
  }
  return async (offset, length) => {
    const response = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
    if (response.status !== 206) throw new Error(`no range support (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  };
}

/** The file's size, from the Content-Range of a one-byte request. */
export async function fileSize(url: string): Promise<number> {
  if (url.startsWith('blob:')) return (await blobFor(url)).size;
  const response = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  await response.arrayBuffer();
  const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
  if (response.status !== 206 || !total) throw new Error('no range support');
  return Number(total[1]);
}
