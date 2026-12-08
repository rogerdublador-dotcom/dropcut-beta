import fs from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLibraryPrefsSync } from "../beta/betaClient.js";
import { writeWavFile } from "./wav.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SR = 44100;

export type BuiltinSfxCategory =
  | "Fogos"
  | "CO2"
  | "Máquina de Fogo"
  | "Gritos & Público"
  | "Transições"
  | "Risers"
  | "Bumbo & Bass"
  | "Impactos";

export interface SfxItem {
  id: string;
  name: string;
  category: BuiltinSfxCategory | "Minha Pasta";
  subfolder?: string;
  filePath: string;
  durationHint: string;
}

export interface SfxListResponse {
  items: SfxItem[];
  customFolders: string[];
}

interface BuiltinSfxSpec {
  fileName: string;
  name: string;
  category: BuiltinSfxCategory;
  durationHint: string;
  durationSec: number;
  render: (n: number, sr: number) => [Float32Array, Float32Array];
}

function makeStereo(
  durationSec: number,
  sampleFn: (t: number, progress: number, idx: number) => number | [number, number]
): [Float32Array, Float32Array] {
  const n = Math.floor(durationSec * SR);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const res = sampleFn(t, i / n, i);
    if (Array.isArray(res)) {
      l[i] = Math.max(-0.98, Math.min(0.98, res[0]));
      r[i] = Math.max(-0.98, Math.min(0.98, res[1]));
    } else {
      const v = Math.max(-0.98, Math.min(0.98, res));
      l[i] = v;
      r[i] = v;
    }
  }
  return [l, r];
}

function addStereoDelay(
  channels: [Float32Array, Float32Array],
  delaySec: number,
  decay: number
): [Float32Array, Float32Array] {
  const dSamples = Math.floor(delaySec * SR);
  const [l, r] = channels;
  for (let i = dSamples; i < l.length; i++) {
    l[i] = Math.max(-0.98, Math.min(0.98, l[i] + r[i - dSamples] * decay));
    r[i] = Math.max(-0.98, Math.min(0.98, r[i] + l[i - dSamples] * decay * 0.92));
  }
  return [l, r];
}

