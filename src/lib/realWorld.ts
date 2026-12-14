/**
 * 実世界サイズ比較（SPEC Phase 2-3、補助表示）。
 * 面積は内水面を含む総面積の概数（km²）。出典によって数 % 程度の差があるので「目安」として表示する。
 */

export interface RealCountry {
  name: string;
  areaKm2: number;
}

export const REAL_COUNTRIES: readonly RealCountry[] = [
  { name: 'ロシア', areaKm2: 17_098_242 },
  { name: '南極大陸', areaKm2: 14_200_000 },
  { name: 'カナダ', areaKm2: 9_984_670 },
  { name: 'アメリカ合衆国', areaKm2: 9_833_517 },
  { name: '中国', areaKm2: 9_596_960 },
  { name: 'ブラジル', areaKm2: 8_515_770 },
  { name: 'オーストラリア', areaKm2: 7_741_220 },
  { name: 'インド', areaKm2: 3_287_263 },
  { name: 'アルゼンチン', areaKm2: 2_780_400 },
  { name: 'カザフスタン', areaKm2: 2_724_900 },
  { name: 'グリーンランド', areaKm2: 2_166_086 },
  { name: 'メキシコ', areaKm2: 1_964_375 },
  { name: 'インドネシア', areaKm2: 1_904_569 },
  { name: 'イラン', areaKm2: 1_648_195 },
  { name: 'モンゴル', areaKm2: 1_564_116 },
  { name: '南アフリカ', areaKm2: 1_219_090 },
  { name: 'エジプト', areaKm2: 1_001_450 },
  { name: 'トルコ', areaKm2: 783_562 },
  { name: 'フランス（本土）', areaKm2: 551_500 },
  { name: 'スペイン', areaKm2: 505_370 },
  { name: 'スウェーデン', areaKm2: 450_295 },
  { name: '日本', areaKm2: 377_975 },
  { name: 'ドイツ', areaKm2: 357_022 },
  { name: 'フィンランド', areaKm2: 338_145 },
  { name: 'ノルウェー', areaKm2: 323_802 },
  { name: 'イタリア', areaKm2: 301_340 },
  { name: 'ニュージーランド', areaKm2: 268_838 },
  { name: 'イギリス', areaKm2: 243_610 },
  { name: 'アイスランド', areaKm2: 103_000 },
  { name: '韓国', areaKm2: 99_720 },
  { name: 'オーストリア', areaKm2: 83_871 },
  { name: 'アイルランド', areaKm2: 70_273 },
  { name: 'オランダ', areaKm2: 41_543 },
  { name: 'スイス', areaKm2: 41_277 },
  { name: '台湾', areaKm2: 35_980 },
  { name: 'ベルギー', areaKm2: 30_528 },
  { name: 'ルクセンブルク', areaKm2: 2_586 },
  { name: 'シンガポール', areaKm2: 719 },
];

export const JAPAN_AREA_KM2 = 377_975;

export interface Comparison {
  name: string;
  areaKm2: number;
  /** 対象の面積 ÷ 実在国の面積 */
  ratio: number;
}

/** 「日本の約 1.42 倍」形式の文言 */
export function formatRatio(c: Comparison): string {
  const r = c.ratio;
  if (r >= 0.95 && r <= 1.05) return `${c.name}とほぼ同じ（${r.toFixed(2)} 倍）`;
  if (r >= 100) return `${c.name}の約 ${Math.round(r).toLocaleString()} 倍`;
  if (r >= 10) return `${c.name}の約 ${r.toFixed(1)} 倍`;
  if (r >= 1) return `${c.name}の約 ${r.toFixed(2)} 倍`;
  const inv = 1 / r;
  return `${c.name}の約 ${r < 0.01 ? r.toPrecision(2) : r.toFixed(2)} 倍（約 ${inv >= 10 ? Math.round(inv).toLocaleString() : inv.toFixed(1)} 分の 1）`;
}

/**
 * 面積が近い実在国（対数で近い順）を count 件と、日本との比較を返す。
 * 日本が「近い国」に含まれる場合は重複させない。
 */
