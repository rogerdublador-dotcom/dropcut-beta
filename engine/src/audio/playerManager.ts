import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { EqBands } from "./audioFx.js";
import { extractAudioToWav, getFfmpegBinary } from "./ffmpeg.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface PlayerTrackInput {
  key: string;
  filePath: string;
  volume: number;
}

export interface PlayerState {
  loaded: boolean;
  isPlaying: boolean;
  positionSeconds: number;
  durationSeconds: number;
  volumes: Record<string, number>;
}

class WinStemPlayer {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private stateWaiters = new Map<string, (st: PlayerState) => void>();
  private state: PlayerState = {
    loaded: false,
    isPlaying: false,
    positionSeconds: 0,
    durationSeconds: 0,
    volumes: {},
  };

  private resolveScriptPath(): string {
    const localPs1 = path.join(__dirname, "winPlayer.ps1");
    if (fs.existsSync(localPs1)) return localPs1;
    return path.join(__dirname, "..", "..", "src", "audio", "winPlayer.ps1");
  }

  public async warmup(): Promise<void> {
    await this.ensureProcess();
  }

  private async ensureProcess(): Promise<void> {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      await this.readyPromise;
      return;
    }

    const scriptPath = this.resolveScriptPath();
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );

    this.readyPromise = new Promise<void>((resolveReady) => {
      let resolved = false;
      const rl = createInterface({ input: proc.stdout });
      rl.on("line", (line) => {
        try {
          const msg = JSON.parse(line) as { type?: string; reqId?: string } & Partial<PlayerState>;
          if (msg.type === "ready" && !resolved) {
            resolved = true;
            resolveReady();
          } else if (msg.type === "state") {
            this.state = {
              loaded: Boolean(msg.loaded),
              isPlaying: Boolean(msg.isPlaying),
              positionSeconds: Number(msg.positionSeconds ?? 0),
              durationSeconds: Number(msg.durationSeconds ?? 0),
              volumes: (msg.volumes as Record<string, number>) ?? {},
            };
            if (msg.reqId && this.stateWaiters.has(msg.reqId)) {
              const fn = this.stateWaiters.get(msg.reqId)!;
              this.stateWaiters.delete(msg.reqId);
              fn(this.getState());
            }
          }
        } catch {
          // Ignore malformed lines
        }
      });

      setTimeout(() => {
        if (!resolved) {
          resolved = true;
          resolveReady();
        }
      }, 15000);
    });

    proc.on("exit", () => {
      this.proc = null;
      this.readyPromise = null;
      this.state.isPlaying = false;
      for (const [, fn] of this.stateWaiters) {
        fn(this.getState());
      }
      this.stateWaiters.clear();
    });

    this.proc = proc;
    await this.readyPromise;
  }

  private async sendAndAwaitState(payload: Record<string, unknown>): Promise<PlayerState> {
    await this.ensureProcess();
    if (!this.proc) throw new Error("Player process unavailable");

    const reqId = randomUUID();
    return new Promise<PlayerState>((resolve) => {
      const timer = setTimeout(() => {
        this.stateWaiters.delete(reqId);
        resolve(this.getState());
      }, 6000);

      this.stateWaiters.set(reqId, (st) => {
        clearTimeout(timer);
        resolve(st);
      });

      this.proc!.stdin.write(`${JSON.stringify({ ...payload, reqId })}\n`);
    });
  }

  private async isStereo44k16BitWav(filePath: string): Promise<boolean> {
    if (path.extname(filePath).toLowerCase() !== ".wav") return false;
    let fh;
    try {
      fh = await open(filePath, "r");
      const hdr = Buffer.alloc(44);
      const { bytesRead } = await fh.read(hdr, 0, 44, 0);
      if (bytesRead < 44) return false;
      if (hdr.toString("ascii", 0, 4) !== "RIFF" || hdr.toString("ascii", 8, 12) !== "WAVE") {
        return false;
      }
      if (hdr.toString("ascii", 12, 16) !== "fmt ") return false;
      const audioFormat = hdr.readUInt16LE(20);
      const channels = hdr.readUInt16LE(22);
      const sampleRate = hdr.readUInt32LE(24);
      const bitsPerSample = hdr.readUInt16LE(34);
      return audioFormat === 1 && channels === 2 && sampleRate === 44100 && bitsPerSample === 16;
    } catch {
      return false;
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  private async ensurePlayableWav(filePath: string): Promise<string> {
    if (await this.isStereo44k16BitWav(filePath)) {
      return filePath;
    }
    const info = await stat(filePath);
    const key = createHash("sha1")
      .update(`${filePath}|${info.size}|${Math.round(info.mtimeMs)}`)
      .digest("hex")
      .slice(0, 16);
    const cacheDir = path.join(os.tmpdir(), "dropcut-player-cache");
    await mkdir(cacheDir, { recursive: true });
    const cachedWav = path.join(cacheDir, `${key}.wav`);
    try {
      const cStat = await stat(cachedWav);
      if (cStat.isFile() && cStat.size > 44) return cachedWav;
    } catch {
      // Cache miss -> extract once
    }
    await extractAudioToWav({ inputPath: filePath, outputWavPath: cachedWav });
    return cachedWav;
  }

  public async load(tracks: PlayerTrackInput[]): Promise<PlayerState> {
    const resolvedTracks: PlayerTrackInput[] = [];
    for (const tr of tracks) {
      const wavPath = await this.ensurePlayableWav(tr.filePath);
      resolvedTracks.push({ ...tr, filePath: wavPath });
    }
    return this.sendAndAwaitState({ cmd: "load", tracks: resolvedTracks });
  }

  public async setEq(payload: {
    eq: EqBands;
    preset?: string;
    targetKey?: string;
  }): Promise<PlayerState> {
    return this.sendAndAwaitState({
      cmd: "eq",
      eq: payload.eq,
      preset: payload.preset ?? "custom",
      targetKey: payload.targetKey ?? "full",
    });
  }

  public async play(seconds?: number): Promise<PlayerState> {
    return this.sendAndAwaitState(
      typeof seconds === "number" ? { cmd: "play", seconds } : { cmd: "play" }
    );
  }

  public async pause(): Promise<PlayerState> {
    return this.sendAndAwaitState({ cmd: "pause" });
  }

  public async stop(): Promise<PlayerState> {
    return this.sendAndAwaitState({ cmd: "stop" });
  }

  public async seek(seconds: number): Promise<PlayerState> {
    return this.sendAndAwaitState({ cmd: "seek", seconds });
  }

  public async setVolumes(volumes: Record<string, number>): Promise<PlayerState> {
    return this.sendAndAwaitState({ cmd: "volumes", volumes });
  }

  public getState(): PlayerState {
    return { ...this.state, volumes: { ...this.state.volumes } };
  }
}

/**
 * Native macOS CoreAudio stem/EQ player using FFmpeg mix/EQ + `afplay`.
 */
class MacStemPlayer {
  private tracks: PlayerTrackInput[] = [];
  private eq: EqBands = { low60: 0, lowMid250: 0, mid1k: 0, highMid4k: 0, air10k: 0 };
  private volumes: Record<string, number> = {};
  private durationSeconds = 0;
  private positionSeconds = 0;
  private isPlaying = false;
  private playStartTimeMs = 0;
  private playStartOffsetSec = 0;
  private proc: ChildProcess | null = null;
  private activeMixWav = "";

  public async warmup(): Promise<void> {
    // No persistent background child required on macOS
  }

  private async readWavDurationSec(wavPath: string): Promise<number> {
    let fh;
    try {
      const info = await stat(wavPath);
      fh = await open(wavPath, "r");
      const hdr = Buffer.alloc(44);
      await fh.read(hdr, 0, 44, 0);
      const byteRate = hdr.readUInt32LE(28) || 176400;
      return Math.max(0, (info.size - 44) / byteRate);
    } catch {
      return 0;
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  private killProc(): void {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    this.proc = null;
  }

  private syncPosition(): number {
    if (this.isPlaying) {
      const elapsed = (Date.now() - this.playStartTimeMs) / 1000;
      this.positionSeconds = Math.min(this.durationSeconds || Number.MAX_SAFE_INTEGER, this.playStartOffsetSec + elapsed);
    }
    return this.positionSeconds;
  }

  private async rebuildMixWav(offsetSec: number): Promise<string> {
    if (this.tracks.length === 0) return "";
    const ffmpeg = getFfmpegBinary();
    const cacheDir = path.join(os.tmpdir(), "dropcut-player-cache");
    await mkdir(cacheDir, { recursive: true });
    const sig = createHash("sha1")
      .update(
        JSON.stringify({
          tracks: this.tracks.map((t) => ({ k: t.key, p: t.filePath, v: this.volumes[t.key] ?? t.volume })),
          eq: this.eq,
          offset: Math.max(0, Number(offsetSec.toFixed(2))),
        })
      )
      .digest("hex")
      .slice(0, 14);
    const outPath = path.join(cacheDir, `macmix_${sig}.wav`);
    try {
      const st = await stat(outPath);
      if (st.isFile() && st.size > 44) return outPath;
    } catch {
      // render cache miss
    }

    const activeTracks = this.tracks.filter((t) => (this.volumes[t.key] ?? t.volume) > 0.01);
    const useTracks = activeTracks.length > 0 ? activeTracks : [this.tracks[0]];

    const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
    for (const tr of useTracks) {
      if (offsetSec > 0.02) args.push("-ss", offsetSec.toFixed(3));
      args.push("-i", tr.filePath);
    }

    const eqParts: string[] = [];
    if (Math.abs(this.eq.low60) >= 0.3) eqParts.push(`equalizer=f=60:t=q:w=1.0:g=${this.eq.low60.toFixed(1)}`);
    if (Math.abs(this.eq.lowMid250) >= 0.3) eqParts.push(`equalizer=f=250:t=q:w=1.1:g=${this.eq.lowMid250.toFixed(1)}`);
    if (Math.abs(this.eq.mid1k) >= 0.3) eqParts.push(`equalizer=f=1000:t=q:w=1.1:g=${this.eq.mid1k.toFixed(1)}`);
    if (Math.abs(this.eq.highMid4k) >= 0.3) eqParts.push(`equalizer=f=4000:t=q:w=1.2:g=${this.eq.highMid4k.toFixed(1)}`);
    if (Math.abs(this.eq.air10k) >= 0.3) eqParts.push(`equalizer=f=10000:t=q:w=1.3:g=${this.eq.air10k.toFixed(1)}`);

    const fcParts: string[] = [];
    const mixInputs: string[] = [];
    useTracks.forEach((tr, idx) => {
      const vol = Math.max(0, Math.min(2, this.volumes[tr.key] ?? tr.volume));
      fcParts.push(`[${idx}:a]volume=${vol.toFixed(3)}[t${idx}]`);
      mixInputs.push(`[t${idx}]`);
    });
    const postMix = eqParts.length > 0 ? `,${eqParts.join(",")}` : "";
    if (useTracks.length === 1) {
      fcParts.push(`[t0]aresample=44100${postMix}[aout]`);
    } else {
      fcParts.push(`${mixInputs.join("")}amix=inputs=${useTracks.length}:duration=longest:normalize=0,aresample=44100${postMix}[aout]`);
    }

    args.push("-filter_complex", fcParts.join(";"), "-map", "[aout]", "-ac", "2", "-ar", "44100", outPath);
    await new Promise<void>((resolve, reject) => {
      const c = spawn(ffmpeg, args);
      let err = "";
      c.stderr.on("data", (d) => { err += String(d); });
      c.on("error", reject);
      c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err || `ffmpeg exit ${code}`))));
    });
    return outPath;
  }

  private async startAfplayAt(offsetSec: number): Promise<void> {
    this.killProc();
    const mixWav = await this.rebuildMixWav(offsetSec);
    if (!mixWav) return;
    this.activeMixWav = mixWav;
    const playerBin = process.platform === "darwin" ? "afplay" : "aplay";
    const child = spawn(playerBin, [mixWav], { stdio: "ignore" });
    this.proc = child;
    this.isPlaying = true;
    this.playStartTimeMs = Date.now();
    this.playStartOffsetSec = offsetSec;
    this.positionSeconds = offsetSec;
    child.on("close", () => {
      if (this.proc === child) {
        this.proc = null;
        this.isPlaying = false;
        this.positionSeconds = this.durationSeconds;
      }
    });
  }

  public async load(tracks: PlayerTrackInput[]): Promise<PlayerState> {
    this.killProc();
    this.isPlaying = false;
    this.positionSeconds = 0;
    this.tracks = tracks;
    this.volumes = {};
    for (const tr of tracks) this.volumes[tr.key] = tr.volume;
    let maxDur = 0;
    for (const tr of tracks) {
      const d = await this.readWavDurationSec(tr.filePath);
      if (d > maxDur) maxDur = d;
    }
    this.durationSeconds = maxDur || 1;
    this.activeMixWav = "";
    return this.getState();
  }

  public async setEq(payload: { eq: EqBands }): Promise<PlayerState> {
    this.eq = { ...payload.eq };
    if (this.isPlaying) {
      await this.startAfplayAt(this.syncPosition());
    }
    return this.getState();
  }

  public async play(seconds?: number): Promise<PlayerState> {
    const pos = typeof seconds === "number" ? Math.max(0, seconds) : this.syncPosition();
    await this.startAfplayAt(pos >= this.durationSeconds - 0.15 ? 0 : pos);
    return this.getState();
  }

  public async pause(): Promise<PlayerState> {
    this.syncPosition();
    this.killProc();
    this.isPlaying = false;
    return this.getState();
  }

  public async stop(): Promise<PlayerState> {
    this.killProc();
    this.isPlaying = false;
    this.positionSeconds = 0;
    this.playStartOffsetSec = 0;
    return this.getState();
  }

  public async seek(seconds: number): Promise<PlayerState> {
    const pos = Math.max(0, Math.min(this.durationSeconds || seconds, seconds));
    this.positionSeconds = pos;
    this.playStartOffsetSec = pos;
    if (this.isPlaying) {
      await this.startAfplayAt(pos);
    }
    return this.getState();
  }

  public async setVolumes(volumes: Record<string, number>): Promise<PlayerState> {
    this.volumes = { ...volumes };
    if (this.isPlaying) {
      await this.startAfplayAt(this.syncPosition());
    }
    return this.getState();
  }

  public getState(): PlayerState {
    this.syncPosition();
    return {
      loaded: this.tracks.length > 0,
      isPlaying: this.isPlaying,
      positionSeconds: this.positionSeconds,
      durationSeconds: this.durationSeconds,
      volumes: { ...this.volumes },
    };
  }
}

export const stemPlayer: WinStemPlayer | MacStemPlayer =
  process.platform === "win32" ? new WinStemPlayer() : new MacStemPlayer();