function seededNoise(i: number, seed = 1): number {
  const x = Math.sin(i * (12.9898 + seed * 0.37) + 78.233 * seed) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

function pinkNoise(i: number, state: { b0: number; b1: number; b2: number }, seed = 1): number {
  const white = seededNoise(i, seed);
  state.b0 = 0.997 * state.b0 + white * 0.029;
  state.b1 = 0.985 * state.b1 + white * 0.032;
  state.b2 = 0.950 * state.b2 + white * 0.048;
  return state.b0 + state.b1 + state.b2 + white * 0.08;
}

const BUILTIN_SPECS: BuiltinSfxSpec[] = [
  // ======================== FOGOS DE ARTIFÍCIO (5) ========================
  {
    fileName: "Fogos_Assobio_Estouro.wav",
    name: "Fogos: Assobio + Estouro",
    category: "Fogos",
    durationHint: "2.4s",
    durationSec: 2.4,
    render: () => {
      let ph = 0;
      let lp = 0;
      const raw = makeStereo(2.4, (t, _p, i) => {
        // Phase 1 (0..0.9s): whistling rocket launch
        let whistle = 0;
        if (t < 0.95) {
          const wFreq = 1100 + t * 1450 + Math.sin(t * 28) * 90;
          ph += (2 * Math.PI * wFreq) / SR;
          const wEnv = Math.sin((t / 0.95) * Math.PI) * 0.36;
          whistle = Math.sin(ph) * wEnv + seededNoise(i, 2) * wEnv * 0.25;
        }
        // Phase 2 (0.95s..2.4s): cannon burst + sky crackles
        let burst = 0;
        if (t >= 0.92) {
          const bt = t - 0.92;
          const thump = Math.sin(2 * Math.PI * (65 * Math.exp(-3 * bt) + 32) * bt) * Math.exp(-4.5 * bt) * 0.9;
          const blast = seededNoise(i, 3) * Math.exp(-5.5 * bt) * 0.7;
          const crackle = Math.abs(seededNoise(i, 9)) > 0.965 ? seededNoise(i, 11) * Math.exp(-1.6 * bt) * 0.6 : 0;
          lp = lp + 0.22 * (blast - lp);
          burst = thump + lp + crackle;
        }
        return [whistle + burst * 0.95, whistle * 0.85 + burst];
      });
      return addStereoDelay(raw, 0.09, 0.38);
    },
  },
  {
    fileName: "Fogos_Rajada_Festival.wav",
    name: "Fogos: Rajada Festival",
    category: "Fogos",
    durationHint: "3.2s",
    durationSec: 3.2,
    render: () => {
      const burstTimes = [0.1, 0.45, 0.85, 1.3, 1.75, 2.1];
      const raw = makeStereo(3.2, (t, _p, i) => {
        let sumL = 0;
        let sumR = 0;
        for (let b = 0; b < burstTimes.length; b++) {
          const dt = t - burstTimes[b];
          if (dt >= 0 && dt < 1.2) {
            const pan = (b % 2 === 0 ? 0.85 : 0.45);
            const boom = Math.sin(2 * Math.PI * 58 * dt) * Math.exp(-6.5 * dt) * 0.55;
            const spark = seededNoise(i + b * 97, b + 1) * Math.exp(-4.2 * dt) * 0.42;
            sumL += (boom + spark) * pan;
            sumR += (boom + spark) * (1.3 - pan);
          }
        }
        const tailFade = t > 2.8 ? (3.2 - t) / 0.4 : 1;
        return [sumL * tailFade, sumR * tailFade];
      });
      return addStereoDelay(raw, 0.11, 0.34);
    },
  },
  {
    fileName: "Fogos_Crackling_Ceu.wav",
    name: "Fogos: Estalos Crackling",
    category: "Fogos",
    durationHint: "2.0s",
    durationSec: 2.0,
    render: () =>
      makeStereo(2.0, (t, _p, i) => {
        const env = Math.sin((t / 2.0) * Math.PI);
        const popL = Math.abs(seededNoise(i, 15)) > 0.955 ? seededNoise(i, 16) * 0.85 : 0;
        const popR = Math.abs(seededNoise(i, 21)) > 0.955 ? seededNoise(i, 22) * 0.85 : 0;
        const hiss = seededNoise(i, 4) * 0.08;
        return [(popL + hiss) * env, (popR + hiss) * env];
      }),
  },
  {
    fileName: "Fogos_Bomba_Grave.wav",
    name: "Fogos: Bomba Aérea Grave",
    category: "Fogos",
    durationHint: "1.9s",
    durationSec: 1.9,
    render: () => {
      let lp = 0;
      const raw = makeStereo(1.9, (t, _p, i) => {
        const boom = Math.sin(2 * Math.PI * (78 * Math.exp(-4 * t) + 34) * t) * Math.exp(-2.8 * t) * 0.92;
        lp = lp + 0.15 * (seededNoise(i, 5) - lp);
        const air = lp * Math.exp(-3.4 * t) * 0.85;
        return (boom + air) * Math.min(1, t * 180);
      });
      return addStereoDelay(raw, 0.13, 0.42);
    },
  },
  {
    fileName: "Fogos_Final_Encerramento.wav",
    name: "Fogos: Encerramento Show",
    category: "Fogos",
    durationHint: "3.5s",
    durationSec: 3.5,
    render: () => {
      const pL = { b0: 0, b1: 0, b2: 0 };
      const raw = makeStereo(3.5, (t, prog, i) => {
        const pulse = Math.pow(Math.abs(Math.sin(t * 7.5)), 2);
        const rumble = pinkNoise(i, pL, 7) * (0.35 + 0.45 * pulse);
        const crack = Math.abs(seededNoise(i, 33)) > 0.95 ? seededNoise(i, 34) * 0.55 : 0;
        const fade = t > 2.9 ? (3.5 - t) / 0.6 : Math.min(1, prog * 8);
        return [(rumble + crack) * fade, (rumble * 0.92 - crack * 0.85) * fade];
      });
      return addStereoDelay(raw, 0.08, 0.35);
    },
  },

  // ======================== JATO DE CO2 / CRIOGENIA (5) ========================
  {
    fileName: "CO2_Jato_Seco_Curto.wav",
    name: "CO2: Jato Seco Curto",
    category: "CO2",
    durationHint: "0.9s",
    durationSec: 0.9,
    render: () => {
      let lp = 0;
      return makeStereo(0.9, (t, _p, i) => {
        const nL = seededNoise(i, 1);
        const nR = seededNoise(i, 8);
        lp = lp + 0.48 * (nL - lp);
        const attack = Math.min(1, t * 75);
        const decay = Math.exp(-3.2 * t);
        const valve = Math.sin(2 * Math.PI * 130 * t) * Math.exp(-26 * t) * 0.35;
        return [(lp * 0.82 + valve) * attack * decay, (nR * 0.62 + valve) * attack * decay];
      });
    },
  },
  {
    fileName: "CO2_Jato_Duplo_Show.wav",
    name: "CO2: Rajada Dupla",
    category: "CO2",
    durationHint: "1.6s",
    durationSec: 1.6,
    render: () =>
      makeStereo(1.6, (t, _p, i) => {
        const burst1 = t < 0.55 ? Math.min(1, t * 80) * Math.exp(-4.2 * t) : 0;
        const t2 = t - 0.62;
        const burst2 = t2 >= 0 ? Math.min(1, t2 * 80) * Math.exp(-3.5 * t2) : 0;
        const env = burst1 + burst2;
        return [seededNoise(i, 2) * env * 0.85, seededNoise(i, 5) * env * 0.85];
      }),
  },
  {
    fileName: "CO2_Pressao_Continua.wav",
    name: "CO2: Canhão Contínuo 2.5s",
    category: "CO2",
    durationHint: "2.5s",
    durationSec: 2.5,
    render: () => {
      const pState = { b0: 0, b1: 0, b2: 0 };
      return makeStereo(2.5, (t, _p, i) => {
        const attack = Math.min(1, t * 50);
        const release = t > 2.0 ? Math.max(0, (2.5 - t) / 0.5) : 1;
        const turb = 0.85 + 0.15 * Math.sin(t * 24);
        const hissL = seededNoise(i, 3) * 0.55 + pinkNoise(i, pState, 4) * 0.35;
        const hissR = seededNoise(i, 9) * 0.55 + pinkNoise(i, pState, 4) * 0.35;
        return [hissL * attack * release * turb, hissR * attack * release * turb];
      });
    },
  },
  {
    fileName: "CO2_Plus_Drop_Sub.wav",
    name: "CO2 + Sub Impacto",
    category: "CO2",
    durationHint: "1.8s",
    durationSec: 1.8,
    render: () => {
      let ph = 0;
      return makeStereo(1.8, (t, _p, i) => {
        const freq = 90 * Math.exp(-4 * t) + 38;
        ph += (2 * Math.PI * freq) / SR;
        const sub = Math.sin(ph) * Math.exp(-2.1 * t) * 0.72;
        const cryo = seededNoise(i, 6) * Math.exp(-2.8 * t) * 0.65;
        const att = Math.min(1, t * 90);
        return [(sub + cryo) * att, (sub + seededNoise(i, 12) * Math.exp(-2.8 * t) * 0.65) * att];
      });
    },
  },
  {
    fileName: "CO2_Cryo_Valvula_Alta.wav",
    name: "CO2: Pressão Aguda Stage",
    category: "CO2",
    durationHint: "1.2s",
    durationSec: 1.2,
    render: () => {
      let prev = 0;
      return makeStereo(1.2, (t, _p, i) => {
        const n = seededNoise(i, 13);
        const hp = n - prev * 0.65;
        prev = n;
        const env = Math.min(1, t * 100) * Math.exp(-2.9 * t);
        return [hp * env * 0.78, (hp * 0.9 + seededNoise(i, 14) * 0.25) * env * 0.75];
      });
    },
  },

  // ======================== MÁQUINA DE FOGO / LABAREDA (4) ========================
  {
    fileName: "Fogo_Labareda_Explosao.wav",
    name: "Máq. Fogo: Labareda Punch",
    category: "Máquina de Fogo",
    durationHint: "1.4s",
    durationSec: 1.4,
    render: () => {
      const pState = { b0: 0, b1: 0, b2: 0 };
      let lp = 0;
      return makeStereo(1.4, (t, _p, i) => {
        const ignition = Math.sin(2 * Math.PI * (82 * Math.exp(-7 * t) + 42) * t) * Math.exp(-5 * t) * 0.75;
        const rawFlame = pinkNoise(i, pState, 19);
        lp = lp + 0.09 * (rawFlame - lp);
        const flutter = 0.72 + 0.28 * Math.sin(t * 32 + Math.sin(t * 11));
        const flameEnv = Math.min(1, t * 35) * Math.exp(-2.2 * Math.max(0, t - 0.15));
        const out = ignition + lp * 1.45 * flutter * flameEnv;
        return [out, out * 0.94 + lp * 0.15];
      });
    },
  },
  {
    fileName: "Fogo_Chama_Continua.wav",
    name: "Máq. Fogo: Chama Contínua",
    category: "Máquina de Fogo",
    durationHint: "2.3s",
    durationSec: 2.3,
    render: () => {
      const pL = { b0: 0, b1: 0, b2: 0 };
      const pR = { b0: 0, b1: 0, b2: 0 };
      let lpL = 0;
      let lpR = 0;
      return makeStereo(2.3, (t, _p, i) => {
        lpL = lpL + 0.08 * (pinkNoise(i, pL, 21) - lpL);
        lpR = lpR + 0.08 * (pinkNoise(i, pR, 27) - lpR);
        const env = Math.min(1, t * 18) * (t > 1.8 ? (2.3 - t) / 0.5 : 1);
        const mod = 0.7 + 0.3 * Math.sin(t * 21) * Math.cos(t * 9);
        return [lpL * 1.4 * mod * env, lpR * 1.4 * mod * env];
      });
    },
  },
  {
    fileName: "Fogo_Sopro_Duplo.wav",
    name: "Máq. Fogo: Sopro Duplo",
    category: "Máquina de Fogo",
    durationHint: "1.9s",
    durationSec: 1.9,
    render: () => {
      const pState = { b0: 0, b1: 0, b2: 0 };
      let lp = 0;
      return makeStereo(1.9, (t, _p, i) => {
        lp = lp + 0.11 * (pinkNoise(i, pState, 31) - lp);
        const b1 = t < 0.7 ? Math.min(1, t * 40) * Math.exp(-4.2 * Math.max(0, t - 0.08)) : 0;
        const t2 = t - 0.78;
        const b2 = t2 >= 0 ? Math.min(1, t2 * 40) * Math.exp(-3.4 * Math.max(0, t2 - 0.08)) : 0;
        return lp * 1.5 * (b1 + b2);
      });
    },
  },
  {
    fileName: "Fogo_Ignicao_Piro_Boom.wav",
    name: "Máq. Fogo: Ignição + Grave",
    category: "Máquina de Fogo",
    durationHint: "1.6s",
    durationSec: 1.6,
    render: () => {
      const pState = { b0: 0, b1: 0, b2: 0 };
      let lp = 0;
      let ph = 0;
      return makeStereo(1.6, (t, _p, i) => {
        const f = 110 * Math.exp(-9 * t) + 38;
        ph += (2 * Math.PI * f) / SR;
        const boom = Math.sin(ph) * Math.exp(-3.2 * t) * 0.85;
        lp = lp + 0.1 * (pinkNoise(i, pState, 41) - lp);
        const flame = lp * 1.3 * Math.exp(-2.5 * t);
        return (boom + flame) * Math.min(1, t * 140);
      });
    },
  },

  // ======================== GRITOS & PÚBLICO SHOW (5) ========================
  {
    fileName: "Galera_Vibracao_Arena.wav",
    name: "Público: Vibração Arena Swell",
    category: "Gritos & Público",
    durationHint: "3.5s",
    durationSec: 3.5,
    render: () => {
      const pL = { b0: 0, b1: 0, b2: 0 };
      const pR = { b0: 0, b1: 0, b2: 0 };
      const raw = makeStereo(3.5, (t, prog, i) => {
        const nL = pinkNoise(i, pL, 51);
        const nR = pinkNoise(i, pR, 59);
        const vocalBed =
          Math.sin(2 * Math.PI * 340 * t + Math.sin(t * 7) * 2) * 0.08 +
          Math.sin(2 * Math.PI * 520 * t + Math.cos(t * 5) * 2.5) * 0.07;
        const env = Math.sin(Math.PI * prog);
        const swell = 0.7 + 0.3 * Math.sin(t * 3.1);
        return [(nL * 0.75 + vocalBed) * env * swell, (nR * 0.75 - vocalBed * 0.8) * env * swell];
      });
      return addStereoDelay(raw, 0.14, 0.4);
    },
  },
  {
    fileName: "Galera_Palmas_Show.wav",
    name: "Público: Palmas & Clima",
    category: "Gritos & Público",
    durationHint: "2.8s",
    durationSec: 2.8,
    render: () => {
      const raw = makeStereo(2.8, (t, prog, i) => {
        const beatMod = 0.65 + 0.35 * Math.pow(Math.abs(Math.sin(t * 4.2 * Math.PI)), 3);
        const clapL = Math.abs(seededNoise(i, 61)) > 0.82 ? seededNoise(i, 62) * 0.52 : 0;
        const clapR = Math.abs(seededNoise(i, 65)) > 0.82 ? seededNoise(i, 66) * 0.52 : 0;
        const bed = seededNoise(i, 69) * 0.18;
        const env = Math.min(1, prog * 5) * (t > 2.2 ? (2.8 - t) / 0.6 : 1);
        return [(clapL + bed) * beatMod * env, (clapR + bed) * beatMod * env];
      });
      return addStereoDelay(raw, 0.075, 0.32);
    },
  },
  {
    fileName: "Galera_Coro_Torcida.wav",
    name: "Público: OOOOH Torcida Grave",
    category: "Gritos & Público",
    durationHint: "3.0s",
    durationSec: 3.0,
    render: () => {
      const raw = makeStereo(3.0, (t, prog, i) => {
        const f1 = 196 + Math.sin(t * 4.2) * 3;
        const f2 = 247 + Math.sin(t * 3.7) * 4;
        const f3 = 294 + Math.cos(t * 5.1) * 4;
        const voices =
          Math.sin(2 * Math.PI * f1 * t) * 0.28 +
          Math.sin(2 * Math.PI * f2 * t) * 0.24 +
          Math.sin(2 * Math.PI * f3 * t) * 0.2;
        const breath = seededNoise(i, 71) * 0.16;
        const env = Math.sin(Math.PI * prog);
        return [(voices + breath) * env, (voices * 0.92 - breath) * env];
      });
      return addStereoDelay(raw, 0.12, 0.45);
    },
  },
  {
    fileName: "Galera_Subida_Drop.wav",
    name: "Público: Hype Pré-Drop",
    category: "Gritos & Público",
    durationHint: "2.6s",
    durationSec: 2.6,
    render: () => {
      const pState = { b0: 0, b1: 0, b2: 0 };
      const raw = makeStereo(2.6, (t, prog, i) => {
        const crowd = pinkNoise(i, pState, 77) * (0.4 + 0.6 * prog);
        const cheer = Math.sin(2 * Math.PI * (420 + 260 * prog) * t) * 0.14 * prog;
        const env = Math.pow(prog, 1.15) * (t > 2.45 ? (2.6 - t) / 0.15 : 1);
        return (crowd + cheer) * env;
      });
      return addStereoDelay(raw, 0.09, 0.35);
    },
  },
  {
    fileName: "Galera_Assovio_Euforia.wav",
    name: "Público: Grito + Assovio Show",
    category: "Gritos & Público",
    durationHint: "2.2s",
    durationSec: 2.2,
    render: () => {
      const raw = makeStereo(2.2, (t, prog, i) => {
        const env = Math.sin(Math.PI * prog);
        const w1 = Math.sin(2 * Math.PI * (1680 + Math.sin(t * 14) * 120) * t) * 0.22;
        const w2 = Math.sin(2 * Math.PI * (2120 - t * 180) * t) * 0.15;
        const crowd = seededNoise(i, 83) * 0.32;
        return [(w1 + crowd) * env, (w2 + crowd * 0.9) * env];
      });
      return addStereoDelay(raw, 0.11, 0.38);
    },
  },

  // ======================== TRANSIÇÕES (7) ========================
  {
    fileName: "Trans_Whoosh_Rapido.wav",
    name: "Whoosh Rápido Corte",
    category: "Transições",
    durationHint: "0.7s",
    durationSec: 0.7,
    render: () => {
      let lp = 0;
      return makeStereo(0.7, (_t, prog, i) => {
        const win = Math.sin(Math.PI * prog);
        lp = lp + (0.08 + win * 0.35) * (seededNoise(i, 1) - lp);
        return [lp * win * 1.15, lp * win * (0.85 + 0.3 * prog)];
      });
    },
  },
  {
    fileName: "Trans_Whoosh_Cinema.wav",
    name: "Whoosh Pesado Cinema",
    category: "Transições",
    durationHint: "1.4s",
    durationSec: 1.4,
    render: () => {
      let lp = 0;
      let ph = 0;
      const raw = makeStereo(1.4, (_t, prog, i) => {
        const win = Math.sin(Math.PI * prog);
        lp = lp + (0.04 + win * 0.25) * (seededNoise(i, 4) - lp);
        ph += (2 * Math.PI * (65 + win * 140)) / SR;
        return (lp * 1.2 + Math.sin(ph) * 0.35) * win;
      });
      return addStereoDelay(raw, 0.08, 0.3);
    },
  },
  {
    fileName: "Trans_Whip_Cut.wav",
    name: "Whip Chicote",
    category: "Transições",
    durationHint: "0.45s",
    durationSec: 0.45,
    render: () => {
      let ph = 0;
      let lp = 0;
      return makeStereo(0.45, (_t, prog, i) => {
        ph += (2 * Math.PI * (780 - 540 * prog)) / SR;
        lp = lp + 0.3 * (seededNoise(i, 5) - lp);
        const win = Math.sin(Math.PI * prog);
        return (Math.sin(phaseWrap(ph)) * 0.45 + lp * 0.75) * win;
      });
    },
  },
  {
    fileName: "Trans_Tape_Stop.wav",
    name: "Tape Stop (Freio DJ)",
    category: "Transições",
    durationHint: "1.1s",
    durationSec: 1.1,
    render: () => {
      let ph = 0;
      return makeStereo(1.1, (t, prog) => {
        const freq = Math.max(24, 340 * Math.pow(1 - prog, 1.8));
        ph += (2 * Math.PI * freq) / SR;
        const env = Math.min(1, t * 80) * (1 - prog * 0.85);
        return Math.tanh(1.8 * Math.sin(ph) + 0.6 * Math.sin(ph * 2)) * env * 0.75;
      });
    },
  },
  {
    fileName: "Trans_Glitch_Swipe.wav",
    name: "Glitch Digital Swipe",
    category: "Transições",
    durationHint: "0.55s",
    durationSec: 0.55,
    render: () =>
      makeStereo(0.55, (t, prog, i) => {
        const gate = Math.floor(t * 26) % 2 === 0 ? 1 : 0.2;
        const tone = Math.sin(2 * Math.PI * (900 + Math.sin(t * 95) * 650) * t) * 0.45;
        const bitNoise = seededNoise(i, 22) * 0.55;
        const win = Math.sin(Math.PI * prog);
        return [(tone + bitNoise) * gate * win, (tone * 0.8 - bitNoise) * gate * win];
      }),
  },
  {
    fileName: "Trans_Spin_Back.wav",
    name: "Spin Back Vinil DJ",
    category: "Transições",
    durationHint: "0.85s",
    durationSec: 0.85,
    render: () => {
      let ph = 0;
      return makeStereo(0.85, (t, prog, i) => {
        const freq = 90 + Math.abs(Math.sin(t * 32)) * 900 * (1 - prog * 0.5);
        ph += (2 * Math.PI * freq) / SR;
        const scratch = Math.sin(ph) * 0.55 + seededNoise(i, 17) * 0.3;
        return scratch * (1 - Math.pow(prog, 2)) * Math.min(1, t * 90);
      });
    },
  },
  {
    fileName: "Trans_Reverse_Suck.wav",
    name: "Reverse Air Cut",
    category: "Transições",
    durationHint: "0.9s",
    durationSec: 0.9,
    render: () => {
      let lp = 0;
      return makeStereo(0.9, (t, prog, i) => {
        lp = lp + (0.05 + 0.35 * prog) * (seededNoise(i, 30) - lp);
        const env = Math.pow(prog, 2.4) * (t > 0.87 ? (0.9 - t) / 0.03 : 1);
        return lp * 1.3 * env;
      });
    },
  },

  // ======================== RISERS / SUBIDAS (6) ========================
  {
    fileName: "Riser_Branco_2s.wav",
    name: "Riser Branco 2s",
    category: "Risers",
    durationHint: "2.0s",
    durationSec: 2.0,
    render: () => {
      let lp = 0;
      let ph = 0;
      const raw = makeStereo(2.0, (t, prog, i) => {
        lp = lp + (0.04 + prog * 0.45) * (seededNoise(i, 1) - lp);
        ph += (2 * Math.PI * (140 + 1100 * prog * prog)) / SR;
        const env = Math.pow(prog, 1.4) * (t > 1.92 ? (2.0 - t) / 0.08 : 1);
        return (lp * 0.65 + Math.sin(ph) * 0.35) * env * 0.9;
      });
      return addStereoDelay(raw, 0.05, 0.25);
    },
  },
  {
    fileName: "Riser_Festival_4s.wav",
    name: "Riser Tensão Festival 4s",
    category: "Risers",
    durationHint: "4.0s",
    durationSec: 4.0,
    render: () => {
      let lp = 0;
      let ph = 0;
      const raw = makeStereo(4.0, (t, prog, i) => {
        lp = lp + (0.03 + prog * 0.5) * (seededNoise(i, 2) - lp);
        const freq = 95 * Math.pow(8, prog);
        ph += (2 * Math.PI * freq) / SR;
        const pulse = 0.7 + 0.3 * Math.sin(t * (4 + 28 * prog));
        const env = Math.pow(prog, 1.25) * (t > 3.9 ? (4.0 - t) / 0.1 : 1);
        return [(lp * 0.5 + Math.sin(ph) * 0.45) * pulse * env, (lp * 0.5 + Math.sin(ph * 1.01) * 0.45) * pulse * env];
      });
      return addStereoDelay(raw, 0.08, 0.32);
    },
  },
  {
    fileName: "Riser_Synth_Sweep.wav",
    name: "Riser Synth Sweep",
    category: "Risers",
    durationHint: "1.6s",
    durationSec: 1.6,
    render: () => {
      let ph = 0;
      return makeStereo(1.6, (t, prog) => {
        ph += (2 * Math.PI * 180 * Math.pow(6, prog)) / SR;
        const env = Math.pow(prog, 1.1) * (t > 1.52 ? (1.6 - t) / 0.08 : 1);
        return Math.tanh(1.4 * Math.sin(ph)) * env * 0.75;
      });
    },
  },
  {
    fileName: "Riser_Sirene_Show.wav",
    name: "Riser Sirene Arena",
    category: "Risers",
    durationHint: "2.5s",
    durationSec: 2.5,
    render: () => {
      let ph = 0;
      const raw = makeStereo(2.5, (t, prog) => {
        const freq = 380 + 750 * prog + Math.sin(t * 22) * 55;
        ph += (2 * Math.PI * freq) / SR;
        const env = Math.pow(prog, 0.85) * (t > 2.4 ? (2.5 - t) / 0.1 : 1);
        return Math.tanh(1.9 * Math.sin(ph)) * env * 0.55;
      });
      return addStereoDelay(raw, 0.14, 0.42);
    },
  },
  {
    fileName: "Riser_Snare_Roll.wav",
    name: "Riser Virada Tambor",
    category: "Risers",
    durationHint: "2.4s",
    durationSec: 2.4,
    render: () =>
      makeStereo(2.4, (t, prog, i) => {
        const rate = 4 + 18 * prog * prog;
        const localPhase = (t * rate) % 1;
        const hitEnv = Math.exp(-16 * localPhase);
        const snare = (seededNoise(i, 7) * 0.65 + Math.sin(2 * Math.PI * 195 * t) * 0.35) * hitEnv;
        return snare * (0.35 + 0.65 * prog) * (t > 2.34 ? (2.4 - t) / 0.06 : 1);
      }),
  },
  {
    fileName: "Riser_Bass_Subida.wav",
    name: "Riser Sub Grave Crescente",
    category: "Risers",
    durationHint: "2.2s",
    durationSec: 2.2,
    render: () => {
      let ph = 0;
      return makeStereo(2.2, (t, prog) => {
        ph += (2 * Math.PI * (38 + 92 * prog * prog)) / SR;
        const env = Math.pow(prog, 1.3) * (t > 2.12 ? (2.2 - t) / 0.08 : 1);
        return Math.tanh(2.1 * Math.sin(ph)) * env * 0.88;
      });
    },
  },

  // ======================== BUMBO & BASS / DROPS (6) ========================
  {
    fileName: "Bumbo_808_Longo.wav",
    name: "Bumbo 808 Longo Drop",
    category: "Bumbo & Bass",
    durationHint: "1.8s",
    durationSec: 1.8,
    render: () => {
      let ph = 0;
      return makeStereo(1.8, (t) => {
        const freq = 125 * Math.exp(-3.0 * t) + 35;
        ph += (2 * Math.PI * freq) / SR;
        return Math.tanh(1.6 * Math.sin(ph)) * Math.min(1, t * 140) * Math.exp(-1.55 * t) * 0.94;
      });
    },
  },
  {
    fileName: "Bumbo_Punch_Seco.wav",
    name: "Bumbo Punch Seco Show",
    category: "Bumbo & Bass",
    durationHint: "0.45s",
    durationSec: 0.45,
    render: () => {
      let ph = 0;
      return makeStereo(0.45, (t, _p, i) => {
        ph += (2 * Math.PI * (185 * Math.exp(-24 * t) + 48)) / SR;
        const click = seededNoise(i, 3) * Math.exp(-90 * t) * 0.35;
        return Math.tanh(1.9 * Math.sin(ph)) * Math.exp(-6.5 * t) * 0.92 + click;
      });
    },
  },
  {
    fileName: "Bumbo_Sub_Hit.wav",
    name: "Bass Sub Hit 52Hz",
    category: "Bumbo & Bass",
    durationHint: "1.1s",
    durationSec: 1.1,
    render: () => {
      let ph = 0;
      return makeStereo(1.1, (t) => {
        ph += (2 * Math.PI * 52) / SR;
        return Math.tanh(2.4 * Math.sin(ph)) * Math.min(1, t * 100) * Math.exp(-2.6 * t) * 0.9;
      });
    },
  },
  {
    fileName: "Bumbo_Arena_Boom.wav",
    name: "Arena Drop Boom",
    category: "Bumbo & Bass",
    durationHint: "2.2s",
    durationSec: 2.2,
    render: () => {
      let ph = 0;
      const raw = makeStereo(2.2, (t, _p, i) => {
        ph += (2 * Math.PI * (95 * Math.exp(-2.5 * t) + 36)) / SR;
        const noise = seededNoise(i, 4) * Math.exp(-6 * t) * 0.45;
        const sub = Math.sin(ph) * Math.exp(-1.2 * t) * 0.85;
        return (sub + noise) * Math.min(1, t * 150) * (t > 2.0 ? (2.2 - t) / 0.2 : 1);
      });
      return addStereoDelay(raw, 0.065, 0.35);
    },
  },
  {
    fileName: "Bumbo_808_Slide.wav",
    name: "808 Sub Slide Descida",
    category: "Bumbo & Bass",
    durationHint: "1.5s",
    durationSec: 1.5,
    render: () => {
      let ph = 0;
      return makeStereo(1.5, (t, prog) => {
        const freq = 95 - 60 * prog;
        ph += (2 * Math.PI * freq) / SR;
        return Math.tanh(2.0 * Math.sin(ph)) * Math.min(1, t * 120) * Math.exp(-1.9 * t) * 0.9;
      });
    },
  },
  {
    fileName: "Bumbo_Double_Kick.wav",
    name: "Bumbo Duplo Pré-Drop",
    category: "Bumbo & Bass",
    durationHint: "0.95s",
    durationSec: 0.95,
    render: () => {
      let ph1 = 0;
      let ph2 = 0;
      return makeStereo(0.95, (t) => {
        ph1 += (2 * Math.PI * (170 * Math.exp(-20 * t) + 46)) / SR;
        const k1 = Math.sin(ph1) * Math.exp(-7 * t) * 0.85;
        const t2 = Math.max(0, t - 0.36);
        ph2 += (2 * Math.PI * (190 * Math.exp(-20 * t2) + 44)) / SR;
        const k2 = t >= 0.36 ? Math.sin(ph2) * Math.exp(-5.5 * t2) * 0.95 : 0;
        return Math.tanh(1.5 * (k1 + k2));
      });
    },
  },

  // ======================== IMPACTOS (4) ========================
  {
    fileName: "Impacto_Cinema_Hit.wav",
    name: "Impacto Cinético Grave",
    category: "Impactos",
    durationHint: "1.4s",
    durationSec: 1.4,
    render: () => {
      let ph = 0;
      const raw = makeStereo(1.4, (t, _p, i) => {
        ph += (2 * Math.PI * (150 * Math.exp(-8 * t) + 38)) / SR;
        const burst = seededNoise(i, 9) * Math.exp(-10 * t) * 0.6;
        return (Math.sin(ph) * Math.exp(-2.2 * t) * 0.82 + burst) * Math.min(1, t * 200);
      });
      return addStereoDelay(raw, 0.055, 0.32);
    },
  },
  {
    fileName: "Impacto_Braam_Trailer.wav",
    name: "Braam Épico Show",
    category: "Impactos",
    durationHint: "2.4s",
    durationSec: 2.4,
    render: () => {
      const raw = makeStereo(2.4, (t) => {
        const s1 = Math.sin(2 * Math.PI * 55 * t) * 0.55;
        const s2 = Math.sin(2 * Math.PI * 110.4 * t) * 0.35;
        const s3 = Math.sin(2 * Math.PI * 165 * t) * 0.2;
        const env = Math.min(1, t * 22) * Math.exp(-1.1 * Math.max(0, t - 0.3));
        return Math.tanh(2.5 * (s1 + s2 + s3)) * env * 0.85;
      });
      return addStereoDelay(raw, 0.11, 0.38);
    },
  },
  {
    fileName: "Impacto_Slam_Palco.wav",
    name: "Slam Metálico Palco",
    category: "Impactos",
    durationHint: "1.2s",
    durationSec: 1.2,
    render: () => {
      const raw = makeStereo(1.2, (t, _p, i) => {
        const metal =
          Math.sin(2 * Math.PI * 210 * t) * 0.35 +
          Math.sin(2 * Math.PI * 337 * t) * 0.28 +
          Math.sin(2 * Math.PI * 518 * t) * 0.2;
        const crash = seededNoise(i, 44) * Math.exp(-6 * t) * 0.5;
        return (metal * Math.exp(-3.4 * t) + crash) * Math.min(1, t * 220);
      });
      return addStereoDelay(raw, 0.07, 0.35);
    },
  },
  {
    fileName: "Impacto_Camera_Flash.wav",
    name: "Flash Câmera + Click",
    category: "Impactos",
    durationHint: "0.35s",
    durationSec: 0.35,
    render: () =>
      makeStereo(0.35, (t, _p, i) => {
        const click = seededNoise(i, 5) * Math.exp(-28 * t) * 0.85;
        const ping = Math.sin(2 * Math.PI * 1950 * t) * Math.exp(-26 * t) * 0.4;
        return click + ping;
      }),
  },
];

function phaseWrap(ph: number): number {
  return ph % (2 * Math.PI);
}

function getBuiltinSfxDir(): string {
  const distCandidate = path.join(__dirname, "..", "..", "assets", "sfx");
  if (fs.existsSync(path.join(__dirname, "..", "..", "package.json"))) {
    return distCandidate;
  }
  return path.join(process.cwd(), "assets", "sfx");
}

let ensurePromise: Promise<void> | null = null;

export async function ensureBuiltinSfxPack(): Promise<string> {
  const dir = getBuiltinSfxDir();
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await mkdir(dir, { recursive: true });
      for (const spec of BUILTIN_SPECS) {
        const target = path.join(dir, spec.fileName);
        if (!fs.existsSync(target)) {
          const channels = spec.render(Math.floor(spec.durationSec * SR), SR);
          await writeWavFile(target, SR, channels);
        }
      }
    })();
  }
  await ensurePromise;
  return dir;
}

