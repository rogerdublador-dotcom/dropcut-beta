Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Collections.Concurrent;

public static class StdinQueue {
  private static readonly ConcurrentQueue<string> Queue = new ConcurrentQueue<string>();
  public static void Start() {
    var t = new Thread(() => {
      try {
        using (var sr = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
          string line;
          while ((line = sr.ReadLine()) != null) {
            Queue.Enqueue(line);
          }
        }
      } catch {}
      Queue.Enqueue("__EOF__");
    });
    t.IsBackground = true;
    t.Start();
  }
  public static string TryDequeue() {
    string val;
    return Queue.TryDequeue(out val) ? val : null;
  }
}

public sealed class RtBiquadFilter {
  private double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  private double z1L = 0, z2L = 0, z1R = 0, z2R = 0;
  private readonly object sync = new object();

  public void SetFlat() {
    lock (sync) { b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0; }
  }

  public void SetPeaking(double sr, double freq, double q, double gainDb) {
    if (Math.Abs(gainDb) < 0.05) { SetFlat(); return; }
    double A = Math.Pow(10.0, gainDb / 40.0);
    double w0 = 2.0 * Math.PI * freq / sr;
    double cosW0 = Math.Cos(w0);
    double alpha = Math.Sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha / A;
    double b0n = (1.0 + alpha * A) / a0;
    double b1n = (-2.0 * cosW0) / a0;
    double b2n = (1.0 - alpha * A) / a0;
    double a1n = (-2.0 * cosW0) / a0;
    double a2n = (1.0 - alpha / A) / a0;
    lock (sync) { b0 = b0n; b1 = b1n; b2 = b2n; a1 = a1n; a2 = a2n; }
  }

  public void SetHighPass(double sr, double freq, double q) {
    double w0 = 2.0 * Math.PI * freq / sr;
    double cosW0 = Math.Cos(w0);
    double alpha = Math.Sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha;
    double b0n = ((1.0 + cosW0) * 0.5) / a0;
    double b1n = (-(1.0 + cosW0)) / a0;
    double b2n = ((1.0 + cosW0) * 0.5) / a0;
    double a1n = (-2.0 * cosW0) / a0;
    double a2n = (1.0 - alpha) / a0;
    lock (sync) { b0 = b0n; b1 = b1n; b2 = b2n; a1 = a1n; a2 = a2n; }
  }

  public void SetLowPass(double sr, double freq, double q) {
    double w0 = 2.0 * Math.PI * freq / sr;
    double cosW0 = Math.Cos(w0);
    double alpha = Math.Sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha;
    double b0n = ((1.0 - cosW0) * 0.5) / a0;
    double b1n = (1.0 - cosW0) / a0;
    double b2n = ((1.0 - cosW0) * 0.5) / a0;
    double a1n = (-2.0 * cosW0) / a0;
    double a2n = (1.0 - alpha) / a0;
    lock (sync) { b0 = b0n; b1 = b1n; b2 = b2n; a1 = a1n; a2 = a2n; }
  }

  public void Reset() {
    lock (sync) { z1L = z2L = z1R = z2R = 0; }
  }

  public void Process(ref double l, ref double r) {
    double lb0, lb1, lb2, la1, la2;
    lock (sync) { lb0 = b0; lb1 = b1; lb2 = b2; la1 = a1; la2 = a2; }
    if (lb0 == 1 && lb1 == 0 && lb2 == 0 && la1 == 0 && la2 == 0) return;
    double outL = lb0 * l + z1L;
    z1L = lb1 * l - la1 * outL + z2L;
    z2L = lb2 * l - la2 * outL;
    l = outL;

    double outR = lb0 * r + z1R;
    z1R = lb1 * r - la1 * outR + z2R;
    z2R = lb2 * r - la2 * outR;
    r = outR;
  }
}

public sealed class WaveOutPlayer {
  [StructLayout(LayoutKind.Sequential)]
  private struct WAVEFORMATEX {
    public ushort wFormatTag;
    public ushort nChannels;
    public uint nSamplesPerSec;
    public uint nAvgBytesPerSec;
    public ushort nBlockAlign;
    public ushort wBitsPerSample;
    public ushort cbSize;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct WAVEHDR {
    public IntPtr lpData;
    public uint dwBufferLength;
    public uint dwBytesRecorded;
    public IntPtr dwUser;
    public uint dwFlags;
    public uint dwLoops;
    public IntPtr lpNext;
    public IntPtr reserved;
  }

