import * as THREE from 'three';

let sharedRenderer: THREE.WebGLRenderer | null = null;
let sharedAntialias: boolean | null = null;

export interface SharedRendererOptions {
  antialias?: boolean;
}

/**
 * Reuses a single WebGLRenderer (and its WebGL context) across Menu, Showroom, and Race
 * so repeated Menu <-> Race transitions never trigger "Too many active WebGL contexts".
 */
export function acquireSharedWebGLRenderer(options: SharedRendererOptions = {}): THREE.WebGLRenderer {
  const wantAA = options.antialias ?? true;
  if (!sharedRenderer) {
    sharedRenderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: wantAA,
      powerPreference: 'high-performance',
    });
    sharedAntialias = wantAA;
  } else if (sharedAntialias !== wantAA) {
    // WebGL context attributes cannot be changed after creation; keep the single context
    // to prevent context loss warnings across Menu <-> Race transitions.
  }

  sharedRenderer.setRenderTarget(null);
  sharedRenderer.setScissorTest(false);
  sharedRenderer.shadowMap.enabled = false;
  sharedRenderer.info.autoReset = true;
  return sharedRenderer;
}

export function releaseSharedWebGLRenderer(
  dom: HTMLCanvasElement,
  container: HTMLElement | null
): void {
  if (sharedRenderer) {
    sharedRenderer.setRenderTarget(null);
    sharedRenderer.setScissorTest(false);
  }
  if (container && dom.parentNode === container) {
    container.removeChild(dom);
  }
}
