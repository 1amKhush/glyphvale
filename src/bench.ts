import { shared } from './gvMaterial';

/**
 * ?bench: renders 240 frames back to back, each waited on with a 1-pixel readback (GPU-synchronised
 * frame cost), then 240 more timing only the CPU-side submit. Results go to document.body.dataset
 * (bench, benchCpu, in ms) for tools/check.mjs to read.
 */
export function bench(render: () => void, gl: WebGLRenderingContext): void {
  const px = new Uint8Array(4);
  const frames = 240;
  let t0 = performance.now();
  for (let i = 0; i < frames; i++) {
    shared.uTime.value += 1 / 60;
    render();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }
  document.body.dataset.bench = ((performance.now() - t0) / frames).toFixed(2);
  let cpu = 0;
  for (let i = 0; i < frames; i++) {
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // drain, so each sample starts idle
    shared.uTime.value += 1 / 60;
    t0 = performance.now();
    render();
    cpu += performance.now() - t0;
  }
  document.body.dataset.benchCpu = (cpu / frames).toFixed(2);
}
