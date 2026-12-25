import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { fileSize, rangeReader, readableByRange } from '@renderer/engine/rangeFetch';
import { presentationTimes } from '@renderer/engine/SequentialVideoReader';

/**
 * Reading an MP4 by range out of a blob, which is the only way there is on
 * Android.
 *
 * This is the one that made "exporting does not work" on the phone. Every
 * reader that works off an MP4's own tables was gated on the URL starting
 * with `media:` - the custom protocol Electron's main process serves. There
 * is no main process on Android, so a file picked there is a `blob:` URL,
 * and the gate turned the whole fast path off: no frame-exact decode, and no
 * frame times either. The export then refused every clip rather than write a
 * frame it could not vouch for, with a message about converting the file to
 * MP4 - which it already was.
 *
 * Nothing about the bytes was ever the problem, so the check is that the same
 * file read the two ways gives the same answer.
 */

const require = createRequire(import.meta.url);
const ffmpeg: string = require('ffmpeg-static');
const dir = mkdtempSync(join(tmpdir(), 'scf-blob-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function clipBytes(): Uint8Array {
  const file = join(dir, 'muestra.mp4');
  execFileSync(ffmpeg, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', file,
  ]);
  return new Uint8Array(readFileSync(file));
}

const bytes = clipBytes();

/** Cuántas veces se pidió cada URL, para ver que el blob se resuelve una sola vez. */
let peticiones: string[] = [];

/**
 * `fetch` como lo ven estos lectores: un `blob:` devuelve el Blob entero y es
 * `slice` quien recorta; un `media:` contesta a Range con un 206, que es lo
 * que hace el protocolo de Electron.
 */
function fingeFetch(): void {
  peticiones = [];
  vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
    peticiones.push(url);
    if (url.startsWith('blob:')) {
      return { blob: async () => new Blob([new Uint8Array(bytes)]) };
    }
    const rango = /bytes=(\d+)-(\d+)/.exec(init?.headers?.Range ?? '');
    if (!rango) throw new Error('sin Range');
    const desde = Number(rango[1]);
    const hasta = Math.min(Number(rango[2]), bytes.byteLength - 1);
    const trozo = bytes.slice(desde, hasta + 1);
    return {
      status: 206,
      headers: { get: (n: string) => (n === 'Content-Range' ? `bytes ${desde}-${hasta}/${bytes.byteLength}` : null) },
      arrayBuffer: async () => trozo.buffer.slice(trozo.byteOffset, trozo.byteOffset + trozo.byteLength),
    };
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('leer por rangos', () => {
  it('sabe qué URLs puede leer a trozos', () => {
    expect(readableByRange('media://file/abc')).toBe(true);
    expect(readableByRange('blob:http://tauri.localhost/abc')).toBe(true);
    expect(readableByRange('file:///C:/v.mp4')).toBe(false);
    expect(readableByRange('https://example.com/v.mp4')).toBe(false);
  });

  it('da el tamaño y los bytes de un blob, y lo resuelve una sola vez', async () => {
    fingeFetch();
    const url = `blob:http://tauri.localhost/${Math.random()}`;
    expect(await fileSize(url)).toBe(bytes.byteLength);
    const leer = rangeReader(url);
    const cabeza = await leer(0, 12);
    expect([...cabeza]).toEqual([...bytes.slice(0, 12)]);
    const medio = await leer(1000, 64);
    expect([...medio]).toEqual([...bytes.slice(1000, 1064)]);
    // Tres lecturas, un solo fetch.
    expect(peticiones.filter((p) => p === url)).toHaveLength(1);
  });

  it('no se pasa del final del blob', async () => {
    fingeFetch();
    const url = `blob:http://tauri.localhost/${Math.random()}`;
    const leer = rangeReader(url);
    const cola = await leer(bytes.byteLength - 10, 500);
    expect(cola).toHaveLength(10);
  });
});

describe('los tiempos de los fotogramas de un MP4 de verdad', () => {
  it('salen iguales por blob: que por media:', async () => {
    fingeFetch();
    const sello = Math.random();
    const porMedia = await presentationTimes(`media://file/${sello}`);
    const porBlob = await presentationTimes(`blob:http://tauri.localhost/${sello}`);

    expect(porMedia).not.toBeNull();
    expect(porMedia).toHaveLength(60);
    expect(porBlob).toEqual(porMedia);
  });

  it('y un esquema que no se puede leer a trozos sigue diciendo que no', async () => {
    fingeFetch();
    expect(await presentationTimes(`file:///C:/${Math.random()}.mp4`)).toBeNull();
  });
});
