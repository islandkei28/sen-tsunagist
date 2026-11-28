// 標高の入っていないルートに、国土地理院の標高タイル（dem_png、日本国内だけ）から標高を付ける
import { dist, elevation } from './stats.js';

const DEM = 'https://cyberjapandata.gsi.go.jp/xyz/dem_png/';

// lines = [[[lon, lat], ...], ...] → { stats, prof }。取れないときは投げる
export async function demProfile(lines, onProgress) {
  let total = 0;
  for (const c of lines) for (let i = 1; i < c.length; i++) total += dist(c[i - 1][0], c[i - 1][1], c[i][0], c[i][1]);
  // 長いルートほど粗いタイルにして、読む枚数を抑える（ズーム14で1画素およそ10m）
  const z = total > 300e3 ? 12 : total > 100e3 ? 13 : 14;
  const step = Math.max(20, total / 4000);
  const scale = 256 * 2 ** z;

  // 線に沿って step m ごとに点を取る
  const samples = [];
  const add = (d, lon, lat) => {
    const x = (lon + 180) / 360 * scale;
    const s = Math.sin(lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
    samples.push({ d, tx: Math.floor(x / 256), ty: Math.floor(y / 256), px: Math.floor(x) & 255, py: Math.floor(y) & 255 });
  };
  let base = 0;
  for (const c of lines) {
    add(base, c[0][0], c[0][1]);
    let pos = step;
    for (let i = 1; i < c.length; i++) {
      const [x0, y0] = c[i - 1], [x1, y1] = c[i];
      const L = dist(x0, y0, x1, y1);
      while (pos <= L) { add(base + pos, x0 + (x1 - x0) * pos / L, y0 + (y1 - y0) * pos / L); pos += step; }
      pos -= L;
      base += L;
    }
    add(base, c[c.length - 1][0], c[c.length - 1][1]);
  }

  const byTile = new Map();
  for (const s of samples) {
    const k = s.tx + '/' + s.ty;
    if (!byTile.has(k)) byTile.set(k, []);
    byTile.get(k).push(s);
  }
  const keys = [...byTile.keys()];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let done = 0;
  const work = async () => {
    for (let k; (k = keys.pop()) !== undefined;) {
      const px = await readTile(`${DEM}${z}/${k}.png`, ctx);
      for (const s of byTile.get(k)) s.z = px ? height(px, s.px, s.py) : NaN;
      onProgress?.(++done / byTile.size);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));

  const D = [], Z = [];
  for (const s of samples) if (Number.isFinite(s.z)) { D.push(s.d); Z.push(s.z); }
  if (D.length < samples.length / 2) throw new Error('標高を取れませんでした（日本の外や海の上は取れません）');
  const e = elevation(D, Z);
  return { stats: { dist: Math.round(total), ...e.stats, dem: 1 }, prof: e.prof };
}

async function readTile(url, ctx) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;  // 海の上などはタイルがない
    const bmp = await createImageBitmap(await res.blob());
    ctx.clearRect(0, 0, 256, 256);
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    return ctx.getImageData(0, 0, 256, 256).data;
  } catch {
    return null;
  }
}

// 色 → 標高（m）。(R, G, B) = 2^16 R + 2^8 G + B が 0.01m 単位。2^23 は「値なし」
function height(px, x, y) {
  const i = (y * 256 + x) * 4;
  if (px[i + 3] === 0) return NaN;
  const v = px[i] * 65536 + px[i + 1] * 256 + px[i + 2];
  if (v === 8388608) return NaN;
  return (v < 8388608 ? v : v - 16777216) * 0.01;
}
