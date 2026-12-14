/**
 * 海域区分の色名・水域の名前と分類の JSON（waters.json）。
 * { format: 'fictional-map-tool/waters', version: 1, regions: { '#RRGGBB': { name, note } },
 *   waterBodies: { '<幅>x<高さ>:<x>,<y>': { name, kind? } },
 *   maritime?: { settings, bodies },
 *   lands?: { settings: { includeExcluded, continentMinKm2 }, masses: { '<幅>x<高さ>:<x>,<y>': { name?, note?, kind? } } } }
 */

import type { WaterKind } from '../coast/water';
import { hexToKey, keyToHex } from '../color';
import { sanitizeLandMeta, sanitizeLandSettings, type LandMeta, type LandSettings } from '../land/landTable';

export const WATERS_FORMAT = 'fictional-map-tool/waters';

export interface RegionNameEntry {
  name: string;
  note: string;
}

export interface WaterNameEntry {
  name: string;
  kind?: WaterKind;
}

export function serializeWaters(
  regions: Record<string, RegionNameEntry>,
  waterBodies: Record<string, WaterNameEntry>,
  /** 領海・EEZ の設定（任意。{ settings, bodies }） */
  maritime?: unknown,
  /** 大陸・島（陸塊）の設定と名前・メモ（任意） */
  lands?: { settings: LandSettings; masses: LandMeta },
): string {
  return JSON.stringify(
    { format: WATERS_FORMAT, version: 1, regions, waterBodies, ...(maritime ? { maritime } : {}), ...(lands ? { lands } : {}) },
    null,
    2,
  );
}

/** waters.json の大陸・島の設定（含まれていなければ null） */
export function parseLands(text: string): { settings: LandSettings; masses: LandMeta } | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  if (d.format !== WATERS_FORMAT || !d.lands || typeof d.lands !== 'object') return null;
  const l = d.lands as Record<string, unknown>;
  return { settings: sanitizeLandSettings(l.settings), masses: sanitizeLandMeta(l.masses) };
}

export function parseWaters(text: string): { regions: Record<string, RegionNameEntry>; waterBodies: Record<string, WaterNameEntry> } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON として読めません。');
  }
  if (!data || typeof data !== 'object') throw new Error('形式が違います。');
  const d = data as Record<string, unknown>;
  if (d.format !== WATERS_FORMAT) throw new Error('海域・水域の JSON ではありません（format が違います）。');
  const regions: Record<string, RegionNameEntry> = {};
  if (d.regions && typeof d.regions === 'object') {
    for (const [hex, v] of Object.entries(d.regions as Record<string, unknown>)) {
      const key = hexToKey(hex);
      if (key === null || !v || typeof v !== 'object') continue;
      const e = v as Record<string, unknown>;
      regions[keyToHex(key)] = {
        name: typeof e.name === 'string' ? e.name : '',
        note: typeof e.note === 'string' ? e.note : '',
      };
    }
  }
  const waterBodies: Record<string, WaterNameEntry> = {};
  if (d.waterBodies && typeof d.waterBodies === 'object') {
    for (const [k, v] of Object.entries(d.waterBodies as Record<string, unknown>)) {
      if (!/^\d+x\d+:\d+,\d+$/.test(k) || !v || typeof v !== 'object') continue;
      const e = v as Record<string, unknown>;
      waterBodies[k] = {
        name: typeof e.name === 'string' ? e.name : '',
        ...(e.kind === 'sea' || e.kind === 'lake' ? { kind: e.kind } : {}),
      };
    }
  }
  return { regions, waterBodies };
}
