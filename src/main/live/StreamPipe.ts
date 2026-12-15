import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { resolveFfmpegPath } from '../exporter/HardwareAccel';

/**
 * Going live: the picture the app composites, out to a streaming service.
 *
 * The renderer draws the scene onto a canvas, takes that canvas and the mixed
 * sound as one `MediaStream`, and hands it to a `MediaRecorder` which gives
 * back WebM as it goes. Those pieces arrive here and go straight into
 * ffmpeg's standard input; ffmpeg turns them into H.264 and AAC and sends
 * them on to the service over RTMP, RTMPS or SRT.
 *
 * Why this shape, measured before any of it was built:
 *
 *  - The ffmpeg that already ships with the app speaks `rtmp`, `rtmps` and
 *    `srt`, writes `flv` and `mpegts`, and encodes with libx264, NVENC, AMF
 *    and Quick Sync. Nothing new had to be downloaded to stream.
 *  - WebM on a pipe, transcoded to H.264 by NVENC and sent to a listening
 *    ffmpeg over RTMP, arrived whole - the test that proved it is the one
 *    tests/ui/live.mjs still runs, against an RTMP server on this machine.
 *
 * One stream at a time. A second `start` while one is live is refused rather
 * than queued: two encoders fighting over one GPU and one uplink is not a
 * thing anybody asked for, and the panel says what is already running.
 */

/** What the renderer asks for when it goes live. */
export interface StreamSettings {
  /** rtmp://…, rtmps://… or srt://… - the service's ingest address. */
  url: string;
  /** The stream key, kept apart from the URL so it is never shown or logged. */
  key: string;
  width: number;
  height: number;
  fps: number;
  /** Video bitrate in kilobits a second. */
  videoKbps: number;
  audioKbps: number;
  /** 'auto' picks the GPU's encoder and falls back to x264. */
  encoder: 'auto' | 'nvenc' | 'amf' | 'qsv' | 'x264';
  /** Keep a copy on disk at the same time, at this path. */
  recordPath?: string;
}

export interface StreamStatus {
  live: boolean;
  /** Seconds since the stream started. */
  seconds: number;
  /** What ffmpeg says it is sending, in kilobits a second. */
  kbps: number;
  /** Frames ffmpeg has encoded. */
  frames: number;
  /** Frames it reports dropped. */
  dropped: number;
  /** The last thing that went wrong, if anything did. */
  error?: string;
}

/** The encoders to try, in order, for each choice. */
const ENCODERS: Record<StreamSettings['encoder'], string[]> = {
  auto: ['h264_nvenc', 'h264_amf', 'h264_qsv', 'libx264'],
  nvenc: ['h264_nvenc'],
  amf: ['h264_amf'],
  qsv: ['h264_qsv'],
  x264: ['libx264'],
};

/** Arguments that make an encoder behave for live: constant rate, short keyframes. */
function videoArgs(encoder: string, settings: StreamSettings): string[] {
  const bitrate = `${Math.max(500, Math.round(settings.videoKbps))}k`;
  // Two seconds between keyframes, which is what every service asks for.
  const gop = String(Math.max(2, Math.round(settings.fps * 2)));
  const common = ['-g', gop, '-keyint_min', gop, '-sc_threshold', '0', '-pix_fmt', 'yuv420p'];
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-rc', 'cbr', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', `${Math.round(settings.videoKbps * 2)}k`, ...common];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-usage', 'lowlatency', '-rc', 'cbr', '-b:v', bitrate, '-maxrate', bitrate, ...common];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-b:v', bitrate, '-maxrate', bitrate, ...common];
    default:
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', `${Math.round(settings.videoKbps * 2)}k`, '-profile:v', 'main', ...common];
  }
}

/** The address to send to: the URL and the key, joined the way services expect. */
export function ingestUrl(settings: Pick<StreamSettings, 'url' | 'key'>): string {
  const url = settings.url.trim().replace(/\/+$/, '');
  const key = settings.key.trim();
  if (!key) return url;
  return `${url}/${key}`;
}

/** Nothing of the key in anything that can be read later. */
export const hideKey = (text: string, key: string): string => (key.trim() ? text.split(key.trim()).join('***') : text);

export class StreamPipe {
  private job: {
    process: ChildProcessWithoutNullStreams;
    settings: StreamSettings;
    startedAt: number;
    stderr: string;
    status: StreamStatus;
    stopping: boolean;
  } | null = null;

  constructor(private readonly onStatus: (status: StreamStatus) => void) {}

