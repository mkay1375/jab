import { auroraFragment } from './aurora-shader.ts';

const cycleMs = 16_000;
const width = 640;
const height = 144;

// Share a low-resolution drawing surface across cards. Each card only needs a
// 2D copy, so a busy board cannot exhaust the browser's WebGL context limit.
function createRenderer(source: HTMLCanvasElement) {
  const gl = source.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'low-power',
  });
  if (!gl) return null;
  const program = gl.createProgram();
  if (!program) return null;
  const vertex = 'attribute vec2 p; void main(){gl_Position=vec4(p,0.,1.);}';
  for (const [type, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, auroraFragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const position = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.uniform2f(
    gl.getUniformLocation(program, 'size'),
    source.width,
    source.height,
  );
  const phase = gl.getUniformLocation(program, 'phase');
  const colors = gl.getUniformLocation(program, 'palette[0]');

  return (
    ctx: CanvasRenderingContext2D,
    palette: Float32Array,
    time: number,
  ) => {
    gl.uniform1f(phase, (time % cycleMs) / cycleMs);
    gl.uniform3fv(colors, palette);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    ctx.drawImage(source, 0, 0);
  };
}

const visible = new Map<
  CanvasRenderingContext2D,
  { offset: number; getPalette: () => Float32Array }
>();
let surface: HTMLCanvasElement | undefined;
let draw: ReturnType<typeof createRenderer>;
let frame = 0;
let lastPaint = 0;

function animate(time: number) {
  if (!draw || !visible.size) return;
  if (time - lastPaint >= 1000 / 24 - 1) {
    for (const [ctx, { offset, getPalette }] of visible) {
      draw(ctx, getPalette(), time + offset);
    }
    lastPaint = time;
  }
  frame = requestAnimationFrame(animate);
}

function initialize() {
  const source = document.createElement('canvas');
  source.width = width;
  source.height = height;
  source.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    cancelAnimationFrame(frame);
    draw = null;
    for (const ctx of visible.keys()) ctx.clearRect(0, 0, width, height);
  });
  source.addEventListener('webglcontextrestored', () => {
    draw = createRenderer(source);
    if (draw && visible.size) frame = requestAnimationFrame(animate);
  });
  draw = createRenderer(source);
  return source;
}

export function observeAurora(
  canvas: HTMLCanvasElement,
  startedAt: number,
  getPalette: () => Float32Array,
  exiting = false,
) {
  if (typeof IntersectionObserver === 'undefined') return;
  // Stagger the waves by turn start without restarting them on timer ticks.
  const offset = (performance.timeOrigin - startedAt) % cycleMs;
  let ctx: CanvasRenderingContext2D | null = null;
  const context = () => {
    if (!ctx) {
      canvas.width = width;
      canvas.height = height;
      ctx = canvas.getContext('2d');
    }
    return ctx;
  };
  // A move out of Running may have remounted the card. Paint the same wave
  // before the first exit frame instead of flashing the fallback gradient.
  if (exiting && draw && !document.hidden) {
    const target = context();
    if (target) draw(target, getPalette(), performance.now() + offset);
  }
  const remove = () => {
    if (!ctx) return;
    visible.delete(ctx);
    ctx.clearRect(0, 0, width, height);
    if (!visible.size) cancelAnimationFrame(frame);
  };
  // Hidden previews, offscreen cards and reduced motion (display:none) cost no frames.
  const observer = new IntersectionObserver((entries) => {
    if (!entries[entries.length - 1].isIntersecting) return remove();
    surface ??= initialize();
    const target = context();
    if (!target) return;
    if (draw && !visible.size) frame = requestAnimationFrame(animate);
    visible.set(target, { offset, getPalette });
  });
  observer.observe(canvas);
  return () => {
    observer.disconnect();
    observer.takeRecords();
    remove();
  };
}
