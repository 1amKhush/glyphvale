import type { AsciiRenderer } from './ascii';
import { placeOnGrid } from './hud';

export type Screen = 'title' | 'playing' | 'paused' | 'settings';

export interface Settings {
  /** Glyph cell width in CSS px (height follows at 1.75×). */
  cell: number;
  /** 0..10 */
  volume: number;
  /** 1..10 */
  sensitivity: number;
  showFps: boolean;
}

const SETTINGS_KEY = 'glyphvale.settings.v1';
const DEFAULTS: Settings = { cell: 7, volume: 8, sensitivity: 5, showFps: false };

const TITLE = [
  '  ____ _  __   ______  _   ___     ___    _     _____ ',
  ' / ___| | \\ \\ / /  _ \\| | | \\ \\   / / \\  | |   | ____|',
  '| |  _| |  \\ V /| |_) | |_| |\\ \\ / / _ \\ | |   |  _|  ',
  '| |_| | |___| | |  __/|  _  | \\ V / ___ \\| |___| |___ ',
  ' \\____|_____|_| |_|   |_| |_|  \\_/_/   \\_\\_____|_____|',
];

const CONTROLS = [
  'WASD move · Shift run · Space dodge · click / J attack',
  'E awaken a rune-stone · 1-3 or Q change rune · Esc pause',
];

interface Item { label: () => string; act?: () => void; adjust?: (dir: number) => void }

export interface MenuActions {
  hasSave: boolean;
  start(): void;
  newGame(): void;
  quitToTitle(): void;
  settingsChanged(s: Settings): void;
  sound(kind: 'move' | 'select'): void;
}

/** Title, pause and settings screens, drawn as grid-snapped text over the live (frozen) scene. */
export class Menu {
  screen: Screen = 'title';
  readonly settings: Settings;
  private returnTo: Screen = 'title';
  private cursor = 0;
  private readonly layer = document.createElement('div');

  constructor(private readonly ascii: AsciiRenderer, private readonly actions: MenuActions) {
    let stored: Partial<Settings> = {};
    try {
      stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    } catch {
      // unreadable settings: defaults
    }
    this.settings = { ...DEFAULTS, ...stored };
    Object.assign(this.layer.style, { position: 'fixed', inset: '0', pointerEvents: 'none' });
    document.body.append(this.layer);
  }

  get open(): boolean {
    return this.screen !== 'playing';
  }

  /** On the title or in settings opened from it: show the title backdrop, not the game HUD. */
  get onTitle(): boolean {
    return this.screen === 'title' || (this.screen === 'settings' && this.returnTo === 'title');
  }

  pause(): void {
    if (this.screen !== 'playing') return;
    this.go('paused');
  }

  /** Keyboard while a menu is open. Returns true if consumed. */
  key(code: string): boolean {
    if (!this.open) return false;
    const items = this.items();
    if (code === 'ArrowUp' || code === 'KeyW') this.move(-1, items.length);
    else if (code === 'ArrowDown' || code === 'KeyS') this.move(1, items.length);
    else if (code === 'ArrowLeft' || code === 'KeyA') items[this.cursor]?.adjust?.(-1);
    else if (code === 'ArrowRight' || code === 'KeyD') items[this.cursor]?.adjust?.(1);
    else if (code === 'Enter' || code === 'Space' || code === 'KeyE') this.select(items[this.cursor]);
    else if (code === 'Escape' || code === 'KeyP') {
      if (this.screen === 'settings') this.go(this.returnTo);
      else if (this.screen === 'paused') this.select({ label: () => '', act: () => this.resume() });
    } else return false;
    return true;
  }

  private move(dir: number, n: number): void {
    this.cursor = (this.cursor + dir + n) % n;
    this.actions.sound('move');
  }

  private select(item: Item | undefined): void {
    if (!item?.act) return;
    this.actions.sound('select');
    item.act();
  }

  private go(screen: Screen): void {
    if (screen === 'settings') this.returnTo = this.screen;
    this.screen = screen;
    this.cursor = 0;
  }

  private resume(): void {
    this.screen = 'playing';
    this.actions.start();
  }

