// 距離・獲得標高・時間と、標高グラフ用の形を作る（変換の Worker と画面の両方から使う）
import { keepMask } from './simplify.js';
import { encodeInts } from './format.js';

const R = 6371008.8, RAD = Math.PI / 180;

// 2点間の距離（m）
export function dist(lon1, lat1, lon2, lat2) {
  const a = Math.sin((lat2 - lat1) * RAD / 2) ** 2
    + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin((lon2 - lon1) * RAD / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// [[lon, lat], ...] の線の長さ（m）
export function lengthOf(coords) {
  let s = 0;
  for (let i = 1; i < coords.length; i++) s += dist(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  return s;
}

// 変換前の生の点から数える。segs = [{ pts: [lon, lat, ...], zs: [標高], ts: [時刻 ms] }]
// 距離は 2m で間引いた線で測る（止まっているときの GPS の揺れを足さないため）
export function trackStats(segs) {
  let total = 0, npts = 0, nz = 0, nzero = 0, tFirst = Infinity, tLast = -Infinity, move = 0;
  const D = [], Z = [];
  for (const { pts, zs, ts } of segs) {
    const n = pts.length / 2;
    const keep = keepMask(pts, 2);
    const cum = new Float64Array(n);
    let k = 0;
    for (let i = 1; i < n; i++) {
      if (!keep[i]) continue;
      const seg = dist(pts[2 * k], pts[2 * k + 1], pts[2 * i], pts[2 * i + 1]);
      for (let j = k + 1; j <= i; j++) cum[j] = cum[k] + seg * (j - k) / (i - k);
      k = i;
    }
    let pi = -1;
    for (let i = 0; i < n; i++) {
      npts++;
      const z = zs?.[i];
      if (Number.isFinite(z)) { nz++; if (z === 0) nzero++; D.push(total + cum[i]); Z.push(z); }
      const t = ts?.[i];
      if (!Number.isFinite(t)) continue;
      if (t < tFirst) tFirst = t;
      if (t > tLast) tLast = t;
      if (pi >= 0) {
        // 1 m/s より速く進んだ間だけを「動いていた時間」にする。10分以上あいたところは休み
        const dt = (t - ts[pi]) / 1000;
        if (dt > 0 && dt <= 600 && dist(pts[2 * pi], pts[2 * pi + 1], pts[2 * i], pts[2 * i + 1]) / dt > 1) move += dt;
      }
      pi = i;
    }
    total += cum[n - 1];
  }
  const stats = { dist: Math.round(total) };
  if (tLast > tFirst) {
    stats.time = Math.round((tLast - tFirst) / 1000);
    if (move > 0) stats.move = Math.round(move);
  }
  let prof;
  // 標高が半分以上の点にあり、ほとんど 0 でもない（地面に貼りつけただけの KML ではない）ときだけ使う
  if (nz > npts / 2 && nzero < nz * 0.9) {
    const e = elevation(D, Z);
    Object.assign(stats, e.stats);
    prof = e.prof;
  }
  return { stats, prof };
}

// 距離 D（m）ごとの標高 Z の列から、獲得標高と保存用のグラフを作る
// 20m ごとの平均にならしてから、3m を超えて上り下りしたぶんだけ数える（細かな揺れを数えない）
export function elevation(D, Z) {
  const bd = [], bz = [];
  let sd = 0, sz = 0, c = 0, edge = D[0] + 20;
  for (let i = 0; i < D.length; i++) {
    if (D[i] >= edge && c) {
      bd.push(sd / c); bz.push(sz / c);
      sd = sz = c = 0;
      while (edge <= D[i]) edge += 20;
    }
    sd += D[i]; sz += Z[i]; c++;
  }
  if (c) { bd.push(sd / c); bz.push(sz / c); }
  let gain = 0, loss = 0, ref = bz[0], zmax = -Infinity, zmin = Infinity;
  for (const z of bz) {
    if (z - ref >= 3) { gain += z - ref; ref = z; } else if (ref - z >= 3) { loss += ref - z; ref = z; }
    if (z > zmax) zmax = z;
    if (z < zmin) zmin = z;
  }
  // 保存するグラフは 600 点まで
  const step = Math.ceil(bd.length / 600), flat = [];
  for (let i = 0; i < bd.length; i += step) {
    let a = 0, b = 0, m = 0;
    for (let j = i; j < Math.min(i + step, bd.length); j++) { a += bd[j]; b += bz[j]; m++; }
    flat.push(Math.round(a / m), Math.round(b / m * 10));
  }
  return {
    stats: { gain: Math.round(gain), loss: Math.round(loss), zmax: Math.round(zmax), zmin: Math.round(zmin) },
    prof: encodeInts(flat),
  };
}
