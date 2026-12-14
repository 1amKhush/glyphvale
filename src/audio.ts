/** Procedural sound: everything is shaped noise and oscillators, so there are no audio assets to license. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private wind!: GainNode;
  private rain!: GainNode;
  private water!: GainNode;

  /** Browsers only allow audio after a user gesture; call from an input handler. */
  start(): void {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    const comp = ctx.createDynamicsCompressor();
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0.7 * this.volume;
    this.master.connect(comp);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Wind: two filtered noise beds, gain driven by gusts each frame.
    this.wind = ctx.createGain();
    this.wind.gain.value = 0;
    this.wind.connect(this.master);
    for (const [type, freq, q, level] of [['bandpass', 500, 0.6, 1], ['lowpass', 180, 0.5, 1.6]] as const) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.playbackRate.value = type === 'bandpass' ? 0.7 : 0.4;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = level;
      src.connect(f).connect(g).connect(this.wind);
      src.start();
    }

    // Falling water: a low roar plus a mid-band rush.
    this.water = ctx.createGain();
    this.water.gain.value = 0;
    this.water.connect(this.master);
    for (const [type, freq, q, level] of [['lowpass', 350, 0.6, 1.4], ['bandpass', 1100, 0.6, 0.7]] as const) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.playbackRate.value = type === 'lowpass' ? 0.6 : 0.9;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = level;
      src.connect(f).connect(g).connect(this.water);
      src.start();
    }

    // Rain: a hiss bed plus a brighter patter layer.
    this.rain = ctx.createGain();
    this.rain.gain.value = 0;
    this.rain.connect(this.master);
    for (const [type, freq, q, level] of [['highpass', 1200, 0.5, 1], ['bandpass', 3500, 0.8, 0.6]] as const) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.playbackRate.value = type === 'highpass' ? 1 : 1.3;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = level;
      src.connect(f).connect(g).connect(this.rain);
      src.start();
    }
  }

  /** Waterfall roar / stream babble, 0..1 by proximity. */
  setWater(level: number): void {
    if (!this.ctx) return;
    this.water.gain.setTargetAtTime(level * 0.35, this.ctx.currentTime, 0.3);
  }

  setRain(amount: number): void {
    if (!this.ctx) return;
    this.rain.gain.setTargetAtTime(amount * 0.22, this.ctx.currentTime, 0.5);
  }

  /** Thunder arrives `delay` seconds after the flash: a crack when close, then a long rumble. */
  thunder(delay: number): void {
    if (!this.ctx) return;
    const near = delay < 1;
    setTimeout(() => {
      if (near) this.burst(0.25, 'bandpass', 2500, 400, 0.5, 0.7);
      this.burst(2.8, 'lowpass', 400, 60, near ? 0.9 : 0.6, 0.8);
      setTimeout(() => this.burst(1.8, 'lowpass', 250, 50, 0.4, 0.8), 500);
    }, delay * 1000);
  }

  /** Master volume 0..1 (settings). Applies once audio has started. */
  volume = 1;

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(0.7 * v, this.ctx.currentTime, 0.05);
  }

  /** Menu cursor move. */
  tick(): void {
    if (!this.ctx) return;
    this.tone(1200, 'sine', 0, 0.06, 0.08);
  }

  setWind(strength: number): void {
    if (!this.ctx) return;
    this.wind.gain.setTargetAtTime(0.025 + strength * 0.07, this.ctx.currentTime, 0.3);
  }

  private burst(dur: number, filter: BiquadFilterType, from: number, to: number, gain: number, q = 1): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = dur > 1.5; // the noise buffer is 2 s long
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.015, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * Math.max(0, 1.9 - dur), dur + 0.05);
  }

  footstep(surface: 'grass' | 'dirt' | 'stone', loud: number): void {
    const v = 0.18 * loud * (0.8 + Math.random() * 0.4);
    if (surface === 'grass') this.burst(0.12, 'highpass', 3000, 1800, v * 0.8, 0.7);
    else if (surface === 'dirt') this.burst(0.09, 'bandpass', 900, 500, v, 1.2);
    else this.burst(0.06, 'bandpass', 2200, 1400, v * 0.9, 2);
  }

  swing(): void {
    this.burst(0.22, 'bandpass', 500, 2600, 0.22, 2.5);
  }

  dodge(): void {
    this.burst(0.3, 'bandpass', 1400, 300, 0.16, 0.8);
  }

  /** Bones knocking together: a rising skeleton. */
  rattle(): void {
    if (!this.ctx) return;
    for (let i = 0; i < 9; i++) {
      const delay = i * 0.07 + Math.random() * 0.05;
      setTimeout(() => this.burst(0.035, 'bandpass', 2600 + Math.random() * 1800, 1500, 0.16, 6), delay * 1000);
    }
  }

  enemySwing(): void {
    this.burst(0.3, 'bandpass', 300, 1500, 0.2, 2);
  }

  /** The player is hit: dull thump plus a short crunch. */
  hurt(): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(35, t + 0.25);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.6, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.3);
    this.burst(0.12, 'lowpass', 1800, 300, 0.3, 0.8);
  }

  /** A skeleton collapsing into a pile. */
  crumble(): void {
    if (!this.ctx) return;
    for (let i = 0; i < 14; i++) {
      const delay = i * 0.045 + Math.random() * 0.04;
      setTimeout(() => this.burst(0.05, 'bandpass', 1800 + Math.random() * 2500, 900, 0.2 * (1 - i / 16), 5), delay * 1000);
    }
    this.burst(0.35, 'lowpass', 700, 120, 0.25, 0.7);
  }

  /** Wood or clay splintering. */
  crack(): void {
    this.burst(0.07, 'bandpass', 2400, 900, 0.4, 1.5);
    this.burst(0.25, 'bandpass', 900, 300, 0.25, 1);
    for (let i = 0; i < 5; i++) setTimeout(() => this.burst(0.04, 'bandpass', 1500 + Math.random() * 2500, 800, 0.12, 4), 40 + i * 35);
  }

  /** A soft rising two-note chime. */
  pickup(): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    [660, 990].forEach((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.25, t + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.4);
      osc.connect(g).connect(this.master);
      osc.start(t + i * 0.09);
      osc.stop(t + i * 0.09 + 0.45);
    });
  }

  private tone(freq: number, type: OscillatorType, start: number, dur: number, gain: number, glideTo?: number): void {
    const ctx = this.ctx!, t = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.05, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  /** Crossbow release: a twang. */
  shoot(): void {
    if (!this.ctx) return;
    this.tone(220, 'triangle', 0, 0.18, 0.25, 90);
    this.burst(0.06, 'highpass', 4000, 2500, 0.15, 1);
  }

  /** The guardian's roar: low growl with a noisy throat. */
  roar(): void {
    if (!this.ctx) return;
    this.tone(70, 'sawtooth', 0, 1.6, 0.35, 45);
    this.tone(105, 'sawtooth', 0.05, 1.4, 0.2, 60);
    this.burst(1.6, 'bandpass', 600, 200, 0.35, 0.8);
  }

  /** A ground slam: deep thump plus rubble. */
  slam(): void {
    if (!this.ctx) return;
    this.tone(90, 'sine', 0, 0.5, 0.8, 30);
    this.burst(0.6, 'lowpass', 1200, 150, 0.6, 0.7);
  }

  /** A rune-stone awakens: rising shimmer of fifths. */
  awaken(): void {
    if (!this.ctx) return;
    [392, 587, 784, 1175].forEach((f, i) => this.tone(f, 'sine', i * 0.12, 1.6, 0.14));
    this.burst(1.2, 'highpass', 3000, 6000, 0.08, 0.5);
  }

  /** Victory: a slow major chord swelling. */
  victory(): void {
    if (!this.ctx) return;
    [262, 330, 392, 523].forEach((f, i) => this.tone(f, 'triangle', i * 0.15, 3.5, 0.13));
  }

  hit(): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.2);
    this.burst(0.08, 'lowpass', 2500, 600, 0.35, 0.7);
  }
}