export function compareToRealWorld(areaKm2: number, count = 3): { japan: Comparison; nearest: Comparison[] } {
  const toCmp = (c: RealCountry): Comparison => ({ name: c.name, areaKm2: c.areaKm2, ratio: areaKm2 / c.areaKm2 });
  const japan = toCmp({ name: '日本', areaKm2: JAPAN_AREA_KM2 });
  if (!(areaKm2 > 0)) return { japan, nearest: [] };
  const nearest = REAL_COUNTRIES.filter((c) => c.name !== '日本')
    .map(toCmp)
    .sort((a, b) => Math.abs(Math.log(a.ratio)) - Math.abs(Math.log(b.ratio)))
    .slice(0, count)
    .sort((a, b) => b.areaKm2 - a.areaKm2);
  return { japan, nearest };
}

/**
 * 実在の主要な海・湖（面積の概数 km²。海の範囲の取り方で出典により差があるので「目安」）。
 * 海洋は付属海を含む面積。
 */
export const REAL_WATERS: readonly RealCountry[] = [
  { name: '太平洋', areaKm2: 165_250_000 },
  { name: '大西洋', areaKm2: 106_460_000 },
  { name: 'インド洋', areaKm2: 70_560_000 },
  { name: '南極海', areaKm2: 21_960_000 },
  { name: '北極海', areaKm2: 14_060_000 },
  { name: '南シナ海', areaKm2: 3_500_000 },
  { name: 'カリブ海', areaKm2: 2_754_000 },
  { name: '地中海', areaKm2: 2_510_000 },
  { name: 'ベーリング海', areaKm2: 2_000_000 },
  { name: 'オホーツク海', areaKm2: 1_583_000 },
  { name: 'メキシコ湾', areaKm2: 1_550_000 },
  { name: '日本海', areaKm2: 978_000 },
  { name: '北海', areaKm2: 575_000 },
  { name: '紅海', areaKm2: 438_000 },
  { name: '黒海', areaKm2: 436_000 },
  { name: 'バルト海', areaKm2: 377_000 },
  { name: 'カスピ海', areaKm2: 371_000 },
  { name: 'ペルシャ湾', areaKm2: 251_000 },
  { name: 'スペリオル湖', areaKm2: 82_100 },
  { name: 'ビクトリア湖', areaKm2: 68_800 },
  { name: 'ヒューロン湖', areaKm2: 59_600 },
  { name: 'ミシガン湖', areaKm2: 58_000 },
  { name: 'タンガニーカ湖', areaKm2: 32_900 },
  { name: 'バイカル湖', areaKm2: 31_500 },
  { name: 'マラウイ湖', areaKm2: 29_600 },
  { name: 'エリー湖', areaKm2: 25_700 },
  { name: 'ラドガ湖', areaKm2: 17_700 },
  { name: 'チチカカ湖', areaKm2: 8_370 },
  { name: 'レマン湖', areaKm2: 580 },
  { name: '琵琶湖', areaKm2: 669 },
  { name: '霞ヶ浦', areaKm2: 168 },
];

export const BIWA_AREA_KM2 = 669;

/**
 * 水域の面積を実在の海・湖・国と比べる（対数で近い順）。
 * 琵琶湖は身近な目安として常に添える（近い水域に含まれていれば重複させない）。
 */
export function compareWaterToRealWorld(
  areaKm2: number,
  count = 3,
): { waters: Comparison[]; biwa: Comparison | null; countries: Comparison[]; japan: Comparison } {
  const toCmp = (c: RealCountry): Comparison => ({ name: c.name, areaKm2: c.areaKm2, ratio: areaKm2 / c.areaKm2 });
  const { japan, nearest } = compareToRealWorld(areaKm2, 2);
  if (!(areaKm2 > 0)) return { waters: [], biwa: null, countries: [], japan };
  const byLog = (a: Comparison, b: Comparison) => Math.abs(Math.log(a.ratio)) - Math.abs(Math.log(b.ratio));
  const waters = REAL_WATERS.map(toCmp)
    .sort(byLog)
    .slice(0, count)
    .sort((a, b) => b.areaKm2 - a.areaKm2);
  const biwa = waters.some((w) => w.name === '琵琶湖') ? null : toCmp({ name: '琵琶湖', areaKm2: BIWA_AREA_KM2 });
  return { waters, biwa, countries: nearest, japan };
}

// ---------------------------------------------------------------------------
// 実在の大陸・島（大陸・島タブのサイズ比較用。概数）
// ---------------------------------------------------------------------------

