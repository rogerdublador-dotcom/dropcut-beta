import { parentPort, workerData } from "node:worker_threads";
import { runStemSeparation, type StemMode } from "./demucsRunner.js";

interface WorkerPayload {
  wavPath: string;
  sourcePath: string;
  outputDir: string;
  mode: StemMode;
  overlap?: number;
}

const payload = workerData as WorkerPayload;

try {
  const outputs = await runStemSeparation({
    wavPath: payload.wavPath,
    sourcePath: payload.sourcePath,
    outputDir: payload.outputDir,
    mode: payload.mode,
    overlap: payload.overlap,
    onProgress: (pct, stage) => {
      parentPort?.postMessage({ type: "progress", pct, stage });
    },
  });
  parentPort?.postMessage({ type: "done", outputs });
} catch (err) {
  parentPort?.postMessage({
    type: "error",
    error: err instanceof Error ? err.message : String(err),
  });
}
