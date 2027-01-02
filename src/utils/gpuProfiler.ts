export type ProfilePassName =
  | 'shadowMaps'
  | 'mainScene'
  | 'skyClouds'
  | 'ssr'
  | 'bloom'
  | 'motionBlur'
  | 'ambientOcclusion'
  | 'mirrors'
  | 'otherPost'
  | 'hud';

export const PASS_LABELS: Record<ProfilePassName, string> = {
  shadowMaps: 'Shadow Maps',
  mainScene: 'Main Scene',
  skyClouds: 'Sky / Volumetric Clouds',
  ssr: 'SSR (Half-Res)',
  bloom: 'Bloom',
  motionBlur: 'Motion Blur',
  ambientOcclusion: 'Ambient Occlusion (GTAO)',
  mirrors: 'Wing Mirrors',
  otherPost: 'Other Post-Processing',
  hud: 'HUD / Telemetry',
};

interface PendingQuery {
  pass: ProfilePassName;
  query: WebGLQuery;
}

export interface GpuProfiler {
  gpuTimerAvailable: boolean;
  beginPass: (pass: ProfilePassName) => void;
  endPass: () => void;
  endFrame: () => void;
  getPassGpuMs: (pass: ProfilePassName) => number;
  getPassCpuMs: (pass: ProfilePassName) => number;
  getTotalGpuMs: () => number;
  dispose: () => void;
}

const ALL_PASSES: ProfilePassName[] = [
  'shadowMaps',
  'mainScene',
  'skyClouds',
  'ssr',
  'bloom',
  'motionBlur',
  'ambientOcclusion',
  'mirrors',
  'otherPost',
  'hud',
];

export function createGpuProfiler(
  gl: WebGLRenderingContext | WebGL2RenderingContext | null
): GpuProfiler {
  const isWebGL2 =
    typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const gl2 = isWebGL2 ? (gl as WebGL2RenderingContext) : null;
  const ext = gl2 ? gl2.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const gpuTimerAvailable = Boolean(gl2 && ext);

  const passGpuMs: Record<ProfilePassName, number> = {
    shadowMaps: 0,
    mainScene: 0,
    skyClouds: 0,
    ssr: 0,
    bloom: 0,
    motionBlur: 0,
    ambientOcclusion: 0,
    mirrors: 0,
    otherPost: 0,
    hud: 0,
  };
  const passCpuMs: Record<ProfilePassName, number> = { ...passGpuMs };

  let activePass: ProfilePassName | null = null;
  let activeCpuStart = 0;
  let activeQuery: WebGLQuery | null = null;
  const inflight: PendingQuery[][] = [];
  let currentFrameQueries: PendingQuery[] = [];

  const beginPass = (pass: ProfilePassName) => {
    activePass = pass;
    activeCpuStart = performance.now();
    if (gl2 && ext) {
      const q = gl2.createQuery();
      if (q) {
        gl2.beginQuery(ext.TIME_ELAPSED_EXT, q);
        activeQuery = q;
      }
    }
  };

  const endPass = () => {
    if (!activePass) return;
    const cpuElapsed = performance.now() - activeCpuStart;
    passCpuMs[activePass] = passCpuMs[activePass] * 0.8 + cpuElapsed * 0.2;
    if (gl2 && ext && activeQuery) {
      gl2.endQuery(ext.TIME_ELAPSED_EXT);
      currentFrameQueries.push({ pass: activePass, query: activeQuery });
      activeQuery = null;
    }
    activePass = null;
  };

  const endFrame = () => {
    if (currentFrameQueries.length > 0) {
      inflight.push(currentFrameQueries);
      currentFrameQueries = [];
    }
    if (!gl2 || !ext || inflight.length < 3) return;

    const disjoint = gl2.getParameter(ext.GPU_DISJOINT_EXT);
    const oldest = inflight[0];
    const lastQ = oldest[oldest.length - 1]?.query;
    if (!lastQ) {
      inflight.shift();
      return;
    }
    const available = gl2.getQueryParameter(lastQ, gl2.QUERY_RESULT_AVAILABLE);
    if (!available) return;

    inflight.shift();
    for (let i = 0; i < oldest.length; i++) {
      const { pass, query } = oldest[i];
      if (!disjoint) {
        const ns = gl2.getQueryParameter(query, gl2.QUERY_RESULT) as number;
        const ms = ns / 1e6;
        passGpuMs[pass] = passGpuMs[pass] * 0.8 + ms * 0.2;
      }
      gl2.deleteQuery(query);
    }
  };

  const getPassGpuMs = (pass: ProfilePassName) => passGpuMs[pass];
  const getPassCpuMs = (pass: ProfilePassName) => passCpuMs[pass];
  const getTotalGpuMs = () => {
    let sum = 0;
    for (let i = 0; i < ALL_PASSES.length; i++) sum += passGpuMs[ALL_PASSES[i]];
    return sum;
  };

  const dispose = () => {
    if (!gl2) return;
    while (inflight.length > 0) {
      const batch = inflight.shift()!;
      for (let i = 0; i < batch.length; i++) {
        gl2.deleteQuery(batch[i].query);
      }
    }
    for (let i = 0; i < currentFrameQueries.length; i++) {
      gl2.deleteQuery(currentFrameQueries[i].query);
    }
    currentFrameQueries = [];
  };

  return {
    gpuTimerAvailable,
    beginPass,
    endPass,
    endFrame,
    getPassGpuMs,
    getPassCpuMs,
    getTotalGpuMs,
    dispose,
  };
}