/** 実在の大陸・島の面積（km²、概数。大陸は本土のみ、島は本島のみ） */
export const REAL_LANDS: readonly RealCountry[] = [
  { name: 'ユーラシア大陸', areaKm2: 54_759_000 },
  { name: 'アフリカ大陸', areaKm2: 30_370_000 },
  { name: '北アメリカ大陸', areaKm2: 24_709_000 },
  { name: '南アメリカ大陸', areaKm2: 17_840_000 },
  { name: '南極大陸', areaKm2: 14_200_000 },
  { name: 'オーストラリア大陸', areaKm2: 7_688_000 },
  { name: 'グリーンランド', areaKm2: 2_130_800 },
  { name: 'ニューギニア島', areaKm2: 785_753 },
  { name: 'ボルネオ島', areaKm2: 743_330 },
  { name: 'マダガスカル島', areaKm2: 587_041 },
  { name: 'バフィン島', areaKm2: 507_451 },
  { name: 'スマトラ島', areaKm2: 443_066 },
  { name: '本州', areaKm2: 227_943 },
  { name: 'ビクトリア島', areaKm2: 217_291 },
  { name: 'グレートブリテン島', areaKm2: 209_331 },
  { name: 'エルズミーア島', areaKm2: 196_236 },
  { name: 'スラウェシ島', areaKm2: 180_681 },
  { name: 'ニュージーランド南島', areaKm2: 145_836 },
  { name: 'ジャワ島', areaKm2: 138_794 },
  { name: 'ニュージーランド北島', areaKm2: 111_583 },
  { name: 'ルソン島', areaKm2: 109_965 },
  { name: 'キューバ島', areaKm2: 104_556 },
  { name: 'アイスランド島', areaKm2: 101_826 },
  { name: 'アイルランド島', areaKm2: 84_421 },
  { name: '北海道', areaKm2: 77_984 },
  { name: 'イスパニョーラ島', areaKm2: 76_192 },
  { name: 'サハリン（樺太）', areaKm2: 72_492 },
  { name: 'スリランカ島', areaKm2: 65_610 },
  { name: 'タスマニア島', areaKm2: 64_519 },
  { name: '九州', areaKm2: 36_782 },
  { name: '台湾島', areaKm2: 35_808 },
  { name: '海南島', areaKm2: 33_920 },
  { name: 'シチリア島', areaKm2: 25_711 },
  { name: '四国', areaKm2: 18_297 },
  { name: 'キプロス島', areaKm2: 9_251 },
  { name: 'クレタ島', areaKm2: 8_336 },
  { name: 'マヨルカ島', areaKm2: 3_640 },
  { name: '沖縄本島', areaKm2: 1_208 },
  { name: '佐渡島', areaKm2: 855 },
  { name: '対馬', areaKm2: 696 },
  { name: '淡路島', areaKm2: 592 },
  { name: '屋久島', areaKm2: 505 },
];

export const HONSHU_AREA_KM2 = 227_943;
export const AUSTRALIA_AREA_KM2 = 7_688_000;

/** 陸塊の面積を実在の大陸・島と比べる（近い順に count 件＋本州比・オーストラリア比） */
export function compareLandToRealWorld(
  areaKm2: number,
  count = 3,
): { lands: Comparison[]; honshu: Comparison; australia: Comparison; japan: Comparison } {
  const toCmp = (c: RealCountry): Comparison => ({ name: c.name, areaKm2: c.areaKm2, ratio: areaKm2 / c.areaKm2 });
  const honshu = toCmp({ name: '本州', areaKm2: HONSHU_AREA_KM2 });
  const australia = toCmp({ name: 'オーストラリア大陸', areaKm2: AUSTRALIA_AREA_KM2 });
  const japan = toCmp({ name: '日本', areaKm2: JAPAN_AREA_KM2 });
  if (!(areaKm2 > 0)) return { lands: [], honshu, australia, japan };
  const byLog = (a: Comparison, b: Comparison) => Math.abs(Math.log(a.ratio)) - Math.abs(Math.log(b.ratio));
  const lands = REAL_LANDS.map(toCmp)
    .sort(byLog)
    .slice(0, count)
    .sort((a, b) => b.areaKm2 - a.areaKm2);
  return { lands, honshu, australia, japan };
}