  private change(patch: Partial<Settings>): void {
    Object.assign(this.settings, patch);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // storage unavailable: settings last for this session
    }
    this.actions.settingsChanged(this.settings);
    this.actions.sound('move');
  }

  private items(): Item[] {
    const s = this.settings;
    const slider = (v: number, max: number) => `${'#'.repeat(v)}${'·'.repeat(max - v)}`;
    switch (this.screen) {
      case 'title':
        return [
          { label: () => (this.actions.hasSave ? 'continue' : 'begin'), act: () => this.resume() },
          ...(this.actions.hasSave ? [{ label: () => 'new game', act: () => this.actions.newGame() }] : []),
          { label: () => 'settings', act: () => this.go('settings') },
        ];
      case 'paused':
        return [
          { label: () => 'resume', act: () => this.resume() },
          { label: () => 'settings', act: () => this.go('settings') },
          { label: () => 'quit to title', act: () => { this.go('title'); this.actions.quitToTitle(); } },
        ];
      case 'settings':
        return [
          { label: () => `glyph size  < ${s.cell} >`, adjust: (d) => this.change({ cell: Math.min(12, Math.max(6, s.cell + d)) }) },
          { label: () => `volume      [${slider(s.volume, 10)}]`, adjust: (d) => this.change({ volume: Math.min(10, Math.max(0, s.volume + d)) }) },
          { label: () => `mouse       [${slider(s.sensitivity, 10)}]`, adjust: (d) => this.change({ sensitivity: Math.min(10, Math.max(1, s.sensitivity + d)) }) },
          { label: () => `show fps    < ${s.showFps ? 'on' : 'off'} >`, adjust: () => this.change({ showFps: !s.showFps }) },
          { label: () => 'back', act: () => this.go(this.returnTo) },
        ];
      default:
        return [];
    }
  }

  /** Redraws the open screen (call every frame; cheap). */
  render(): void {
    this.layer.style.display = this.open ? '' : 'none';
    if (!this.open) return;
    const { cols, rows } = this.ascii;
    const lines: { text: string; color: string; row: number; item?: Item; index?: number }[] = [];
    const top = Math.floor(rows * 0.18);
    if (this.screen === 'title') {
      TITLE.forEach((t, i) => lines.push({ text: t, color: '#ffd27a', row: top + i }));
      lines.push({ text: 'wake the three stones · break the hollow warden', color: '#c9b98f', row: top + TITLE.length + 2 });
    } else {
      const heading = this.screen === 'paused' ? '· paused ·' : '· settings ·';
      lines.push({ text: heading.split('').join(' '), color: '#ffd27a', row: top + 3 });
    }
    const start = top + (this.screen === 'title' ? TITLE.length + 6 : 7);
    this.items().forEach((item, i) => {
      const sel = i === this.cursor;
      lines.push({ text: sel ? `>  ${item.label()}  <` : item.label(), color: sel ? '#ffd27a' : '#8a8070', row: start + i * 2, item, index: i });
    });
    if (this.screen === 'settings') lines.push({ text: '← → adjust · enter select · esc back', color: '#5a5448', row: start + 11 });
    else CONTROLS.forEach((c, i) => lines.push({ text: c, color: '#5a5448', row: rows - 5 + i }));

    while (this.layer.children.length < lines.length) {
      const el = document.createElement('div');
      el.addEventListener('pointerdown', (e) => {
        if (!el.dataset.index) return; // headings and hints are not clickable
        const i = Number(el.dataset.index);
        e.stopPropagation();
        this.cursor = i;
        const item = this.items()[i];
        if (item?.act) this.select(item);
        else item?.adjust?.(1);
      });
      this.layer.append(el);
    }
    [...this.layer.children].forEach((node, i) => {
      const el = node as HTMLElement;
      const line = lines[i];
      el.style.display = line ? '' : 'none';
      if (!line) return;
      el.textContent = line.text;
      el.style.color = line.color;
      el.style.pointerEvents = line.item ? 'auto' : 'none';
      el.style.cursor = line.item ? 'pointer' : 'default';
      el.dataset.index = line.index === undefined ? '' : String(line.index);
      placeOnGrid(this.ascii, el, Math.floor((cols - line.text.length) / 2), line.row);
    });
  }
}
