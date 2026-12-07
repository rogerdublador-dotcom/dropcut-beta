import { readFile, writeFile } from "node:fs/promises";

export interface DecodedWav {
  sampleRate: number;
  numChannels: number;
  channels: Float32Array[];
  durationSeconds: number;
}

/**
 * Reads a PCM (16-bit) or IEEE Float (32-bit) WAV file into normalized Float32 channel buffers.
 */
export async function readWavFile(filePath: string): Promise<DecodedWav> {
  const buf = await readFile(filePath);
  if (buf.length < 44) {
    throw new Error(`Invalid WAV file (too small): ${filePath}`);
  }
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`Invalid WAV header in ${filePath}`);
  }

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === "fmt ") {
      audioFormat = buf.readUInt16LE(bodyStart);
      numChannels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, buf.length - bodyStart);
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || numChannels <= 0 || sampleRate <= 0) {
    throw new Error(`Missing fmt/data chunk in WAV: ${filePath}`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / (numChannels * bytesPerSample));
  const channels = Array.from({ length: numChannels }, () => new Float32Array(totalFrames));

  if (audioFormat === 1 && bitsPerSample === 16) {
    for (let i = 0; i < totalFrames; i++) {
      const framePos = dataOffset + i * numChannels * 2;
      for (let ch = 0; ch < numChannels; ch++) {
        channels[ch][i] = buf.readInt16LE(framePos + ch * 2) / 32768;
      }
    }
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < totalFrames; i++) {
      const framePos = dataOffset + i * numChannels * 4;
      for (let ch = 0; ch < numChannels; ch++) {
        channels[ch][i] = buf.readFloatLE(framePos + ch * 4);
      }
    }
  } else {
    throw new Error(`Unsupported WAV format=${audioFormat}, bits=${bitsPerSample}`);
  }

  return {
    sampleRate,
    numChannels,
    channels,
    durationSeconds: totalFrames / sampleRate,
  };
}

/**
 * Writes normalized Float32 channel buffers to a standard 16-bit PCM WAV file.
 */
export async function writeWavFile(
  filePath: string,
  sampleRate: number,
  channels: Float32Array[]
): Promise<void> {
  const numChannels = channels.length;
  if (numChannels === 0) {
    throw new Error("Cannot write WAV with 0 channels");
  }
  const numFrames = channels[0].length;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  let pos = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const clamped = Math.max(-1, Math.min(1, channels[ch][i] ?? 0));
      const sample = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      buf.writeInt16LE(sample, pos);
      pos += 2;
    }
  }

  await writeFile(filePath, buf);
}

/**
 * Sums multiple multi-channel stem arrays sample-by-sample into a combined mix.
 */
export function mixStemChannels(stems: Float32Array[][]): Float32Array[] {
  if (stems.length === 0) {
    throw new Error("No stems provided to mix");
  }
  const numChannels = stems[0].length;
  const numFrames = stems[0][0].length;
  const mixed = Array.from({ length: numChannels }, () => new Float32Array(numFrames));

  for (const stem of stems) {
    for (let ch = 0; ch < numChannels; ch++) {
      const src = stem[ch];
      const dst = mixed[ch];
      for (let i = 0; i < numFrames; i++) {
        dst[i] += src[i];
      }
    }
  }
  return mixed;
}
