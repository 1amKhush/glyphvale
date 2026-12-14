import * as THREE from 'three';
import type { AsciiRenderer } from './ascii';
import type { Enemy } from './enemy';
import { MAX_HP, type Player } from './player';

/**
 * Positions a text element on the glyph grid in the game font: each character lands exactly in one cell,
 * on a black background, so overlays read as part of the ASCII frame.
 */
export function placeOnGrid(ascii: AsciiRenderer, el: HTMLElement, col: number, row: number): void {
  const g = ascii.gridRect;
  // A monospace advance is 0.6 em; letter-spacing makes up the rest of the cell width.
  Object.assign(el.style, {
    position: 'absolute', whiteSpace: 'pre',
    font: `${(g.cellH * 0.95).toFixed(2)}px/${g.cellH}px "GV Mono", monospace`,
    letterSpacing: `${(g.cellW - g.cellH * 0.95 * 0.6).toFixed(2)}px`,
    background: '#000', // own the cells: scene glyphs must not show through
    left: `${g.x + col * g.cellW}px`, top: `${g.y + row * g.cellH}px`,
  });
}

/** Text overlays drawn in the game font and snapped to the glyph grid, so they read as part of the ASCII frame. */
export class Hud {
  private readonly layer = document.createElement('div');
  private readonly playerBar = document.createElement('div');
  private readonly banner = document.createElement('div');
  private readonly objective = document.createElement('div');
  private readonly prompt = document.createElement('div');
  private readonly bossBar = document.createElement('div');
  private readonly title = document.createElement('div');
  private readonly subtitle = document.createElement('div');
  /** Large centred message (stone awakened, victory) and how long it stays. */
  private message: { title: string; subtitle: string; until: number; color: string } | null = null;
  /** Objective line and interaction prompt, set by the game each frame. */
  objectiveText = '';
  promptText = '';
  boss: Enemy | null = null;
  /** Rune slots (hotbar under HP): key, name, colour, whether found and whether in hand. */
  runes: { key: string; name: string; color: string; unlocked: boolean; active: boolean }[] = [];
  private readonly enemyBars = new Map<Enemy, HTMLDivElement>();
  private readonly v = new THREE.Vector3();

  constructor(private readonly ascii: AsciiRenderer) {
    Object.assign(this.layer.style, { position: 'fixed', inset: '0', pointerEvents: 'none' });
    this.layer.append(this.playerBar, this.banner, this.objective, this.prompt, this.bossBar, this.title, this.subtitle);
    document.body.append(this.layer);
  }

  setVisible(visible: boolean): void {
    this.layer.style.display = visible ? '' : 'none';
  }

  show(title: string, subtitle: string, seconds: number, color = '#ffd27a'): void {
    this.message = { title, subtitle, until: performance.now() + seconds * 1000, color };
  }

  update(camera: THREE.Camera, player: Player, enemies: readonly Enemy[]): void {
    const place = (el: HTMLElement, col: number, row: number) => placeOnGrid(this.ascii, el, col, row);

    // HP, then the rune hotbar: [1 ember] in hand, 2 frost found, 3 ····· still asleep.
    const slots = this.runes.map((r) => {
      if (!r.unlocked) return `<span style="color:#3a362e"> ${r.key} ${'·'.repeat(r.name.length)} </span>`;
      const label = `${r.key} ${r.name}`;
      return r.active
        ? `<span style="color:#8a8070">[</span><span style="color:${r.color}">${label}</span><span style="color:#8a8070">]</span>`
        : `<span style="color:#6a6254"> ${label} </span>`;
    }).join(' ');
    this.playerBar.innerHTML = `<span style="color:#c9b98f">HP </span>${bar(player.hp, MAX_HP, '#ff6a3d')}` +
      (this.runes.some((r) => r.unlocked) ? `<span style="color:#4a4438">   runes </span>${slots}` : '');
    place(this.playerBar, 2, this.ascii.rows - 3);

    const centre = (el: HTMLElement, text: string, row: number, color: string) => {
      el.textContent = text;
      el.style.color = color;
      el.style.display = text ? '' : 'none';
      place(el, Math.floor((this.ascii.cols - text.length) / 2), row);
    };
    centre(this.objective, this.objectiveText, 2, '#c9b98f');
    centre(this.prompt, this.promptText, Math.floor(this.ascii.rows * 0.7), '#e8dcc0');
    const m = this.message && performance.now() < this.message.until ? this.message : null;
    centre(this.title, m ? m.title.split('').join(' ') : '', Math.floor(this.ascii.rows * 0.3), m?.color ?? '');
    centre(this.subtitle, m?.subtitle ?? '', Math.floor(this.ascii.rows * 0.3) + 2, '#c9b98f');
    const boss = this.boss && this.boss.alive && this.boss.state !== 'hidden' ? this.boss : null;
    this.bossBar.style.display = boss ? '' : 'none';
    if (boss) {
      const w = 40;
      this.bossBar.innerHTML = `<span style="color:#e8dcc0">THE HOLLOW WARDEN </span>${bar((boss.hp / boss.kind.hp) * w, w, boss.phase === 2 ? '#ff8a3d' : '#e8dcc0')}`;
      place(this.bossBar, Math.floor((this.ascii.cols - (w + 20)) / 2), 4);
    }

    this.banner.textContent = player.alive ? '' : '·  y o u   f e l l  ·';
    this.banner.style.color = '#ff6a3d';
    place(this.banner, Math.floor(this.ascii.cols / 2) - 11, Math.floor(this.ascii.rows * 0.4));

    for (const e of enemies) {
      let el = this.enemyBars.get(e);
      if (!el) {
        el = document.createElement('div');
        this.layer.append(el);
        this.enemyBars.set(e, el);
      }
      const awake = e.active && e.state !== 'dormant' && e.state !== 'rising' && e.kind.name !== 'guardian';
      this.v.copy(e.pos).setY(e.pos.y + e.kind.height + 0.4).project(camera);
      const visible = awake && this.v.z < 1 && Math.abs(this.v.x) < 1 && Math.abs(this.v.y) < 1;
      el.style.display = visible ? '' : 'none';
      if (!visible) continue;
      el.innerHTML = bar(e.hp, e.kind.hp, '#e8dcc0');
      const sx = ((this.v.x + 1) / 2) * this.ascii.cols;
      const sy = ((1 - this.v.y) / 2) * this.ascii.rows;
      place(el, Math.round(sx) - Math.ceil((e.kind.hp + 2) / 2), Math.round(sy));
    }
  }
}

function bar(value: number, max: number, color: string): string {
  const full = Math.max(0, Math.round(value));
  return `<span style="color:#8a8070">[</span><span style="color:${color}">${'#'.repeat(full)}</span>` +
    `<span style="color:#4a4438">${'·'.repeat(max - full)}</span><span style="color:#8a8070">]</span>`;
}