  [DllImport("winmm.dll")] private static extern int waveOutOpen(out IntPtr hWaveOut, int uDeviceID, ref WAVEFORMATEX lpFormat, IntPtr dwCallback, IntPtr dwInstance, int dwFlags);
  [DllImport("winmm.dll")] private static extern int waveOutClose(IntPtr hWaveOut);
  [DllImport("winmm.dll")] private static extern int waveOutReset(IntPtr hWaveOut);
  [DllImport("winmm.dll")] private static extern int waveOutPrepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, int uSize);
  [DllImport("winmm.dll")] private static extern int waveOutUnprepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, int uSize);
  [DllImport("winmm.dll")] private static extern int waveOutWrite(IntPtr hWaveOut, IntPtr lpWaveOutHdr, int uSize);

  private const int WHDR_DONE = 0x00000001;
  private const int SAMPLE_RATE = 44100;
  private const int CHANNELS = 2;
  private const int CHUNK_FRAMES = 1536; // ~34.8 ms real-time latency

  public sealed class TrackData {
    public string Key;
    public short[] Samples;
    public int Frames;
    public double Volume;
  }

  private readonly object stateLock = new object();
  private readonly List<TrackData> tracks = new List<TrackData>();
  private readonly RtBiquadFilter[] eqBands = new RtBiquadFilter[5];
  private readonly RtBiquadFilter preHp = new RtBiquadFilter();
  private readonly RtBiquadFilter preLp = new RtBiquadFilter();
  private readonly RtBiquadFilter fx1 = new RtBiquadFilter();
  private readonly RtBiquadFilter fx2 = new RtBiquadFilter();

  private string eqTargetKey = "full";
  private double delayMix = 0.0;
  private int delayFrames = 11466;
  private double reverbMix = 0.0;
  private readonly double[] delayBufL = new double[44100];
  private readonly double[] delayBufR = new double[44100];
  private int delayCursor = 0;

  private volatile bool isPlaying = false;
  private volatile bool stopSignal = false;
  private Thread audioThread = null;
  private int currentFrame = 0;
  private int maxFrames = 0;

  public WaveOutPlayer() {
    for (int i = 0; i < 5; i++) eqBands[i] = new RtBiquadFilter();
  }

  public static short[] ReadWavStereo44k(string path, out int frames) {
    byte[] raw = File.ReadAllBytes(path);
    int pos = 12;
    int dataOffset = 44;
    int dataLen = Math.Max(0, raw.Length - 44);
    while (pos + 8 <= raw.Length) {
      string id = Encoding.ASCII.GetString(raw, pos, 4);
      int sz = BitConverter.ToInt32(raw, pos + 4);
      if (id == "data") {
        dataOffset = pos + 8;
        dataLen = Math.Min(sz, raw.Length - dataOffset);
        break;
      }
      pos += 8 + sz + (sz % 2);
    }
    int sampleCount = Math.Max(0, dataLen / 2);
    short[] pcm = new short[sampleCount];
    Buffer.BlockCopy(raw, dataOffset, pcm, 0, sampleCount * 2);
    frames = sampleCount / 2;
    return pcm;
  }

  public void LoadTracks(List<TrackData> newTracks) {
    Stop();
    lock (stateLock) {
      tracks.Clear();
      tracks.AddRange(newTracks);
      maxFrames = 0;
      foreach (var t in tracks) {
        if (t.Frames > maxFrames) maxFrames = t.Frames;
      }
      currentFrame = 0;
      Array.Clear(delayBufL, 0, delayBufL.Length);
      Array.Clear(delayBufR, 0, delayBufR.Length);
    }
    for (int i = 0; i < 5; i++) eqBands[i].Reset();
    preHp.Reset(); preLp.Reset(); fx1.Reset(); fx2.Reset();
  }

  public void SetVolumes(Dictionary<string, double> vols) {
    lock (stateLock) {
      foreach (var t in tracks) {
        if (vols.ContainsKey(t.Key)) {
          t.Volume = Math.Max(0.0, Math.Min(1.0, vols[t.Key]));
        }
      }
    }
  }

  public void SetEq(double g60, double g250, double g1k, double g4k, double g10k, string preset, string targetKey) {
    eqBands[0].SetPeaking(SAMPLE_RATE, 60.0, 1.0, g60);
    eqBands[1].SetPeaking(SAMPLE_RATE, 250.0, 1.1, g250);
    eqBands[2].SetPeaking(SAMPLE_RATE, 1000.0, 1.1, g1k);
    eqBands[3].SetPeaking(SAMPLE_RATE, 4000.0, 1.2, g4k);
    eqBands[4].SetPeaking(SAMPLE_RATE, 10000.0, 1.3, g10k);

    preHp.SetFlat(); preLp.SetFlat(); fx1.SetFlat(); fx2.SetFlat();
    double newDelayMix = 0.0, newRevMix = 0.0;

    if (preset == "voz-radio") {
      preHp.SetHighPass(SAMPLE_RATE, 380.0, 0.707);
      preLp.SetLowPass(SAMPLE_RATE, 2400.0, 0.707);
    } else if (preset == "presenca-vocal") {
      preHp.SetHighPass(SAMPLE_RATE, 90.0, 0.707);
      fx1.SetPeaking(SAMPLE_RATE, 3200.0, 1.2, 4.5);
      fx2.SetPeaking(SAMPLE_RATE, 9000.0, 1.4, 3.2);
    } else if (preset == "bass-punch") {
      fx1.SetPeaking(SAMPLE_RATE, 65.0, 1.1, 6.5);
      fx2.SetPeaking(SAMPLE_RATE, 125.0, 1.2, 3.5);
    } else if (preset == "limpar-abafado") {
      preHp.SetHighPass(SAMPLE_RATE, 100.0, 0.707);
      fx1.SetPeaking(SAMPLE_RATE, 260.0, 1.2, -4.0);
      fx2.SetPeaking(SAMPLE_RATE, 4500.0, 1.3, 3.8);
    } else if (preset == "delay-show") {
      newDelayMix = 0.42;
      delayFrames = 11466;
    } else if (preset == "reverb-palco") {
      newRevMix = 0.48;
    }

    lock (stateLock) {
      eqTargetKey = string.IsNullOrEmpty(targetKey) ? "full" : targetKey;
      delayMix = newDelayMix;
      reverbMix = newRevMix;
    }
  }

  public void Play(double? fromSec) {
    if (maxFrames <= 0) return;
    if (fromSec.HasValue) {
      Seek(fromSec.Value);
    }
    if (isPlaying) return;

    stopSignal = false;
    isPlaying = true;
    audioThread = new Thread(AudioLoop);
    audioThread.IsBackground = true;
    audioThread.Priority = ThreadPriority.AboveNormal;
    audioThread.Start();
  }

  public void Pause() {
    StopWorker(false);
  }

  public void Stop() {
    StopWorker(true);
  }

  public void Seek(double seconds) {
    bool wasPlaying = isPlaying;
    if (wasPlaying) StopWorker(false);
    lock (stateLock) {
      int f = (int)(Math.Max(0.0, seconds) * SAMPLE_RATE);
      currentFrame = Math.Max(0, Math.Min(maxFrames, f));
      Array.Clear(delayBufL, 0, delayBufL.Length);
      Array.Clear(delayBufR, 0, delayBufR.Length);
    }
    for (int i = 0; i < 5; i++) eqBands[i].Reset();
    preHp.Reset(); preLp.Reset(); fx1.Reset(); fx2.Reset();
    if (wasPlaying) Play(null);
  }

  private void StopWorker(bool resetPos) {
    stopSignal = true;
    isPlaying = false;
    if (audioThread != null && audioThread.IsAlive) {
      audioThread.Join(800);
    }
    audioThread = null;
    if (resetPos) {
      lock (stateLock) { currentFrame = 0; }
    }
  }

  public void GetStatus(out bool loaded, out bool playing, out double posSec, out double durSec, out Dictionary<string, double> vols) {
    lock (stateLock) {
      loaded = tracks.Count > 0;
      playing = isPlaying;
      posSec = Math.Round((double)currentFrame / SAMPLE_RATE, 3);
      durSec = Math.Round((double)maxFrames / SAMPLE_RATE, 3);
      vols = new Dictionary<string, double>();
      foreach (var t in tracks) vols[t.Key] = t.Volume;
    }
  }

  private void ApplyFilterPipeline(ref double l, ref double r, double dMix, double rMix) {
    for (int b = 0; b < 5; b++) eqBands[b].Process(ref l, ref r);
    preHp.Process(ref l, ref r);
    preLp.Process(ref l, ref r);
    fx1.Process(ref l, ref r);
    fx2.Process(ref l, ref r);

    if (dMix > 0.01 || rMix > 0.01) {
      int bufLen = delayBufL.Length;
      double wetL = 0, wetR = 0;
      if (dMix > 0.01) {
        int idx1 = (delayCursor - delayFrames + bufLen) % bufLen;
        int idx2 = (delayCursor - delayFrames * 2 + bufLen) % bufLen;
        wetL = delayBufL[idx1] * dMix + delayBufL[idx2] * (dMix * 0.45);
        wetR = delayBufR[idx1] * dMix + delayBufR[idx2] * (dMix * 0.45);
      } else {
        int r1 = (delayCursor - 1852 + bufLen) % bufLen;
        int r2 = (delayCursor - 3263 + bufLen) % bufLen;
        int r3 = (delayCursor - 5204 + bufLen) % bufLen;
        wetL = (delayBufL[r1] + delayBufR[r2] * 0.72 + delayBufL[r3] * 0.45) * (rMix * 0.55);
        wetR = (delayBufR[r1] + delayBufL[r2] * 0.72 + delayBufR[r3] * 0.45) * (rMix * 0.55);
      }
      delayBufL[delayCursor] = l + wetL * 0.3;
      delayBufR[delayCursor] = r + wetR * 0.3;
      delayCursor = (delayCursor + 1) % bufLen;
      l = l * 0.88 + wetL;
      r = r * 0.88 + wetR;
    }
  }

  private void AudioLoop() {
    IntPtr hWave = IntPtr.Zero;
    WAVEFORMATEX fmt = new WAVEFORMATEX {
      wFormatTag = 1,
      nChannels = CHANNELS,
      nSamplesPerSec = SAMPLE_RATE,
      wBitsPerSample = 16,
      nBlockAlign = 4,
      nAvgBytesPerSec = SAMPLE_RATE * 4,
      cbSize = 0
    };

    if (waveOutOpen(out hWave, -1, ref fmt, IntPtr.Zero, IntPtr.Zero, 0) != 0 || hWave == IntPtr.Zero) {
      isPlaying = false;
      return;
    }

    const int BUF_COUNT = 3;
    int byteLen = CHUNK_FRAMES * 4;
    IntPtr[] dataPtrs = new IntPtr[BUF_COUNT];
    IntPtr[] hdrPtrs = new IntPtr[BUF_COUNT];
    int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
    short[] mixShorts = new short[CHUNK_FRAMES * 2];

    for (int i = 0; i < BUF_COUNT; i++) {
      dataPtrs[i] = Marshal.AllocHGlobal(byteLen);
      WAVEHDR hdr = new WAVEHDR { lpData = dataPtrs[i], dwBufferLength = (uint)byteLen, dwFlags = WHDR_DONE };
      hdrPtrs[i] = Marshal.AllocHGlobal(hdrSize);
      Marshal.StructureToPtr(hdr, hdrPtrs[i], false);
    }

    int bufIdx = 0;
    try {
      while (!stopSignal) {
        WAVEHDR curHdr = (WAVEHDR)Marshal.PtrToStructure(hdrPtrs[bufIdx], typeof(WAVEHDR));
        if ((curHdr.dwFlags & WHDR_DONE) == 0) {
          Thread.Sleep(5);
          continue;
        }
        waveOutUnprepareHeader(hWave, hdrPtrs[bufIdx], hdrSize);

        int framesToFill = 0;
        lock (stateLock) {
          if (currentFrame >= maxFrames) {
            isPlaying = false;
            currentFrame = 0;
            break;
          }
          framesToFill = Math.Min(CHUNK_FRAMES, maxFrames - currentFrame);
          int startF = currentFrame;
          string target = eqTargetKey;
          double dMix = delayMix;
          double rMix = reverbMix;
          bool targetMatchedInTracks = false;
          if (target != "full") {
            foreach (var t in tracks) { if (t.Key == target) { targetMatchedInTracks = true; break; } }
          }

          for (int f = 0; f < framesToFill; f++) {
            int pos = startF + f;
            double sumL = 0.0, sumR = 0.0;
            for (int ti = 0; ti < tracks.Count; ti++) {
              var t = tracks[ti];
              if (pos >= t.Frames || t.Volume <= 0.001) continue;
              double sl = t.Samples[pos * 2] / 32768.0 * t.Volume;
              double sr = t.Samples[pos * 2 + 1] / 32768.0 * t.Volume;
              if (targetMatchedInTracks && t.Key == target) {
                ApplyFilterPipeline(ref sl, ref sr, dMix, rMix);
              }
              sumL += sl;
              sumR += sr;
            }
            if (!targetMatchedInTracks) {
              ApplyFilterPipeline(ref sumL, ref sumR, dMix, rMix);
            }
            if (sumL > 0.96) sumL = 0.96 + 0.03 * Math.Tanh((sumL - 0.96) * 5.0);
            if (sumL < -0.96) sumL = -0.96 + 0.03 * Math.Tanh((sumL + 0.96) * 5.0);
            if (sumR > 0.96) sumR = 0.96 + 0.03 * Math.Tanh((sumR - 0.96) * 5.0);
            if (sumR < -0.96) sumR = -0.96 + 0.03 * Math.Tanh((sumR + 0.96) * 5.0);
            mixShorts[f * 2] = (short)Math.Max(-32767, Math.Min(32767, (int)(sumL * 32767.0)));
            mixShorts[f * 2 + 1] = (short)Math.Max(-32767, Math.Min(32767, (int)(sumR * 32767.0)));
          }
          currentFrame = startF + framesToFill;
        }

        if (framesToFill < CHUNK_FRAMES) {
          Array.Clear(mixShorts, framesToFill * 2, (CHUNK_FRAMES - framesToFill) * 2);
        }

        Marshal.Copy(mixShorts, 0, dataPtrs[bufIdx], CHUNK_FRAMES * 2);
        WAVEHDR nextHdr = new WAVEHDR { lpData = dataPtrs[bufIdx], dwBufferLength = (uint)(framesToFill * 4), dwFlags = 0 };
        Marshal.StructureToPtr(nextHdr, hdrPtrs[bufIdx], false);
        waveOutPrepareHeader(hWave, hdrPtrs[bufIdx], hdrSize);
        waveOutWrite(hWave, hdrPtrs[bufIdx], hdrSize);
        bufIdx = (bufIdx + 1) % BUF_COUNT;
      }

      if (!stopSignal) {
        Thread.Sleep(120);
      }
    } finally {
      waveOutReset(hWave);
      for (int i = 0; i < BUF_COUNT; i++) {
        waveOutUnprepareHeader(hWave, hdrPtrs[i], hdrSize);
        Marshal.FreeHGlobal(hdrPtrs[i]);
        Marshal.FreeHGlobal(dataPtrs[i]);
      }
      waveOutClose(hWave);
      isPlaying = false;
    }
  }
}
"@

$ErrorActionPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[StdinQueue]::Start()

$engine = New-Object WaveOutPlayer

function Emit-State([string]$reqId = "") {
  [bool]$ld = $false
  [bool]$pl = $false
  [double]$ps = 0.0
  [double]$ds = 0.0
  [System.Collections.Generic.Dictionary[string, double]]$vs = $null
  $engine.GetStatus([ref]$ld, [ref]$pl, [ref]$ps, [ref]$ds, [ref]$vs)

  $volsOut = @{}
  if ($null -ne $vs) {
    foreach ($kv in $vs.GetEnumerator()) {
      $volsOut[$kv.Key] = $kv.Value
    }
  }

  $obj = @{
    type = "state"
    reqId = $reqId
    loaded = $ld
    isPlaying = $pl
    positionSeconds = $ps
    durationSeconds = $ds
    volumes = $volsOut
  }
  [Console]::WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

$lastEmit = [Diagnostics.Stopwatch]::StartNew()
$wasPlaying = $false
[Console]::WriteLine('{"type":"ready"}')
[Console]::Out.Flush()

while ($true) {
  while ($null -ne ($line = [StdinQueue]::TryDequeue())) {
    if ($line -eq "__EOF__") {
      $engine.Stop()
      exit 0
    }
    if (-not [string]::IsNullOrWhiteSpace($line)) {
      try {
        $cmd = $line | ConvertFrom-Json
        $rid = if ($null -ne $cmd.reqId) { [string]$cmd.reqId } else { "" }
        switch ($cmd.cmd) {
          "load" {
            $list = New-Object 'System.Collections.Generic.List[WaveOutPlayer+TrackData]'
            foreach ($tr in $cmd.tracks) {
              [int]$fr = 0
              $pcm = [WaveOutPlayer]::ReadWavStereo44k([string]$tr.filePath, [ref]$fr)
              $td = New-Object WaveOutPlayer+TrackData
              $td.Key = [string]$tr.key
              $td.Samples = $pcm
              $td.Frames = $fr
              $td.Volume = [Math]::Max(0.0, [Math]::Min(1.0, [double]$tr.volume))
              $list.Add($td)
            }
            $engine.LoadTracks($list)
            $script:wasPlaying = $false
            Emit-State $rid
          }
          "play" {
            if ($null -ne $cmd.seconds) {
              $engine.Play([double]$cmd.seconds)
            } else {
              $engine.Play($null)
            }
            $script:wasPlaying = $true
            Emit-State $rid
          }
          "pause" {
            $engine.Pause()
            $script:wasPlaying = $false
            Emit-State $rid
          }
          "stop" {
            $engine.Stop()
            $script:wasPlaying = $false
            Emit-State $rid
          }
          "seek" {
            $engine.Seek([double]$cmd.seconds)
            Emit-State $rid
          }
          "volumes" {
            $dict = New-Object 'System.Collections.Generic.Dictionary[string, double]'
            foreach ($prop in $cmd.volumes.PSObject.Properties) {
              $dict[$prop.Name] = [double]$prop.Value
            }
            $engine.SetVolumes($dict)
            Emit-State $rid
          }
          "eq" {
            $g60 = if ($null -ne $cmd.eq.low60) { [double]$cmd.eq.low60 } else { 0.0 }
            $g250 = if ($null -ne $cmd.eq.lowMid250) { [double]$cmd.eq.lowMid250 } else { 0.0 }
            $g1k = if ($null -ne $cmd.eq.mid1k) { [double]$cmd.eq.mid1k } else { 0.0 }
            $g4k = if ($null -ne $cmd.eq.highMid4k) { [double]$cmd.eq.highMid4k } else { 0.0 }
            $g10k = if ($null -ne $cmd.eq.air10k) { [double]$cmd.eq.air10k } else { 0.0 }
            $preset = if ($null -ne $cmd.preset) { [string]$cmd.preset } else { "custom" }
            $targetKey = if ($null -ne $cmd.targetKey) { [string]$cmd.targetKey } else { "full" }
            $engine.SetEq($g60, $g250, $g1k, $g4k, $g10k, $preset, $targetKey)
            Emit-State $rid
          }
          "quit" {
            $engine.Stop()
            exit 0
          }
        }
      } catch {
        $errObj = @{ type = "error"; error = $_.Exception.Message }
        [Console]::WriteLine(($errObj | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
      }
    }
  }

  if ($lastEmit.ElapsedMilliseconds -ge 150) {
    $lastEmit.Restart()
    [bool]$ld = $false; [bool]$pl = $false; [double]$ps = 0; [double]$ds = 0; $vs = $null
    $engine.GetStatus([ref]$ld, [ref]$pl, [ref]$ps, [ref]$ds, [ref]$vs)
    if ($pl -or $script:wasPlaying) {
      $script:wasPlaying = $pl
      Emit-State ""
    }
  }

  Start-Sleep -Milliseconds 15
}
