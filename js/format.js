// 軽量ファイル（*.line.json）の形と、線の符号化（Google の encoded polyline、精度 1e-5 度 ≒ 1m）
//
// { "type": "kml-light", "v": 1, "name": "...", "date": "YYYY-MM-DD", "dateEnd": "YYYY-MM-DD", "bbox": [西, 南, 東, 北],
//   "lines": [ { "name": "...", "color": "#rrggbb", "width": 4, "p": "<encoded polyline>" } ] }
// date・dateEnd・width はなくてもよい。dateEnd は何日かにわたるときの最後の日（date より後）
// あってもよいもの："memo"（メモ）、"stats"（距離 dist m・獲得標高 gain / loss m・最高最低 zmax / zmin m・
//   かかった時間 time 秒・動いていた時間 move 秒・地理院の標高から求めたなら dem: 1）、
//   "prof"（標高グラフ：距離 m と標高 0.1m の組を差分で符号化）

export const FORMAT = 'kml-light';
const FACTOR = 1e5;
const STAT_KEYS = new Set(['dist', 'gain', 'loss', 'zmax', 'zmin', 'time', 'move', 'dem']);

// 外から来たファイルを信用しない：形が崩れていたり、変な値が入っていたりするものは受け取らない
export function isLight(obj) {
  return !!obj && obj.type === FORMAT && typeof obj.name === 'string'
    && (obj.date === undefined || obj.date === '' || /^\d{4}-\d{2}-\d{2}$/.test(obj.date))
    && (obj.dateEnd === undefined || (/^\d{4}-\d{2}-\d{2}$/.test(obj.dateEnd) && !!obj.date && obj.dateEnd > obj.date))
    && Array.isArray(obj.bbox) && obj.bbox.length === 4 && obj.bbox.every(Number.isFinite)
    && (obj.memo === undefined || (typeof obj.memo === 'string' && obj.memo.length <= 5000))
    && (obj.stats === undefined || (!!obj.stats && typeof obj.stats === 'object' && !Array.isArray(obj.stats)
      && Object.entries(obj.stats).every(([k, v]) => STAT_KEYS.has(k) && Number.isFinite(v))))
    && (obj.prof === undefined || (typeof obj.prof === 'string' && /^[?-~]*$/.test(obj.prof)))
    && Array.isArray(obj.lines) && obj.lines.length > 0
    && obj.lines.every(l => l && typeof l.p === 'string' && /^#[0-9a-f]{6}$/i.test(l.color)
      && (l.name === undefined || typeof l.name === 'string')
      && (l.width === undefined || Number.isFinite(l.width)));
}

function encNum(v) {
  v = v < 0 ? ~(v << 1) : v << 1;
  let s = '';
  while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
  return s + String.fromCharCode(v + 63);
}

// [lon, lat, ...] → 文字列。丸めたあと同じになった点は捨てる
export function encode(pts) {
  let out = '', plat = 0, plon = 0;
  for (let i = 0; i < pts.length; i += 2) {
    const lat = Math.round(pts[i + 1] * FACTOR), lon = Math.round(pts[i] * FACTOR);
    if (i > 0 && lat === plat && lon === plon) continue;
    out += encNum(lat - plat) + encNum(lon - plon);
    plat = lat;
    plon = lon;
  }
  return out;
}

// 整数の列を、2つずつの組の差分で符号化する（標高グラフ用）
export function encodeInts(arr) {
  let s = '';
  for (let i = 0; i < arr.length; i++) s += encNum(arr[i] - (i >= 2 ? arr[i - 2] : 0));
  return s;
}
export function decodeInts(str) {
  const out = [];
  let i = 0;
  while (i < str.length) {
    let r = 0, sh = 0, b;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20 && i < str.length);
    out.push((r & 1 ? ~(r >> 1) : r >> 1) + (out.length >= 2 ? out[out.length - 2] : 0));
  }
  return out;
}

// 文字列 → [[lon, lat], ...]
export function decode(str) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let r = 0, sh = 0, b;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < str.length) {
    lat += next();
    lon += next();
    out.push([lon / FACTOR, lat / FACTOR]);
  }
  return out;
}

const esc = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

// 軽量データ → KML 文字列。look = { color, width } を渡すと、線の色・太さをそれにする
export function toKml(data, look = {}) {
  const lineColor = l => look.color || l.color, lineWidth = l => look.width || l.width || 4;
  const colors = [...new Set(data.lines.map(l => lineColor(l) + '|' + lineWidth(l)))];
  const styles = colors.map((k, i) => {
    const [c, w] = k.split('|');
    const abgr = 'ff' + c.slice(5, 7) + c.slice(3, 5) + c.slice(1, 3);
    return `<Style id="s${i}"><LineStyle><color>${abgr}</color><width>${w}</width></LineStyle></Style>`;
  });
  const marks = data.lines.map(l => {
    const s = colors.indexOf(lineColor(l) + '|' + lineWidth(l));
    const coords = decode(l.p).map(([x, y]) => x.toFixed(5) + ',' + y.toFixed(5)).join(' ');
    return `<Placemark><name>${esc(l.name || '')}</name><styleUrl>#s${s}</styleUrl>` +
      `<LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`;
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    `<name>${esc(data.name || '')}</name>\n${styles.join('\n')}\n${marks.join('\n')}\n</Document></kml>\n`;
}

// たくさんのルートを1つの KML にする（Google マイマップに読み込ませる用）。
// items = [{ data, color, width, desc }]。線1本を1つの目印にする（マイマップは1レイヤーに2,000個まで）
export function toKmlMany(name, items) {
  const keys = [...new Set(items.map(it => it.color + '|' + it.width))];
  const styles = keys.map((k, i) => {
    const [c, w] = k.split('|');
    const abgr = 'ff' + c.slice(5, 7) + c.slice(3, 5) + c.slice(1, 3);
    return `<Style id="s${i}"><LineStyle><color>${abgr}</color><width>${w}</width></LineStyle></Style>`;
  });
  const marks = items.flatMap(it => {
    const s = keys.indexOf(it.color + '|' + it.width);
    const head = `<Placemark><name>${esc(it.data.name || '')}</name>` + (it.desc ? `<description>${esc(it.desc)}</description>` : '');
    return it.data.lines.map(l => head + `<styleUrl>#s${s}</styleUrl><LineString><tessellate>1</tessellate><coordinates>` +
      decode(l.p).map(([x, y]) => x.toFixed(5) + ',' + y.toFixed(5)).join(' ') + '</coordinates></LineString></Placemark>');
  });

  return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    `<name>${esc(name)}</name>\n${styles.join('\n')}\n${marks.join('\n')}\n</Document></kml>\n`;
}

