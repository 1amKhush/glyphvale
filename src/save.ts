import type { Element } from './enemy';

const KEY = 'glyphvale.save.v1';

export interface SaveData {
  /** Which rune-stones (by quest order) are awake. */
  stones: boolean[];
  unlocked: Element[];
  won: boolean;
}

export function loadSave(): SaveData | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as SaveData) : null;
  } catch {
    return null; // storage blocked or corrupt: start fresh
  }
}

export function writeSave(data: SaveData): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // Storage may be unavailable (private mode); progress simply isn't kept.
  }
}

export function clearSave(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
