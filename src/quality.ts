/**
 * Adaptive quality: watches real frame time and, when the GPU can't hold ~45 fps, takes the next
 * step down (each a callback that trades detail for speed). Steps are taken at most every few
 * seconds and never undone within a session, so the picture doesn't pump.
 */
export class AutoQuality {
  /** Steps taken so far. */
  level = 0;
  private sum = 0;
  private count = 0;
  private wait = 5; // let loading hitches settle first

  constructor(private readonly steps: { name: string; apply: () => void }[], private readonly budget = 1 / 45) {}

  /** Call every frame with the unclamped frame delta in seconds. */
  update(dt: number): void {
    if (this.level >= this.steps.length || dt <= 0 || dt > 0.25) return; // tab switches and stalls are not load
    this.wait -= dt;
    if (this.wait > 0) return;
    this.sum += dt;
    this.count++;
    if (this.sum < 3) return;
    const avg = this.sum / this.count;
    this.sum = this.count = 0;
    if (avg <= this.budget) return;
    const step = this.steps[this.level++];
    step.apply();
    this.wait = 3;
    console.info(`[glyphvale] ${(avg * 1000).toFixed(1)} ms/frame: quality step ${this.level} (${step.name})`);
  }
}