export interface ProfileCaptureRow {
  pass: string;
  gpuMs: number;
  cpuMs: number;
  sharePct: number;
}

export interface ProfileCaptureSummary {
  sceneName: string;
  cameraMode: string;
  quality: string;
  durationSec: number;
  frames: number;
  avgFps: number;
  onePercentLowFps: number;
  worstFrameMs: number;
  avgCpuMs: number;
  avgGpuMs: number;
  bound: 'CPU-bound' | 'GPU-bound';
  drawCalls: number;
  triangles: number;
  gpuTimerAvailable: boolean;
  rankedPasses: ProfileCaptureRow[];
}

export class ProfileCaptureSession {
  public active = false;
  private startMs = 0;
  private durationMs = 10000;
  private frameTimesMs: number[] = [];
  private cpuTimesMs: number[] = [];
  private gpuTimesMs: number[] = [];
  private passGpuSums: Record<ProfilePassName, number> = {
    shadowMaps: 0,
    mainScene: 0,
    skyClouds: 0,
    ssr: 0,
    bloom: 0,
    motionBlur: 0,
    ambientOcclusion: 0,
    mirrors: 0,
    otherPost: 0,
    hud: 0,
  };
  private passCpuSums: Record<ProfilePassName, number> = { ...this.passGpuSums };
  private lastCalls = 0;
  private lastTris = 0;

  start(durationSec = 10): void {
    this.active = true;
    this.startMs = performance.now();
    this.durationMs = durationSec * 1000;
    this.frameTimesMs = [];
    this.cpuTimesMs = [];
    this.gpuTimesMs = [];
    for (let i = 0; i < ALL_PASSES.length; i++) {
      this.passGpuSums[ALL_PASSES[i]] = 0;
      this.passCpuSums[ALL_PASSES[i]] = 0;
    }
  }

  recordFrame(
    nowMs: number,
    frameMs: number,
    cpuMs: number,
    profiler: GpuProfiler,
    calls: number,
    triangles: number
  ): boolean {
    if (!this.active) return false;
    this.frameTimesMs.push(frameMs);
    this.cpuTimesMs.push(cpuMs);
    this.gpuTimesMs.push(profiler.getTotalGpuMs());
    this.lastCalls = calls;
    this.lastTris = triangles;
    for (let i = 0; i < ALL_PASSES.length; i++) {
      const p = ALL_PASSES[i];
      this.passGpuSums[p] += profiler.getPassGpuMs(p);
      this.passCpuSums[p] += profiler.getPassCpuMs(p);
    }
    if (nowMs - this.startMs >= this.durationMs) {
      this.active = false;
      return true;
    }
    return false;
  }

  buildSummary(
    sceneName: string,
    cameraMode: string,
    quality: string,
    gpuTimerAvailable: boolean
  ): ProfileCaptureSummary {
    const n = Math.max(1, this.frameTimesMs.length);
    const avgFrame = this.frameTimesMs.reduce((a, b) => a + b, 0) / n;
    const sorted = [...this.frameTimesMs].sort((a, b) => b - a);
    const p1Idx = Math.max(0, Math.floor(n * 0.01) - 1);
    const worst1PctFrame = sorted[p1Idx] ?? avgFrame;
    const worstFrameMs = sorted[0] ?? avgFrame;
    const avgCpuMs = this.cpuTimesMs.reduce((a, b) => a + b, 0) / n;
    const avgGpuMs = this.gpuTimesMs.reduce((a, b) => a + b, 0) / n;

    const totalMeasure = gpuTimerAvailable ? Math.max(0.01, avgGpuMs) : Math.max(0.01, avgCpuMs);
    const rankedPasses: ProfileCaptureRow[] = ALL_PASSES.map((p) => {
      const g = +(this.passGpuSums[p] / n).toFixed(2);
      const c = +(this.passCpuSums[p] / n).toFixed(2);
      const cost = gpuTimerAvailable ? g : c;
      return {
        pass: PASS_LABELS[p],
        gpuMs: g,
        cpuMs: c,
        sharePct: +((cost / totalMeasure) * 100).toFixed(1),
      };
    }).sort((a, b) => (gpuTimerAvailable ? b.gpuMs - a.gpuMs : b.cpuMs - a.cpuMs));

    const bound: 'CPU-bound' | 'GPU-bound' =
      gpuTimerAvailable && avgGpuMs > avgCpuMs * 1.1
        ? 'GPU-bound'
        : avgCpuMs > avgFrame * 0.58
          ? 'CPU-bound'
          : 'GPU-bound';

    return {
      sceneName,
      cameraMode,
      quality,
      durationSec: +(this.durationMs / 1000).toFixed(1),
      frames: n,
      avgFps: +(1000 / Math.max(1, avgFrame)).toFixed(1),
      onePercentLowFps: +(1000 / Math.max(1, worst1PctFrame)).toFixed(1),
      worstFrameMs: +worstFrameMs.toFixed(2),
      avgCpuMs: +avgCpuMs.toFixed(2),
      avgGpuMs: +avgGpuMs.toFixed(2),
      bound,
      drawCalls: this.lastCalls,
      triangles: this.lastTris,
      gpuTimerAvailable,
      rankedPasses,
    };
  }
}