const AUDIO_EXT_RE = /\.(wav|mp3|m4a|aac|ogg|flac)$/i;

async function scanCustomSfxRecursive(
  rootDir: string,
  currentDir: string,
  depth: number,
  outItems: SfxItem[],
  folderSet: Set<string>
): Promise<void> {
  if (depth > 4) return;
  const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await scanCustomSfxRecursive(rootDir, full, depth + 1, outItems, folderSet);
    } else if (entry.isFile() && AUDIO_EXT_RE.test(entry.name)) {
      const relDir = path.relative(rootDir, currentDir);
      const subfolder = !relDir || relDir === "." ? "Raiz" : relDir.split(path.sep)[0];
      folderSet.add(subfolder);
      outItems.push({
        id: `custom:${relDir ? `${relDir}/` : ""}${entry.name}`,
        name: path.basename(entry.name, path.extname(entry.name)),
        category: "Minha Pasta",
        subfolder,
        filePath: full,
        durationHint: subfolder === "Raiz" ? "Minha Pasta" : subfolder,
      });
    }
  }
}

export async function listSfxItems(customDir?: string): Promise<SfxListResponse> {
  const dir = await ensureBuiltinSfxPack();
  const items: SfxItem[] = BUILTIN_SPECS.map((s) => ({
    id: `builtin:${s.fileName}`,
    name: s.name,
    category: s.category,
    filePath: path.join(dir, s.fileName),
    durationHint: s.durationHint,
  }));

  const effectiveDir = (customDir && customDir.trim()) || getLibraryPrefsSync().customSfxDir;
  const folderSet = new Set<string>();
  if (effectiveDir && fs.existsSync(effectiveDir)) {
    await scanCustomSfxRecursive(effectiveDir, effectiveDir, 0, items, folderSet);
  }

  return {
    items,
    customFolders: Array.from(folderSet).sort((a, b) => a.localeCompare(b, "pt-BR")),
  };
}
