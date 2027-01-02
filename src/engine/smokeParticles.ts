import * as THREE from 'three';
import { GraphicsQuality } from '../types/game';
import { TrackSurfaceType } from './carPhysics';

export type ParticleKind =
  | 'tyre-smoke'
  | 'dust'
  | 'gravel-spray'
  | 'rain-splash'
  | 'water-spray'
  | 'brake-dust'
  | 'brake-spark'
  | 'exhaust-shimmer'
  | 'kerb-spark'
  | 'grass-dirt'
  | 'confetti';

let cachedSmokeAtlas: THREE.Texture | null = null;

function getSoftSmokeAtlasTexture(): THREE.Texture {
  if (cachedSmokeAtlas) return cachedSmokeAtlas;
  if (typeof document === 'undefined') {
    const dt = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    dt.needsUpdate = true;
    cachedSmokeAtlas = dt;
    return dt;
  }

  const size = 256;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    for (let cy = 0; cy < 2; cy++) {
      for (let cx = 0; cx < 2; cx++) {
        const ox = cx * half + half * 0.5;
        const oy = cy * half + half * 0.5;
        const lobes = 7 + cx + cy;
        for (let l = 0; l < lobes; l++) {
          const ang = (l / lobes) * Math.PI * 2 + cx * 0.7 + cy * 1.1;
          const dist = l === 0 ? 0 : half * (0.12 + ((l * 13 + cx * 7) % 5) * 0.032);
          const lx = ox + Math.cos(ang) * dist;
          const ly = oy + Math.sin(ang) * dist;
          const rad = half * (l === 0 ? 0.36 : 0.24 + ((l + cy) % 3) * 0.04);
          const g = ctx.createRadialGradient(lx, ly, 1, lx, ly, rad);
          g.addColorStop(0, 'rgba(255, 255, 255, 0.36)');
          g.addColorStop(0.45, 'rgba(248, 250, 252, 0.16)');
          g.addColorStop(1, 'rgba(248, 250, 252, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(lx, ly, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.userData.sharedCached = true;
  cachedSmokeAtlas = tex;
  return tex;
}

export interface SoftSmokeSystem {
  mesh: THREE.Points;
  poolSize: number;
  getActiveCount: () => number;
  emitTyreParticle: (params: {
    wx: number;
    wy: number;
    wz: number;
    vx: number;
    vz: number;
    sideSign: number;
    surface: TrackSurfaceType;
    isWet: boolean;
    intensity: number;
  }) => void;
  emitParticle: (params: {
    kind: ParticleKind;
    wx: number;
    wy: number;
    wz: number;
    vx?: number;
    vy?: number;
    vz?: number;
    size?: number;
    life?: number;
    intensity?: number;
  }) => void;
  emitCrashBurst: (params: {
    wx: number;
    wy: number;
    wz: number;
    vx: number;
    vz: number;
    severity: 'light' | 'medium' | 'heavy';
  }) => void;
  update: (dt: number, elapsedSec: number, sunDirWorld?: THREE.Vector3, camera?: THREE.Camera) => void;
  dispose: () => void;
}

/**
 * Pooled GPU billboard particle system with soft depth fade, scene lighting,
 * and HDR emissive sparks/glow for UnrealBloom.
 * Caps: Low=300, Medium=1500, High=5000, Ultra=12000. Zero per-frame allocations.
 */
export function createSoftSmokeSystem(
  scene: THREE.Scene,
  quality: GraphicsQuality,
  sceneTintHex: number
): SoftSmokeSystem {
  const poolSize =
    quality === 'Ultra' ? 12000 : quality === 'High' ? 5000 : quality === 'Medium' ? 1500 : 300;

  const positions = new Float32Array(poolSize * 3);
  const colors = new Float32Array(poolSize * 3);
  const sizes = new Float32Array(poolSize);
  const alphas = new Float32Array(poolSize);
  const angles = new Float32Array(poolSize);
  const cells = new Float32Array(poolSize);
  const emissives = new Float32Array(poolSize);

  const velX = new Float32Array(poolSize);
  const velY = new Float32Array(poolSize);
  const velZ = new Float32Array(poolSize);
  const angVel = new Float32Array(poolSize);
  const age = new Float32Array(poolSize);
  const maxLife = new Float32Array(poolSize);
  const baseSize = new Float32Array(poolSize);
  const peakAlpha = new Float32Array(poolSize);
  const seed = new Float32Array(poolSize);
  const growthRate = new Float32Array(poolSize);
  const gravityScale = new Float32Array(poolSize);

  for (let i = 0; i < poolSize; i++) {
    positions[i * 3 + 1] = -9999;
    age[i] = 99;
    maxLife[i] = 1;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  const angleAttr = new THREE.BufferAttribute(angles, 1);
  const cellAttr = new THREE.BufferAttribute(cells, 1);
  const emissiveAttr = new THREE.BufferAttribute(emissives, 1);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('color', colAttr);
  geo.setAttribute('aSize', sizeAttr);
  geo.setAttribute('aAlpha', alphaAttr);
  geo.setAttribute('aAngle', angleAttr);
  geo.setAttribute('aCell', cellAttr);
  geo.setAttribute('aEmissive', emissiveAttr);

  const tintColor = new THREE.Color(sceneTintHex);
  const sunDirVS = new THREE.Vector3(0.4, 0.75, 0.5).normalize();
  const useLitSprites = quality !== 'Low';
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: getSoftSmokeAtlasTexture() },
      uTint: { value: tintColor },
      uSunDirVS: { value: sunDirVS },
      uLitSprites: { value: useLitSprites ? 1.0 : 0.0 },
      uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1 },
    },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      attribute float aAngle;
      attribute float aCell;
      attribute float aEmissive;
      attribute vec3 color;
      uniform float uPixelRatio;
      varying float vAlpha;
      varying float vAngle;
      varying float vCell;
      varying float vViewDepth;
      varying float vEmissive;
      varying vec3 vColor;
      void main() {
        vAlpha = aAlpha;
        vAngle = aAngle;
        vCell = aCell;
        vEmissive = aEmissive;
        vColor = color;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = clamp((aSize * uPixelRatio * 420.0) / max(1.0, vViewDepth), 0.0, 220.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uTint;
      uniform vec3 uSunDirVS;
      uniform float uLitSprites;
      varying float vAlpha;
      varying float vAngle;
      varying float vCell;
      varying float vViewDepth;
      varying float vEmissive;
      varying vec3 vColor;
      void main() {
        if (vAlpha <= 0.002) discard;
        vec2 centered = gl_PointCoord - 0.5;
        float r2 = dot(centered * 2.0, centered * 2.0);
        if (r2 > 1.0) discard;
        float c = cos(vAngle);
        float s = sin(vAngle);
        vec2 rot = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c) + 0.5;
        if (rot.x < 0.0 || rot.x > 1.0 || rot.y < 0.0 || rot.y > 1.0) discard;
        float cx = mod(vCell, 2.0);
        float cy = floor(vCell * 0.5);
        vec2 atlasUv = (rot * 0.48 + 0.01) + vec2(cx * 0.5, cy * 0.5);
        vec4 tex = texture2D(uMap, atlasUv);
        float nearFade = smoothstep(1.2, 4.5, vViewDepth);
        float farFade = 1.0 - smoothstep(125.0, 240.0, vViewDepth);
        float radialSoft = smoothstep(0.5, 0.16, length(centered));
        float a = (vEmissive > 0.5 ? radialSoft : tex.a * radialSoft) * vAlpha * nearFade * farFade;
        if (a <= 0.002) discard;

        vec3 lit = vColor;
        if (vEmissive > 0.5) {
          lit = vColor * (1.0 + vEmissive);
        } else if (uLitSprites > 0.5) {
          vec3 billN = normalize(vec3(centered.x * 2.0, -centered.y * 2.0, sqrt(max(0.02, 1.0 - r2))));
          float ndotl = dot(billN, normalize(uSunDirVS)) * 0.5 + 0.5;
          vec3 shade = mix(vec3(0.56, 0.60, 0.68), uTint * 1.18, smoothstep(0.15, 0.9, ndotl));
          lit = vColor * shade;
        } else {
          lit = mix(vColor, vColor * uTint * 1.12, 0.3);
        }
        gl_FragColor = vec4(lit, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });

  const mesh = new THREE.Points(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(mesh);

  let cursor = 0;

  const allocSlot = (): number => {
    const i = cursor;
    cursor = (cursor + 1) % poolSize;
    return i;
  };

  const emitParticle: SoftSmokeSystem['emitParticle'] = ({
    kind,
    wx,
    wy,
    wz,
    vx = 0,
    vy = 1.2,
    vz = 0,
    size = 0.35,
    life = 0.75,
    intensity = 0.8,
  }) => {
    const i = allocSlot();
    const i3 = i * 3;
    positions[i3] = wx;
    positions[i3 + 1] = wy;
    positions[i3 + 2] = wz;
    velX[i] = vx;
    velY[i] = vy;
    velZ[i] = vz;
    age[i] = 0;
    maxLife[i] = life;
    angles[i] = (i * 1.37) % (Math.PI * 2);
    angVel[i] = (i % 2 === 0 ? 1 : -1) * 0.7;
    cells[i] = i % 4;
    seed[i] = (i * 0.91) % 6.28;
    baseSize[i] = size;
    sizes[i] = size;
    peakAlpha[i] = Math.min(0.85, intensity);
    alphas[i] = 0.08;
    emissives[i] = 0;
    growthRate[i] = 2.4;
    gravityScale[i] = -0.35;

    if (kind === 'brake-spark' || kind === 'kerb-spark') {
      emissives[i] = 2.6;
      growthRate[i] = -0.5;
      gravityScale[i] = 14.0;
      colors[i3] = 1.0;
      colors[i3 + 1] = kind === 'brake-spark' ? 0.45 : 0.72;
      colors[i3 + 2] = 0.12;
    } else if (kind === 'water-spray' || kind === 'rain-splash') {
      growthRate[i] = kind === 'water-spray' ? 3.2 : 1.4;
      gravityScale[i] = kind === 'rain-splash' ? 4.5 : 1.8;
      colors[i3] = 0.82;
      colors[i3 + 1] = 0.88;
      colors[i3 + 2] = 0.96;
    } else if (kind === 'gravel-spray' || kind === 'grass-dirt' || kind === 'dust') {
      growthRate[i] = 1.2;
      gravityScale[i] = 9.8;
      if (kind === 'grass-dirt') {
        colors[i3] = 0.34;
        colors[i3 + 1] = 0.44;
        colors[i3 + 2] = 0.24;
      } else {
        colors[i3] = 0.64;
        colors[i3 + 1] = 0.54;
        colors[i3 + 2] = 0.39;
      }
    } else if (kind === 'exhaust-shimmer') {
      growthRate[i] = 1.8;
      gravityScale[i] = -0.8;
      colors[i3] = 0.75;
      colors[i3 + 1] = 0.8;
      colors[i3 + 2] = 0.88;
    } else if (kind === 'confetti') {
      growthRate[i] = 0.1;
      gravityScale[i] = 2.2;
      emissives[i] = 0.35;
      const palette = [
        [0.95, 0.2, 0.2],
        [0.2, 0.8, 0.95],
        [0.98, 0.82, 0.18],
        [0.25, 0.9, 0.45],
      ];
      const c = palette[i % palette.length];
      colors[i3] = c[0];
      colors[i3 + 1] = c[1];
      colors[i3 + 2] = c[2];
    } else {
      // tyre-smoke / brake-dust
      const s = kind === 'brake-dust' ? 0.26 : 0.8;
      colors[i3] = s;
      colors[i3 + 1] = s;
      colors[i3 + 2] = s + 0.02;
    }
  };

  const emitTyreParticle: SoftSmokeSystem['emitTyreParticle'] = ({
    wx,
    wy,
    wz,
    vx,
    vz,
    sideSign,
    surface,
    isWet,
    intensity,
  }) => {
    const speedMag = Math.hypot(vx, vz) || 1;
    const rightX = -vz / speedMag;
    const rightZ = vx / speedMag;
    const sideDrift = sideSign * 0.65;
    emitParticle({
      kind:
        surface === 'gravel'
          ? 'gravel-spray'
          : surface === 'grass'
            ? 'grass-dirt'
            : isWet
              ? 'water-spray'
              : 'tyre-smoke',
      wx: wx + ((cursor * 17) % 11) * 0.015 - 0.08,
      wy: wy + 0.14,
      wz: wz + ((cursor * 23) % 11) * 0.015 - 0.08,
      vx: vx * 0.32 + rightX * sideDrift,
      vy: (isWet ? 1.45 : 0.95) + ((cursor * 11) % 7) * 0.12,
      vz: vz * 0.32 + rightZ * sideDrift,
      size: (isWet ? 0.55 : 0.42) + Math.min(1, intensity) * 0.28,
      life: isWet ? 0.65 : 1.05,
      intensity: (isWet ? 0.28 : 0.34) * (0.45 + Math.min(1, intensity) * 0.55),
    });
  };

  const emitCrashBurst: SoftSmokeSystem['emitCrashBurst'] = ({
    wx,
    wy,
    wz,
    vx,
    vz,
    severity,
  }) => {
    const baseCount = severity === 'heavy' ? 18 : severity === 'medium' ? 11 : 6;
    const count =
      quality === 'Low' ? Math.ceil(baseCount * 0.5) : quality === 'Medium' ? Math.ceil(baseCount * 0.75) : baseCount;
    for (let k = 0; k < count; k++) {
      const ang = (k / Math.max(1, count)) * Math.PI * 2 + (k % 5) * 0.3;
      const outSpd = (severity === 'heavy' ? 4.8 : severity === 'medium' ? 3.2 : 1.9) + (k % 3) * 0.6;
      emitParticle({
        kind: k % 3 === 0 ? 'kerb-spark' : 'tyre-smoke',
        wx: wx + Math.cos(ang) * 0.35,
        wy: wy + 0.3 + (k % 4) * 0.12,
        wz: wz + Math.sin(ang) * 0.35,
        vx: vx * 0.2 + Math.cos(ang) * outSpd,
        vy: 1.8 + (k % 4) * 0.55,
        vz: vz * 0.2 + Math.sin(ang) * outSpd,
        size: k % 3 === 0 ? 0.14 : severity === 'heavy' ? 0.72 : 0.52,
        life: k % 3 === 0 ? 0.45 : 1.25,
        intensity: k % 3 === 0 ? 0.85 : 0.4,
      });
    }
  };

  const _sunTmp = new THREE.Vector3();
  let lastActiveCount = 0;
  const update: SoftSmokeSystem['update'] = (dt, elapsedSec, sunDirWorld, camera) => {
    if (useLitSprites && sunDirWorld && camera) {
      _sunTmp.copy(sunDirWorld).transformDirection(camera.matrixWorldInverse).normalize();
      sunDirVS.copy(_sunTmp);
    }
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const drag = Math.exp(-2.6 * safeDt);
    let anyActive = false;
    let activeNow = 0;

    for (let i = 0; i < poolSize; i++) {
      if (age[i] >= maxLife[i]) {
        alphas[i] = 0;
        sizes[i] = 0;
        positions[i * 3 + 1] = -9999;
        continue;
      }
      anyActive = true;
      activeNow++;
      age[i] += safeDt;
      const t = Math.min(1, age[i] / maxLife[i]);
      const i3 = i * 3;

      velX[i] *= drag;
      velZ[i] *= drag;
      velY[i] -= gravityScale[i] * safeDt;

      const turb = Math.sin(elapsedSec * 4.2 + seed[i]) * 0.38;
      positions[i3] += (velX[i] + turb) * safeDt;
      positions[i3 + 1] += velY[i] * safeDt;
      positions[i3 + 2] += (velZ[i] + Math.cos(elapsedSec * 3.7 + seed[i]) * 0.32) * safeDt;

      angles[i] += angVel[i] * safeDt;
      sizes[i] = Math.max(0.04, baseSize[i] * (1.0 + Math.pow(t, 0.72) * growthRate[i]));

      const fadeEnv = t < 0.12 ? t / 0.12 : Math.pow(1 - (t - 0.12) / 0.88, 1.7);
      alphas[i] = peakAlpha[i] * fadeEnv;
    }

    if (anyActive) {
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      angleAttr.needsUpdate = true;
      emissiveAttr.needsUpdate = true;
    }
    lastActiveCount = activeNow;
  };

  const dispose = () => {
    scene.remove(mesh);
    geo.dispose();
    mat.dispose();
  };

  return {
    mesh,
    poolSize,
    getActiveCount: () => lastActiveCount,
    emitTyreParticle,
    emitParticle,
    emitCrashBurst,
    update,
    dispose,
  };
}
