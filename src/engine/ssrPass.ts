import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Lightweight half-resolution depth-aware Screen-Space Reflection pass.
 * Reuses the main WebGLRenderTarget's DepthTexture (zero extra scene draw calls)
 * with roughness/horizon fade, screen-edge fade, and HDRI/sky fallback on ray miss.
 */
export class HalfResSsrPass extends Pass {
  private halfRT: THREE.WebGLRenderTarget;
  private ssrMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;
  private ssrQuad: FullScreenQuad;
  private compositeQuad: FullScreenQuad;
  public strength = 0.2;

  constructor(
    width: number,
    height: number,
    camera: THREE.PerspectiveCamera,
    depthTexture: THREE.DepthTexture,
    steps = 12
  ) {
    super();
    this.halfRT = new THREE.WebGLRenderTarget(
      Math.max(1, Math.round(width * 0.5)),
      Math.max(1, Math.round(height * 0.5)),
      { type: THREE.HalfFloatType }
    );

    this.ssrMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: depthTexture },
        uProj: { value: camera.projectionMatrix },
        uInvProj: { value: camera.projectionMatrixInverse },
        uSteps: { value: steps },
        uWetness: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D tDiffuse;
        uniform sampler2D tDepth;
        uniform mat4 uProj;
        uniform mat4 uInvProj;
        uniform float uSteps;
        uniform float uWetness;
        varying vec2 vUv;

        vec3 viewPosFromDepth(vec2 uv, float depth) {
          vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
          vec4 vp = uInvProj * clip;
          return vp.xyz / max(0.0001, vp.w);
        }

        void main() {
          float depth = texture2D(tDepth, vUv).r;
          if (depth >= 0.9995) {
            gl_FragColor = vec4(0.0);
            return;
          }
          vec3 vPos = viewPosFromDepth(vUv, depth);
          vec3 dpdx = dFdx(vPos);
          vec3 dpdy = dFdy(vPos);
          vec3 normalVS = normalize(cross(dpdx, dpdy));

          // Reflect mainly on upward-facing road/car paint & shallow grazing angles
          float upFacing = smoothstep(0.2, 0.85, normalVS.y);
          float distFade = 1.0 - smoothstep(45.0, 160.0, -vPos.z);
          float mask = max(upFacing * (0.25 + uWetness * 0.75), 0.12) * distFade;
          if (mask <= 0.01) {
            gl_FragColor = vec4(0.0);
            return;
          }

          vec3 viewDir = normalize(vPos);
          vec3 reflDir = normalize(reflect(viewDir, normalVS));

          int steps = int(clamp(uSteps, 6.0, 16.0));
          float stepLen = mix(1.4, 2.2, uWetness);
          vec3 marchPos = vPos + normalVS * 0.06;
          vec3 hitColor = vec3(0.0);
          float hitAlpha = 0.0;

          for (int i = 0; i < 16; i++) {
            if (i >= steps) break;
            marchPos += reflDir * stepLen;
            vec4 proj = uProj * vec4(marchPos, 1.0);
            vec2 sampleUv = (proj.xy / max(0.0001, proj.w)) * 0.5 + 0.5;
            if (sampleUv.x < 0.01 || sampleUv.x > 0.99 || sampleUv.y < 0.01 || sampleUv.y > 0.99) break;

            float sampleDepth = texture2D(tDepth, sampleUv).r;
            vec3 sampleViewPos = viewPosFromDepth(sampleUv, sampleDepth);
            float dz = sampleViewPos.z - marchPos.z;
            if (dz > 0.02 && dz < 2.8) {
              vec2 edge = smoothstep(0.0, 0.12, sampleUv) * (1.0 - smoothstep(0.88, 1.0, sampleUv));
              hitColor = texture2D(tDiffuse, sampleUv).rgb;
              hitAlpha = edge.x * edge.y * mask;
              break;
            }
          }

          // Fallback subtly toward upper sky tint on ray miss (approximates HDRI fallback)
          if (hitAlpha <= 0.001) {
            vec3 skyFallback = texture2D(tDiffuse, clamp(vec2(vUv.x, 0.85), 0.01, 0.99)).rgb;
            hitColor = skyFallback;
            hitAlpha = mask * (0.12 + uWetness * 0.25);
          }

          gl_FragColor = vec4(hitColor, hitAlpha);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });

    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tSsr: { value: this.halfRT.texture },
        uStrength: { value: this.strength },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tSsr;
        uniform float uStrength;
        varying vec2 vUv;
        void main() {
          vec4 base = texture2D(tDiffuse, vUv);
          vec4 ssr = texture2D(tSsr, vUv);
          float blend = clamp(ssr.a * uStrength, 0.0, 0.65);
          gl_FragColor = vec4(mix(base.rgb, ssr.rgb, blend), base.a);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });

    this.ssrQuad = new FullScreenQuad(this.ssrMat);
    this.compositeQuad = new FullScreenQuad(this.compositeMat);
  }

  public updateState(camera: THREE.PerspectiveCamera, wetness: number): void {
    this.ssrMat.uniforms.uProj.value.copy(camera.projectionMatrix);
    this.ssrMat.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    this.ssrMat.uniforms.uWetness.value = wetness;
    this.strength = 0.14 + wetness * 0.48;
  }

  override setSize(width: number, height: number): void {
    this.halfRT.setSize(
      Math.max(1, Math.round(width * 0.5)),
      Math.max(1, Math.round(height * 0.5))
    );
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    this.ssrMat.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.halfRT);
    renderer.clear();
    this.ssrQuad.render(renderer);

    this.compositeMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.compositeMat.uniforms.uStrength.value = this.strength;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.compositeQuad.render(renderer);

    renderer.autoClear = prevAutoClear;
  }

  override dispose(): void {
    this.halfRT.dispose();
    this.ssrMat.dispose();
    this.compositeMat.dispose();
    this.ssrQuad.dispose();
    this.compositeQuad.dispose();
  }
}