  get live(): boolean {
    return this.job !== null;
  }

  /**
   * Start sending. Returns the encoder it chose, so the panel can say which
   * one is doing the work.
   */
  async start(settings: StreamSettings): Promise<{ encoder: string }> {
    if (this.job) throw new Error('A stream is already running');
    const target = ingestUrl(settings);
    if (!/^rtmps?:\/\/|^srt:\/\//i.test(target)) throw new Error('The address must start with rtmp://, rtmps:// or srt://');

    const encoder = ENCODERS[settings.encoder][0] ?? 'libx264';
    if (settings.recordPath) await mkdir(dirname(settings.recordPath), { recursive: true });

    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      // The pieces arrive as they are made; nothing is seekable.
      '-fflags', '+genpts',
      '-i', 'pipe:0',
      ...videoArgs(encoder, settings),
      '-c:a', 'aac',
      '-b:a', `${Math.max(32, Math.round(settings.audioKbps))}k`,
      '-ar', '48000',
      // How far it is, how fast, and how many frames were dropped - read back
      // from this rather than guessed at.
      '-progress', 'pipe:2',
      '-stats_period', '1',
    ];
    if (settings.recordPath) {
      // One encode, two destinations: the service and the disk. Encoding twice
      // for the same picture would cost twice for nothing.
      args.push('-f', 'tee', '-map', '0:v?', '-map', '0:a?', `[f=flv]${target}|[f=mp4]${settings.recordPath}`);
    } else {
      args.push('-f', 'flv', target);
    }

    const process = spawn(resolveFfmpegPath(), args, { windowsHide: true });
    const status: StreamStatus = { live: true, seconds: 0, kbps: 0, frames: 0, dropped: 0 };
    const job = { process, settings, startedAt: Date.now(), stderr: '', status, stopping: false };
    this.job = job;

    process.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      job.stderr = (job.stderr + text).slice(-16_000);
      this.readProgress(text);
    });
    // Nothing reads ffmpeg's stdout here; left unread it would fill and stall.
    process.stdout.resume();
    process.on('error', (error) => this.failed(String(error)));
    process.on('close', (code) => {
      const was = this.job;
      this.job = null;
      if (!was || was.stopping || code === 0) {
        this.onStatus({ ...status, live: false });
        return;
      }
      this.onStatus({ ...status, live: false, error: hideKey(lastLine(was.stderr) || `ffmpeg exited with ${code}`, settings.key) });
    });

    return { encoder };
  }

  /** One piece of the recording, straight into ffmpeg. */
  write(chunk: Buffer): void {
    const job = this.job;
    if (!job || job.stopping) return;
    const stdin = job.process.stdin;
    if (!stdin.destroyed) stdin.write(chunk);
  }

  /** Stop sending and wait for ffmpeg to finish what it has. */
  async stop(): Promise<void> {
    const job = this.job;
    if (!job) return;
    job.stopping = true;
    await new Promise<void>((resolve) => {
      const done = (): void => resolve();
      job.process.once('close', done);
      job.process.stdin.end();
      // It is writing to a network; a service that has gone away can hold it.
      setTimeout(() => {
        if (this.job === job) job.process.kill();
        resolve();
      }, 8000);
    });
    this.job = null;
    this.onStatus({ live: false, seconds: Math.round((Date.now() - job.startedAt) / 1000), kbps: 0, frames: job.status.frames, dropped: job.status.dropped });
  }

  private failed(detail: string): void {
    const job = this.job;
    this.job = null;
    this.onStatus({ live: false, seconds: 0, kbps: 0, frames: 0, dropped: 0, error: hideKey(detail, job?.settings.key ?? '') });
  }

  /** ffmpeg's own progress lines: how much it has sent, and what it lost. */
  private readProgress(text: string): void {
    const job = this.job;
    if (!job) return;
    for (const line of text.split(/\r?\n/)) {
      const [name, value] = line.split('=');
      if (!name || value === undefined) continue;
      if (name === 'frame') job.status.frames = Number(value) || job.status.frames;
      else if (name === 'drop_frames') job.status.dropped = Number(value) || job.status.dropped;
      else if (name === 'bitrate') job.status.kbps = Math.round(Number(value.replace(/[^\d.]/g, '')) || 0);
      else if (name === 'out_time_ms') job.status.seconds = Math.round((Number(value) || 0) / 1e6);
    }
    this.onStatus({ ...job.status });
  }
}

const lastLine = (text: string): string =>
  text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(-1)[0] ?? '';
