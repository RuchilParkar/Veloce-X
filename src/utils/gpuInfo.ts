export interface WebGLGpuInfo {
  rendererName: string;
  shortName: string;
  isIntegratedOrSoftware: boolean;
}

const INTEGRATED_OR_SOFTWARE_RE =
  /intel\s*(uhd|iris|hd|graphics)|amd\s*radeon(\(tm\))?\s*graphics|vega\s*[0-9]*\s*graphics|apple\s*software|swiftshader|llvmpipe|microsoft\s*basic|mesa\s*offscreen|software\s*rasterizer/i;

let cachedGpuInfo: WebGLGpuInfo | null = null;

function summarizeRenderer(name: string): string {
  const cleaned = name
    .replace(/^ANGLE\s*\([^,]*,\s*/i, '')
    .replace(/\s*\(0x[0-9a-f]+\).*$/i, '')
    .replace(/Direct3D11.*$/i, '')
    .trim();
  return cleaned.length > 34 ? `${cleaned.slice(0, 32)}…` : cleaned || 'Unknown GPU';
}

export function detectWebGLGpuInfo(
  gl?: WebGLRenderingContext | WebGL2RenderingContext | null
): WebGLGpuInfo {
  if (!gl && cachedGpuInfo) return cachedGpuInfo;

  let rendererName = 'Unknown WebGL GPU';
  if (gl) {
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const raw = ext
        ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      if (typeof raw === 'string' && raw.trim()) {
        rendererName = raw.trim();
      }
    } catch {
      // Ignore context query errors
    }
  }

  const isDiscreteAmd = /\b(rx\s*[0-9]|pro\s*w|radeon\s*pro)\b/i.test(rendererName);
  const isIntegratedOrSoftware =
    !isDiscreteAmd && INTEGRATED_OR_SOFTWARE_RE.test(rendererName);

  const info: WebGLGpuInfo = {
    rendererName,
    shortName: summarizeRenderer(rendererName),
    isIntegratedOrSoftware,
  };
  if (gl) cachedGpuInfo = info;
  return info;
}

export function probeBrowserGpuInfo(): WebGLGpuInfo {
  if (cachedGpuInfo) return cachedGpuInfo;
  if (typeof document === 'undefined') {
    return {
      rendererName: 'Unknown GPU',
      shortName: 'Unknown GPU',
      isIntegratedOrSoftware: false,
    };
  }
  const canvas = document.createElement('canvas');
  const gl =
    (canvas.getContext('webgl2', { powerPreference: 'high-performance' }) as WebGL2RenderingContext | null) ||
    (canvas.getContext('webgl', { powerPreference: 'high-performance' }) as WebGLRenderingContext | null);
  const info = detectWebGLGpuInfo(gl);
  try {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    // Ignore
  }
  return info;
}
