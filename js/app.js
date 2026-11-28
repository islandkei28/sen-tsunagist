import { listRoutes, putRoute, putRoutes, deleteRoute, getMeta, setMeta, listPhotos, putPhotos, deletePhoto, countPhotos } from './store.js';
import { decode, decodeInts, isLight, toKml, toKmlMany } from './format.js';
import { dist, lengthOf } from './stats.js';
import { demProfile } from './dem.js';
import { zipFiles } from './zip.js';

const $ = id => document.getElementById(id);
const GSI = 'https://cyberjapandata.gsi.go.jp/xyz/';
const GSI_ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">国土地理院</a>';
const BASES = [
  { id: 'std', label: '標準', url: GSI + 'std/{z}/{x}/{y}.png', attr: GSI_ATTR },
  { id: 'pale', label: '淡色', url: GSI + 'pale/{z}/{x}/{y}.png', attr: GSI_ATTR },
  { id: 'photo', label: '写真', url: GSI + 'seamlessphoto/{z}/{x}/{y}.jpg', attr: GSI_ATTR },
  // 白地図はズーム5〜14だけ。それより引くと何も出ない（白紙と同じ）
  { id: 'blank', label: '白地図', url: GSI + 'blank/{z}/{x}/{y}.png', minzoom: 5, maxzoom: 14, attr: GSI_ATTR },
  {
    id: 'osm', label: 'OSM', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxzoom: 19,
    attr: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
  },
  { id: 'none', label: '白紙' },   // タイルを読まない。下の白い背景だけ
];
const baseName = b => b.id === 'osm' ? 'OpenStreetMap' : b.id === 'none' ? '白紙（地図なし）' : '地理院 ' + b.label;
const BACKUP = 'kml-light-backup';
const YEAR_COLORS = ['#e6194b', '#3c78d8', '#2e9d4f', '#f58231', '#911eb4', '#0aa5b5', '#d4a017', '#c2185b', '#6d4c41', '#455a64'];
// 新しいタグの色の候補（使っていない色から順に出す。あとで好きな色に変えられる）
const TAG_COLORS = ['#e6194b', '#3c78d8', '#2e9d4f', '#f58231', '#911eb4', '#0aa5b5', '#d4a017', '#c2185b', '#6d4c41', '#222222'];
const WIDTHS = [[0, '元のまま'], [2, '細い'], [4, 'ふつう'], [6, '太い'], [9, 'とても太い']];
const HEAT_COLOR = '#d7301f';

let routes = [];            // 保存したルート { id, created, visible, bytes, src: { name, bytes }, tag, width, data }
let tags = [];              // { id, name, color }。ルートの色はタグの色になる
let heatMode = false;       // 重ね描き：全部を同じ色の半透明で描き、よく通る道ほど濃く見せる
let photoCount = new Map(); // ルート id → 写真の枚数
let preview = null;         // 変換したがまだ保存していないデータ
let yearMode = false;
let filterText = '';
const openYears = new Set();
let openYearsInit = false;
const featureCache = new Map();

const yearOf = data => (data.date || '').slice(0, 4);
// 「2025-08-10」「2025-08-10〜08-12」「2025-12-30〜2026-01-02」
function fmtDate(data) {
  if (!data.date) return '';
  if (!data.dateEnd) return data.date;
  return data.date + '〜' + (data.dateEnd.slice(0, 4) === data.date.slice(0, 4) ? data.dateEnd.slice(5) : data.dateEnd);
}
const yearColor = y => YEAR_COLORS[+y % YEAR_COLORS.length];
const tagOf = r => (r.tag && tags.find(t => t.id === r.tag)) || null;
const lineColor = (r, l) => tagOf(r)?.color || l.color;
const lineWidth = (r, l) => r.width || Math.min(Math.max(l.width || 4, 3), 8);
const routeColor = r => tagOf(r)?.color || r.data.lines[0]?.color || '#888';

// 距離（m）：取り込んだときに数えたもの。古いルートは線から測る
const distCache = new Map();
function routeDist(r) {
  if (Number.isFinite(r.data.stats?.dist)) return r.data.stats.dist;
  let d = distCache.get(r.id);
  if (d === undefined) { d = r.data.lines.reduce((s, l) => s + lengthOf(decode(l.p)), 0); distCache.set(r.id, d); }
  return d;
}
const fmtKm = m => (m < 100000 ? (m / 1000).toFixed(1) : Math.round(m / 1000).toLocaleString('ja-JP')) + ' km';
const fmtDur = s => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;

// ---------- 地図 ----------

// 前に選んだ背景地図（この端末だけの覚え書き。読めなくても困らない）
let baseIdx = 0;
try { baseIdx = Math.max(0, BASES.findIndex(b => b.id === localStorage.getItem('base'))); } catch { /* 使えなくてもよい */ }

// CSP で blob: の Worker を禁じているので、MapLibre の Worker は別ファイルから読む
maplibregl.setWorkerUrl('vendor/maplibre-gl-4.7.1/maplibre-gl-csp-worker.js');

const map = new maplibregl.Map({
  container: 'map',
  center: [138, 37],
  zoom: 4.3,
  attributionControl: { compact: true },
  style: {
    version: 8,
    sources: Object.fromEntries(BASES.filter(b => b.url).map(b => [b.id, {
      type: 'raster', tiles: [b.url], tileSize: 256, minzoom: b.minzoom || 0, maxzoom: b.maxzoom || 18, attribution: b.attr,
    }])),
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': '#ffffff' } },
      ...BASES.filter(b => b.url).map(b => ({
        id: b.id, type: 'raster', source: b.id, layout: { visibility: b === BASES[baseIdx] ? 'visible' : 'none' },
      })),
    ],
  },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true, positionOptions: { enableHighAccuracy: true } }), 'top-right');

const mapReady = new Promise(res => map.on('load', res));
mapReady.then(() => {
  map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const layout = { 'line-join': 'round', 'line-cap': 'round' };
  map.addLayer({
    id: 'route-casing', type: 'line', source: 'routes', layout,
    paint: { 'line-color': '#fff', 'line-width': ['+', ['get', 'width'], 3], 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'route-line', type: 'line', source: 'routes', layout,
    paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] },
  });
  map.on('click', 'route-line', e => {
    const p = e.features[0].properties;
    const r = routes.find(x => x.id === p.rid);
    const div = document.createElement('div');
    div.innerHTML = '<b></b><br><small></small><br><small class="st"></small>';
    div.querySelector('b').textContent = p.name || '（名前なし）';
    div.querySelector('small').textContent = [p.route, p.date].filter(Boolean).join('・');
    if (r) {
      div.querySelector('.st').textContent = statLine(r);
      const b = document.createElement('button');
      b.className = 'pop-btn';
      b.textContent = '標高グラフ';
      b.onclick = () => { pop.remove(); openProfile(r); };
      div.append(b);
    }
    const pop = new maplibregl.Popup().setLngLat(e.lngLat).setDOMContent(div).addTo(map);
  });
  map.on('mouseenter', 'route-line', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'route-line', () => { map.getCanvas().style.cursor = ''; });
  redraw();
});

// 背景地図は一覧から選ぶ
function renderBaseMenu() {
  $('baseBtn').textContent = `地図：${BASES[baseIdx].label} ▾`;
  $('baseMenu').textContent = '';
  BASES.forEach((b, i) => {
    const btn = document.createElement('button');
    btn.setAttribute('role', 'menuitemradio');
    btn.setAttribute('aria-checked', i === baseIdx);
    btn.textContent = baseName(b);
    btn.onclick = () => setBase(i);
    $('baseMenu').append(btn);
  });
}
function showBaseMenu(show) {
  $('baseMenu').hidden = !show;
  $('baseBtn').setAttribute('aria-expanded', show);
}
async function setBase(i) {
  showBaseMenu(false);
  await mapReady;
  if (BASES[baseIdx].url) map.setLayoutProperty(BASES[baseIdx].id, 'visibility', 'none');
  baseIdx = i;
  if (BASES[baseIdx].url) map.setLayoutProperty(BASES[baseIdx].id, 'visibility', 'visible');
  try { localStorage.setItem('base', BASES[i].id); } catch { /* 覚えられなくてもよい */ }
  renderBaseMenu();
}
renderBaseMenu();
$('baseBtn').onclick = e => { e.stopPropagation(); showBaseMenu($('baseMenu').hidden); };
document.addEventListener('click', e => { if (!$('baseMenu').contains(e.target)) showBaseMenu(false); });

function features(r) {
  let f = featureCache.get(r.id);
  if (!f) {
    const data = r.data;
    f = data.lines.map(l => ({
      type: 'Feature',
      properties: {
        rid: r.id, name: l.name, route: data.name, date: fmtDate(data), year: yearOf(data),
        color: lineColor(r, l), width: lineWidth(r, l),
      },
      geometry: { type: 'LineString', coordinates: decode(l.p) },
    }));
    featureCache.set(r.id, f);
  }
  return f;
}

function redraw() {
  const src = map.getSource('routes');
  if (!src) return;
  const all = [];
  for (const r of routes) if (r.visible) all.push(...features(r));
  if (preview) all.push(...features({ id: 'preview', data: preview }));
  src.setData({ type: 'FeatureCollection', features: all });

  const years = [...new Set(all.map(f => f.properties.year).filter(Boolean))];
  let color = ['get', 'color'];
  map.setLayoutProperty('route-casing', 'visibility', heatMode ? 'none' : 'visible');
  map.setPaintProperty('route-line', 'line-opacity', heatMode ? 0.3 : 1);
  if (heatMode) color = HEAT_COLOR;
  else if (yearMode && years.length) {
    color = ['match', ['get', 'year']];
    for (const y of years) color.push(y, yearColor(y));
    color.push('#888888');
  }
  map.setPaintProperty('route-line', 'line-color', color);
}

function fitTo(list) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const d of list) {
    w = Math.min(w, d.bbox[0]); s = Math.min(s, d.bbox[1]);
    e = Math.max(e, d.bbox[2]); n = Math.max(n, d.bbox[3]);
  }
  if (w > e) return;
  const wide = window.innerWidth >= 720;
  map.fitBounds([[w, s], [e, n]], {
    padding: { top: 60, left: wide ? 490 : 30, right: 60, bottom: (wide ? 0 : $('sheet').offsetHeight) + 30 },
    maxZoom: 16, duration: 600,
  });
}

// ---------- 一覧 ----------

const fmtBytes = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
const fmtNum = n => n.toLocaleString('ja-JP');

// 検索：日付の形（2025 / 2025-08 / 2025-08-11）なら、その期間にかかるルートを出す。ほかは名前などの一部で探す
function matches(r, q) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(q);
  if (m && r.data.date) {
    const from = `${m[1]}-${m[2] || '01'}-${m[3] || '01'}`, to = `${m[1]}-${m[2] || '12'}-${m[3] || '31'}`;
    return r.data.date <= to && (r.data.dateEnd || r.data.date) >= from;
  }
  return [r.data.name, fmtDate(r.data), r.src?.name, r.data.memo, tagOf(r)?.name].some(s => s && s.toLowerCase().includes(q));
}

// 一覧に出す短い数字（距離・獲得標高）
function statLine(r) {
  const s = r.data.stats || {};
  return [fmtKm(routeDist(r)), Number.isFinite(s.gain) && `↑${fmtNum(s.gain)} m`, Number.isFinite(s.move ?? s.time) && fmtDur(s.move ?? s.time)]
    .filter(Boolean).join('・');
}
function sumText(list) {
  const d = list.reduce((a, r) => a + routeDist(r), 0);
  const g = list.reduce((a, r) => a + (r.data.stats?.gain || 0), 0);
  return fmtKm(d) + (g ? `・↑${fmtNum(g)} m` : '');
}

function shownRoutes() {
  const q = filterText.trim().toLowerCase();
  return routes
    .filter(r => !q || matches(r, q))
    .sort((a, b) => (b.data.date || '').localeCompare(a.data.date || '') || b.created - a.created);
}

function renderList() {
  const ul = $('list');
  ul.textContent = '';
  $('count').textContent = routes.length ? `（${fmtNum(routes.length)}）` : '';
  $('empty').hidden = routes.length > 0 || !$('conv').hidden;
  const shown = shownRoutes();
  $('totals').textContent = shown.length ? `${filterText.trim() ? '見つかった' : '全部の'}${fmtNum(shown.length)}件：${sumText(shown)}` : '';

  const groups = new Map();
  for (const r of shown) {
    const y = yearOf(r.data);
    if (!groups.has(y)) groups.set(y, []);
    groups.get(y).push(r);
  }
  if (!openYearsInit && groups.size) { openYears.add(groups.keys().next().value); openYearsInit = true; }
  const searching = filterText.trim() !== '';
  for (const [y, list] of groups) {
    const open = searching || openYears.has(y);
    ul.append(yearRow(y, list, open));
    if (open) for (const r of list) ul.append(routeRow(r));
  }
  if (searching && !groups.size) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '見つかりません';
    ul.append(li);
  }
}

function yearRow(y, list, open) {
  const li = document.createElement('li');
  li.className = 'year' + (open ? '' : ' closed');
  li.innerHTML = '<input type="checkbox"><span class="swatch"></span><button><span></span> <small></small><span class="caret">▾</span></button>';
  const label = `${y ? y + '年' : '日付なし'}（${fmtNum(list.length)}）`;
  const cb = li.querySelector('input');
  const nVis = list.filter(r => r.visible).length;
  cb.checked = nVis === list.length;
  cb.indeterminate = nVis > 0 && nVis < list.length;
  cb.setAttribute('aria-label', label + 'を地図に表示');
  cb.onchange = () => setVisible(list, cb.checked);
  const sw = li.querySelector('.swatch');
  if (yearMode && y) sw.style.background = yearColor(y);
  else sw.hidden = true;
  li.querySelector('button span').textContent = label;
  li.querySelector('button small').textContent = sumText(list);
  li.querySelector('button').onclick = () => {
    if (openYears.has(y)) openYears.delete(y); else openYears.add(y);
    renderList();
  };
  return li;
}

function routeRow(r) {
  const li = document.createElement('li');
  li.innerHTML = `
    <div class="item">
      <input type="checkbox" aria-label="地図に表示">
      <span class="swatch"></span>
      <button class="info"><b></b><small></small><span class="memo" hidden></span></button>
    </div>
    <div class="actions">
      <p class="detail"></p>
      <button data-a="fit">地図で見る</button>
      <button data-a="prof">標高グラフ</button>
      <button data-a="style">タグ・太さ</button>
      <button data-a="memo">メモ・写真</button>
      <button data-a="date">日付を変える</button>
      <button data-a="rename">名前を変える</button>
      <button data-a="kml">KMLで書き出す</button>
      <button data-a="light">軽量ファイルで書き出す</button>
      <button data-a="del" class="danger">削除</button>
      <div class="date-edit" hidden>
        <label>開始 <input type="date" class="d1"></label>
        <label>終了 <input type="date" class="d2"></label>
        <p class="hint">1日だけなら終了は空のまま。開始も空にすると「日付なし」になります。</p>
        <div class="row">
          <button data-a="date-cancel">やめる</button>
          <button data-a="date-save" class="primary">保存</button>
        </div>
      </div>
      <div class="style-edit" hidden>
        <p class="lbl">タグ（線の色）</p>
        <div class="tags"></div>
        <div class="new-tag" hidden>
          <input type="text" class="tname" maxlength="30" placeholder="タグの名前（例：通学）">
          <input type="color" class="tcolor" aria-label="タグの色">
          <button data-a="tag-add" class="primary">追加</button>
        </div>
        <p class="lbl">線の太さ</p>
        <div class="widths"></div>
        <p class="hint yr" hidden>「年で色分け」か「重ね描き」をオンにしている間は、タグの色ではなくそちらの色で表示されます。</p>
        <div class="row"><button data-a="style-close">閉じる</button></div>
      </div>
      <div class="memo-edit" hidden>
        <textarea class="memo-text" rows="3" maxlength="5000" placeholder="メモ（一覧の検索でも探せます）"></textarea>
        <div class="photos"></div>
        <div class="row">
          <label class="btn">写真を足す<input type="file" accept="image/*" multiple class="vh pfile"></label>
          <button data-a="memo-close">閉じる</button>
          <button data-a="memo-save" class="primary">メモを保存</button>
        </div>
      </div>
    </div>`;
  const wd = li.querySelector('.widths');
  for (const [w, label] of WIDTHS) {
    const b = document.createElement('button');
    b.dataset.a = 'width';
    b.dataset.w = w;
    b.textContent = label;
    b.setAttribute('aria-pressed', (r.width || 0) === w);
    wd.append(b);
  }
  li.querySelector('.pfile').onchange = e => {
    const files = [...e.target.files];
    e.target.value = '';
    addPhotos(r, files, li);
  };
  const cb = li.querySelector('input');
  cb.checked = r.visible;
  cb.onchange = () => setVisible([r], cb.checked);
  fillRow(r, li);
  li.querySelector('.info').onclick = () => {
    li.classList.toggle('open');
    if (!r.visible) setVisible([r], true);
    fitTo([r.data]);
  };
  li.querySelector('.actions').onclick = e => {
    const t = e.target.closest('[data-a]');
    if (t) onAction(t.dataset.a, r, li, t);
  };
  return li;
}

// 行の中の、あとから変わる部分（色・名前・数字・メモ）を書く
function fillRow(r, li) {
  const y = yearOf(r.data);
  li.querySelector('.swatch').style.background = heatMode ? HEAT_COLOR : yearMode && y ? yearColor(y) : routeColor(r);
  li.querySelector('b').textContent = r.data.name;
  const tag = tagOf(r), np = photoCount.get(r.id);
  li.querySelector('small').textContent = [fmtDate(r.data) || '日付なし', statLine(r), tag?.name, np && `写真${np}`].filter(Boolean).join('・');
  const memo = li.querySelector('.memo');
  memo.hidden = !r.data.memo;
  memo.textContent = r.data.memo || '';
  const s = r.data.stats || {};
  li.querySelector('.detail').textContent = [
    `線 ${r.data.lines.length}本・${fmtBytes(r.bytes)}`,
    Number.isFinite(s.zmax) && `最高 ${fmtNum(s.zmax)} m・最低 ${fmtNum(s.zmin)} m${s.dem ? '（地理院の標高）' : ''}`,
    Number.isFinite(s.move) && `動いていた時間 ${fmtDur(s.move)}`,
    Number.isFinite(s.time) && `全体 ${fmtDur(s.time)}`,
  ].filter(Boolean).join('　');
}

// タグを選ぶボタン（「元の色」・タグ・＋）
function renderTagChips(r, li) {
  const box = li.querySelector('.tags');
  box.textContent = '';
  const chip = (id, name, color) => {
    const b = document.createElement('button');
    b.className = 'tag';
    b.dataset.a = 'tag-set';
    b.dataset.t = id;
    b.setAttribute('aria-pressed', (r.tag || '') === id);
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = color;
    b.append(dot, name);
    box.append(b);
  };
  chip('', '元の色', r.data.lines[0]?.color || '#888');
  for (const t of tags) chip(t.id, t.name, t.color);
  const plus = document.createElement('button');
  plus.className = 'tag plus';
  plus.dataset.a = 'tag-new';
  plus.textContent = '＋';
  plus.setAttribute('aria-label', 'タグを足す');
  box.append(plus);
}
const nextTagColor = () => TAG_COLORS.find(c => !tags.some(t => t.color === c)) || '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
const saveTags = () => setMeta('tags', tags);

async function setVisible(list, v) {
  for (const r of list) r.visible = v;
  renderList();
  redraw();
  await putRoutes(list);
}

// ルートの見た目（タグ・太さ）を変えたら保存して描き直す
async function saveLook(r, li) {
  featureCache.delete(r.id);
  await putRoute(r);
  fillRow(r, li);
  redraw();
  renderTagAdmin();
}

async function onAction(a, r, li, btn) {
  const base = r.data.name.replace(/[\\/:*?"<>|]/g, '_') || 'route';
  const ed = li.querySelector('.date-edit');
  const se = li.querySelector('.style-edit');
  const me = li.querySelector('.memo-edit');
  if (a === 'fit') fitTo([r.data]);
  else if (a === 'prof') openProfile(r);
  else if (a === 'style') {
    renderTagChips(r, li);
    se.querySelector('.yr').hidden = !yearMode && !heatMode;
    se.hidden = false;
  } else if (a === 'style-close') {
    se.hidden = true;
    se.querySelector('.new-tag').hidden = true;
  } else if (a === 'tag-set') {
    r.tag = btn.dataset.t || undefined;
    if (!r.tag) delete r.tag;
    renderTagChips(r, li);
    await saveLook(r, li);
  } else if (a === 'tag-new') {
    const nt = se.querySelector('.new-tag');
    nt.hidden = false;
    nt.querySelector('.tcolor').value = nextTagColor();
    nt.querySelector('.tname').focus();
  } else if (a === 'tag-add') {
    const nt = se.querySelector('.new-tag');
    const name = nt.querySelector('.tname').value.trim();
    if (!name) { toast('タグの名前を入れてください'); return; }
    const t = { id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name, color: nt.querySelector('.tcolor').value.toLowerCase() };
    tags.push(t);
    await saveTags();
    renderTagAdmin();
    nt.hidden = true;
    nt.querySelector('.tname').value = '';
    r.tag = t.id;
    renderTagChips(r, li);
    await saveLook(r, li);
  } else if (a === 'width') {
    const w = +btn.dataset.w;
    if (w) r.width = w; else delete r.width;
    li.querySelectorAll('.widths button').forEach(b => b.setAttribute('aria-pressed', b === btn));
    await saveLook(r, li);
  } else if (a === 'memo') {
    me.querySelector('.memo-text').value = r.data.memo || '';
    me.hidden = false;
    renderPhotos(r, li);
  } else if (a === 'memo-close') me.hidden = true;
  else if (a === 'memo-save') {
    const t = me.querySelector('.memo-text').value.trim();
    if (t) r.data.memo = t; else delete r.data.memo;
    await putRoute(r);
    fillRow(r, li);
    toast('メモを保存しました');
  } else if (a === 'photo') openViewer(r, btn.dataset.id, li);
  else if (a === 'date') {
    ed.querySelector('.d1').value = r.data.date || '';
    ed.querySelector('.d2').value = r.data.dateEnd || '';
    ed.hidden = false;
  } else if (a === 'date-cancel') {
    ed.hidden = true;
  } else if (a === 'date-save') {
    let s = ed.querySelector('.d1').value, e = ed.querySelector('.d2').value;
    if (!s) [s, e] = [e, ''];
    if (e && e < s) [s, e] = [e, s];
    if (e === s) e = '';
    r.data.date = s;
    if (e) r.data.dateEnd = e; else delete r.data.dateEnd;
    featureCache.delete(r.id);
    await putRoute(r);
    openYears.add(yearOf(r.data));
    renderList();
    redraw();
    toast(`「${r.data.name}」の日付を ${fmtDate(r.data) || '日付なし'} にしました`);
  }
  else if (a === 'kml') {
    await saveFile(new Blob([toKml(r.data, { color: tagOf(r)?.color, width: r.width })], { type: 'application/vnd.google-earth.kml+xml' }), base + '.kml');
  } else if (a === 'light') {
    // タグの色と太さを線に入れて書き出す（ほかの端末にタグはないため）
    const data = { ...r.data, lines: r.data.lines.map(l => ({ ...l, color: lineColor(r, l), ...(r.width ? { width: r.width } : {}) })) };
    await saveFile(new Blob([JSON.stringify(data)], { type: 'application/json' }), base + '.line.json');
  } else if (a === 'rename') {
    const name = prompt('新しい名前', r.data.name);
    if (!name) return;
    r.data.name = name.trim();
    featureCache.delete(r.id);
    await putRoute(r);
    renderList();
    redraw();
  } else if (a === 'del') {
    if (!confirm(`「${r.data.name}」を削除しますか？`)) return;
    await deleteRoute(r.id);
    routes = routes.filter(x => x !== r);
    featureCache.delete(r.id);
    photoCount.delete(r.id);
    if (profRoute === r) closeProfile();
    renderList();
    redraw();
  }
}

// スマホでは共有シート、PCや共有できない形式ではダウンロード
const saveFile = (blob, filename) => saveFiles([{ blob, name: filename }]);
async function saveFiles(list) {
  const files = list.map(f => new File([f.blob], f.name, { type: f.blob.type }));
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    if (files.length > 1) await new Promise(res => setTimeout(res, 400));
  }
}
const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

// ---------- 写真 ----------

// 長い辺 1600px の JPEG に縮めて保存する
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error()), 'image/jpeg', 0.82));
}

async function addPhotos(r, files, li) {
  const add = [];
  for (const f of files) {
    try {
      add.push({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), route: r.id, blob: await shrink(f), created: Date.now() });
    } catch {
      toast(`${f.name} を読めませんでした`);
    }
  }
  if (!add.length) return;
  await putPhotos(add);
  photoCount.set(r.id, (photoCount.get(r.id) || 0) + add.length);
  fillRow(r, li);
  renderPhotos(r, li);
}

const photoUrls = new Map();  // 行ごとに作った blob: の URL（描き直すときに捨てる）
async function renderPhotos(r, li) {
  const box = li.querySelector('.photos');
  for (const u of photoUrls.get(li) || []) URL.revokeObjectURL(u);
  const urls = [];
  box.textContent = '';
  for (const p of (await listPhotos(r.id)).sort((a, b) => a.created - b.created)) {
    const b = document.createElement('button');
    b.className = 'thumb';
    b.dataset.a = 'photo';
    b.dataset.id = p.id;
    b.setAttribute('aria-label', '写真を大きく見る');
    const img = document.createElement('img');
    img.src = URL.createObjectURL(p.blob);
    img.alt = '';
    urls.push(img.src);
    b.append(img);
    box.append(b);
  }
  photoUrls.set(li, urls);
}

let viewing = null;
async function openViewer(r, id, li) {
  const p = (await listPhotos(r.id)).find(x => x.id === id);
  if (!p) return;
  viewing = { r, id, li };
  const img = $('viewerImg');
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(p.blob);
  $('viewer').hidden = false;
}
$('viewerClose').onclick = () => { $('viewer').hidden = true; viewing = null; };
$('viewerDel').onclick = async () => {
  if (!viewing || !confirm('この写真を消しますか？')) return;
  const { r, id, li } = viewing;
  await deletePhoto(id);
  photoCount.set(r.id, Math.max(0, (photoCount.get(r.id) || 1) - 1));
  $('viewer').hidden = true;
  viewing = null;
  fillRow(r, li);
  renderPhotos(r, li);
};

// ---------- 標高グラフ ----------

let profRoute = null, profMarker = null;
function closeProfile() {
  $('prof').hidden = true;
  profRoute = null;
  profMarker?.remove();
}
$('profClose').onclick = closeProfile;

function openProfile(r) {
  profRoute = r;
  $('prof').hidden = false;
  $('profName').textContent = r.data.name;
  $('profInfo').textContent = statLine(r);
  const body = $('profBody');
  body.textContent = '';
  if (r.data.prof) { drawProfile(r); return; }
  const p = document.createElement('p');
  p.className = 'hint';
  p.textContent = 'この記録には標高が入っていません。国土地理院の標高データから求められます（日本国内だけ。地図タイルと同じところから読みます）。';
  const b = document.createElement('button');
  b.className = 'primary';
  b.textContent = '地理院の標高から求める';
  b.onclick = async () => {
    b.disabled = true;
    try {
      const { stats, prof } = await demProfile(r.data.lines.map(l => decode(l.p)), ratio => { b.textContent = `読み込み中… ${Math.round(ratio * 100)}%`; });
      r.data.stats = { ...stats, ...pick(r.data.stats, ['dist', 'time', 'move']) };
      r.data.prof = prof;
      await putRoute(r);
      renderList();
      if (profRoute === r) openProfile(r);
    } catch (err) {
      b.disabled = false;
      b.textContent = '地理院の標高から求める';
      toast(err.message || '標高を取れませんでした');
    }
  };
  body.append(p, b);
}
const pick = (o, keys) => Object.fromEntries(keys.filter(k => Number.isFinite(o?.[k])).map(k => [k, o[k]]));

function drawProfile(r) {
  const v = decodeInts(r.data.prof);
  const D = [], Z = [];
  for (let i = 0; i + 1 < v.length; i += 2) { D.push(v[i]); Z.push(v[i + 1] / 10); }
  if (D.length < 2) return;
  const body = $('profBody');
  const W = Math.max(200, body.clientWidth), H = 110, padL = 34, padB = 16;
  let zmin = Math.min(...Z), zmax = Math.max(...Z);
  if (zmax - zmin < 20) { const m = (zmax + zmin) / 2; zmin = m - 10; zmax = m + 10; }
  const total = D[D.length - 1] || 1;
  const X = d => padL + (W - padL - 4) * d / total, Y = z => 4 + (H - padB - 8) * (1 - (z - zmin) / (zmax - zmin));
  const NS = 'http://www.w3.org/2000/svg';
  const el = (n, attrs) => { const e = document.createElementNS(NS, n); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'prof-svg' });
  let d = `M${X(0)},${H - padB}`;
  for (let i = 0; i < D.length; i++) d += `L${X(D[i]).toFixed(1)},${Y(Z[i]).toFixed(1)}`;
  d += `L${X(total)},${H - padB}Z`;
  svg.append(el('path', { d, fill: '#1f7a5a33', stroke: '#1f7a5a', 'stroke-width': 1.5 }));
  const text = (x, y, s, anchor = 'start') => { const t = el('text', { x, y, 'font-size': 10, fill: '#6a737d', 'text-anchor': anchor }); t.textContent = s; svg.append(t); };
  text(padL - 3, Y(zmax) + 8, Math.round(zmax) + 'm', 'end');
  text(padL - 3, Y(zmin), Math.round(zmin) + 'm', 'end');
  text(padL, H - 3, '0');
  text(W - 4, H - 3, fmtKm(total), 'end');
  const cursor = el('line', { y1: 4, y2: H - padB, stroke: '#1b1f23', 'stroke-width': 1, visibility: 'hidden' });
  const label = el('text', { y: 12, 'font-size': 11, fill: '#1b1f23', visibility: 'hidden' });
  svg.append(cursor, label);
  body.append(svg);

  // グラフをなぞると、地図のその場所に印を出す
  const coords = r.data.lines.flatMap(l => decode(l.p));
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + dist(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
  const k = cum[cum.length - 1] / total;
  if (!profMarker) {
    const dot = document.createElement('div');
    dot.className = 'prof-dot';
    profMarker = new maplibregl.Marker({ element: dot });
  }
  const move = e => {
    const rect = svg.getBoundingClientRect();
    const dd = Math.min(Math.max((e.clientX - rect.left - padL) / (W - padL - 4), 0), 1) * total;
    let i = 0;
    while (i < D.length - 1 && D[i + 1] < dd) i++;
    const z = Z[i];
    const x = X(dd);
    cursor.setAttribute('x1', x); cursor.setAttribute('x2', x);
    label.textContent = `${fmtKm(dd)}・${Math.round(z)} m`;
    label.setAttribute('x', x + (x > W / 2 ? -4 : 4));
    label.setAttribute('text-anchor', x > W / 2 ? 'end' : 'start');
    cursor.setAttribute('visibility', 'visible');
    label.setAttribute('visibility', 'visible');
    const want = dd * k;
    let j = 1;
    while (j < cum.length - 1 && cum[j] < want) j++;
    const a = coords[j - 1], b = coords[j], seg = cum[j] - cum[j - 1] || 1, t = Math.min(Math.max((want - cum[j - 1]) / seg, 0), 1);
    profMarker.setLngLat([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]).addTo(map);
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
}

$('sheetToggle').onclick = () => $('sheet').classList.toggle('collapsed');
$('toolsBtn').onclick = () => {
  const show = $('tools').hidden;
  $('tools').hidden = !show;
  $('toolsBtn').setAttribute('aria-expanded', show);
  $('sheet').classList.remove('collapsed');
};
$('search').oninput = e => { filterText = e.target.value; renderList(); };
$('showAll').onclick = () => setVisible(shownRoutes(), true);
$('hideAll').onclick = () => setVisible(shownRoutes(), false);
$('yearMode').onclick = () => {
  yearMode = !yearMode;
  $('yearMode').setAttribute('aria-pressed', yearMode);
  renderList();
  redraw();
};
$('heatMode').onclick = () => {
  heatMode = !heatMode;
  $('heatMode').setAttribute('aria-pressed', heatMode);
  renderList();
  redraw();
};
$('backupBtn').onclick = exportBackup;
$('pngBtn').onclick = exportPng;
$('gmapBtn').onclick = exportMyMaps;

// ---------- タグの管理（その他の中） ----------

let editingTag = null;
function renderTagAdmin() {
  const box = $('tagList');
  box.textContent = '';
  $('tagAdmin').hidden = !tags.length;
  for (const t of tags) {
    const b = document.createElement('button');
    b.className = 'tag';
    b.setAttribute('aria-pressed', editingTag === t);
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = t.color;
    const n = routes.filter(r => r.tag === t.id).length;
    b.append(dot, `${t.name}（${fmtNum(n)}）`);
    b.onclick = () => {
      editingTag = editingTag === t ? null : t;
      $('tagEdit').hidden = !editingTag;
      if (editingTag) { $('tagName').value = t.name; $('tagColor').value = t.color; }
      renderTagAdmin();
    };
    box.append(b);
  }
}
$('tagSave').onclick = async () => {
  const t = editingTag;
  if (!t) return;
  const name = $('tagName').value.trim();
  if (!name) { toast('タグの名前を入れてください'); return; }
  t.name = name;
  t.color = $('tagColor').value.toLowerCase();
  await saveTags();
  editingTag = null;
  $('tagEdit').hidden = true;
  featureCache.clear();
  renderTagAdmin();
  renderList();
  redraw();
};
$('tagDel').onclick = async () => {
  const t = editingTag;
  if (!t || !confirm(`タグ「${t.name}」を消しますか？（ルートは消えず、元の色に戻ります）`)) return;
  tags = tags.filter(x => x !== t);
  const changed = routes.filter(r => r.tag === t.id);
  for (const r of changed) delete r.tag;
  await putRoutes(changed);
  await saveTags();
  editingTag = null;
  $('tagEdit').hidden = true;
  featureCache.clear();
  renderTagAdmin();
  renderList();
  redraw();
};

// ---------- 画像で保存 ----------

async function exportPng() {
  await mapReady;
  toast('画像を作っています…');
  if (!map.areTilesLoaded()) await new Promise(res => map.once('idle', res));
  // 描いた直後（同じフレームの中）なら、地図の絵を読み出せる
  const out = await new Promise(res => {
    map.once('render', () => {
      const c = map.getCanvas();
      const o = document.createElement('canvas');
      o.width = c.width;
      o.height = c.height;
      const ctx = o.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, o.width, o.height);
      ctx.drawImage(c, 0, 0);
      res(o);
    });
    map.triggerRepaint();
  });
  // 地図の出典を右下に書く（地理院・OSM の決まり）
  const ctx = out.getContext('2d'), k = window.devicePixelRatio || 1;
  const attr = [(BASES[baseIdx].attr || '').replace(/<[^>]+>/g, ''), '線つなぎist'].filter(Boolean).join(' ｜ ');
  ctx.font = `${12 * k}px system-ui, sans-serif`;
  const w = ctx.measureText(attr).width + 12 * k, h = 20 * k;
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  ctx.fillRect(out.width - w, out.height - h, w, h);
  ctx.fillStyle = '#333';
  ctx.textBaseline = 'middle';
  ctx.fillText(attr, out.width - w + 6 * k, out.height - h / 2);
  const blob = await new Promise(res => out.toBlob(res, 'image/png'));
  if (!blob) { toast('画像を作れませんでした'); return; }
  await saveFile(blob, `sen-tsunagist-${stamp()}.png`);
}

// ---------- Google マイマップ用 ----------

// 地図に出ているルートを KMZ にする。マイマップは 1ファイル 5MB・1レイヤー 2,000本までなので、超えるときは分ける
async function exportMyMaps() {
  const list = routes.filter(r => r.visible).sort((a, b) => (a.data.date || '').localeCompare(b.data.date || ''));
  if (!list.length) { toast('地図に出ているルートがありません'); return; }
  toast('ファイルを作っています…');
  const items = list.map(r => ({
    data: r.data,
    color: routeColor(r),
    width: r.width || Math.min(Math.max(r.data.lines[0]?.width || 4, 3), 8),
    desc: [fmtDate(r.data), statLine(r), tagOf(r)?.name, r.data.memo].filter(Boolean).join('\n'),
  }));
  const chunks = [];
  let cur = [], n = 0;
  for (const it of items) {
    if (n + it.data.lines.length > 2000 && cur.length) { chunks.push(cur); cur = []; n = 0; }
    cur.push(it);
    n += it.data.lines.length;
  }
  if (cur.length) chunks.push(cur);
  const out = [];
  const make = async part => {
    const kml = new TextEncoder().encode(toKmlMany('線つなぎist', part));
    const kmz = await zipFiles([{ name: 'doc.kml', data: kml }]);
    if (kmz.size > 5e6 && part.length > 1) {
      const h = Math.ceil(part.length / 2);
      await make(part.slice(0, h));
      await make(part.slice(h));
    } else out.push(kmz);
  };
  for (const c of chunks) await make(c);
  const files = out.map((b, i) => ({
    blob: new Blob([b], { type: 'application/vnd.google-earth.kmz' }),
    name: `sen-tsunagist-mymaps-${stamp()}${out.length > 1 ? '-' + (i + 1) : ''}.kmz`,
  }));
  toast(`${fmtNum(list.length)}件を${files.length > 1 ? files.length + 'つのファイルに分けて' : ''}書き出します`);
  await saveFiles(files);
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

// ---------- バックアップ ----------

async function exportBackup() {
  if (!routes.length) { toast('まだルートがありません'); return; }
  const photos = [];
  for (const p of await listPhotos()) photos.push({ id: p.id, route: p.route, created: p.created, type: p.blob.type, b64: await toB64(p.blob) });
  const body = JSON.stringify({
    type: BACKUP, v: 1, exported: new Date().toISOString(), tags,
    routes: routes.map(({ id, created, visible, bytes, src, tag, width, data }) => ({ id, created, visible, bytes, src, tag, width, data })),
    photos,
  });
  const gz = await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
  toast(`${fmtNum(routes.length)}件を書き出します（${fmtBytes(gz.size)}）`);
  await saveFile(new Blob([gz], { type: 'application/gzip' }), `kml-light-backup-${stamp()}.json.gz`);
}

async function toB64(blob) {
  const u8 = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64, type) {
  const s = atob(b64), u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return new Blob([u8], { type });
}
const isColor = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

// 軽量ファイル（.line.json）かバックアップ（.json / .json.gz）を読み込む
async function importJson(f, gz) {
  try {
    const text = gz ? await new Response(f.stream().pipeThrough(new DecompressionStream('gzip'))).text() : await f.text();
    const obj = JSON.parse(text);
    if (obj?.type === BACKUP && Array.isArray(obj.routes)) {
      // タグ：まだないものだけ足す
      const newTags = (Array.isArray(obj.tags) ? obj.tags : [])
        .filter(t => t && typeof t.id === 'string' && typeof t.name === 'string' && isColor(t.color) && !tags.some(x => x.id === t.id))
        .map(t => ({ id: t.id, name: t.name.slice(0, 30), color: t.color.toLowerCase() }));
      if (newTags.length) { tags.push(...newTags); await saveTags(); }
      const have = new Set(routes.map(r => r.id));
      const add = obj.routes
        .filter(r => r && typeof r.id === 'string' && isLight(r.data) && !have.has(r.id))
        .map(r => {
          const rec = {
            id: r.id, created: +r.created || Date.now(), visible: r.visible !== false, bytes: +r.bytes || 0,
            src: r.src && typeof r.src.name === 'string' ? { name: r.src.name, bytes: +r.src.bytes || 0 } : null,
            data: r.data,
          };
          if (typeof r.tag === 'string' && tags.some(t => t.id === r.tag)) rec.tag = r.tag;
          if (Number.isFinite(r.width) && r.width >= 1 && r.width <= 12) rec.width = r.width;
          return rec;
        });
      await putRoutes(add);
      routes.push(...add);
      // 写真：戻したルートのものだけ。画像の形のものだけ受け取る
      const ids = new Set(add.map(r => r.id));
      const ph = (Array.isArray(obj.photos) ? obj.photos : [])
        .filter(p => p && typeof p.id === 'string' && ids.has(p.route) && typeof p.b64 === 'string' && /^image\/(jpeg|png|webp)$/.test(p.type))
        .map(p => { try { return { id: p.id, route: p.route, created: +p.created || Date.now(), blob: fromB64(p.b64, p.type) }; } catch { return null; } })
        .filter(Boolean);
      if (ph.length) {
        await putPhotos(ph);
        for (const p of ph) photoCount.set(p.route, (photoCount.get(p.route) || 0) + 1);
      }
      renderTagAdmin();
      renderList();
      redraw();
      const same = obj.routes.length - add.length;
      toast(`バックアップから${fmtNum(add.length)}件を戻しました` + (same ? `（${fmtNum(same)}件は既にあるか読めないので飛ばしました）` : ''));
    } else if (isLight(obj)) {
      await addRoute(obj, f.size, null);
      toast(`「${obj.name}」を読み込みました`);
    } else {
      throw new Error();
    }
  } catch {
    toast(`${f.name} を読めませんでした`);
  }
}

// ---------- 変換 ----------

let worker = null, gen = 0;
const getWorker = () => worker ??= new Worker(new URL('./convert-worker.js', import.meta.url), { type: 'module' });
function stopWorker() {
  worker?.terminate();
  worker = null;
  gen++;
}
// Worker に1つ頼んで結果を待つ。stopWorker() したあとの返事は捨てる
function ask(msg, onProgress) {
  const w = getWorker(), g = gen;
  return new Promise((res, rej) => {
    w.onmessage = e => {
      if (g !== gen) return;
      const m = e.data;
      if (m.type === 'progress') onProgress?.(m.ratio);
      else if (m.type === 'error') rej(new Error(m.message));
      else res(m);
    };
    w.onerror = e => { if (g === gen) rej(new Error(e.message || 'Worker のエラー')); };
    w.postMessage(msg);
  });
}

$('openBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) openFiles(files);
};

async function sniff(f) {
  if (/\.json$/i.test(f.name)) return 'json';
  const h = new Uint8Array(await f.slice(0, 2).arrayBuffer());
  if (/\.fit(\.gz)?$/i.test(f.name)) return 'fit';
  if (h[0] === 0x1f && h[1] === 0x8b) return /\.(kml|kmz|gpx)\.gz$/i.test(f.name) ? 'track' : 'gz';
  if (h[0] === 0x50 && h[1] === 0x4b) return /\.kmz$/i.test(f.name) ? 'track' : 'zip';
  if (/\.(kml|gpx)$/i.test(f.name) || /<(kml|gpx)[\s>]/.test(await f.slice(0, 2000).text())) return 'track';
  return '';
}

async function openFiles(files) {
  const jobs = [], bad = [];
  let fit = 0;
  for (const f of files) {
    const kind = await sniff(f);
    if (kind === 'json' || kind === 'gz') await importJson(f, kind === 'gz');
    else if (kind === 'track') jobs.push({ file: f, label: f.name, size: f.size });
    else if (kind === 'fit') fit++;
    else if (kind === 'zip') {
      try {
        const m = await ask({ op: 'list', file: f });
        fit += m.fit;
        if (!m.entries.length && !m.fit) bad.push(f.name);
        for (const z of m.entries) jobs.push({ file: f, entry: z.name, label: z.name.split('/').pop(), size: z.size });
      } catch {
        bad.push(f.name);
      }
    } else bad.push(f.name);
  }
  const notes = [];
  if (fit) notes.push(`FIT形式の${fmtNum(fit)}件は読めないので飛ばします（GPXで書き出してください）`);
  if (bad.length) notes.push(`読めないファイルがありました：${bad.slice(0, 3).join('、')}${bad.length > 3 ? ' ほか' : ''}`);
  if (notes.length) toast(notes.join('。'));
  if (jobs.length === 1 && !jobs[0].entry) startSingle(jobs[0].file);
  else if (jobs.length) startBatch(jobs);
}

let mode = null, convFile = null, previewSrc = null, lastStats = null, batchJobs = [];

function showConv(title, size) {
  $('convName').textContent = title;
  $('convSize').textContent = fmtBytes(size);
  $('conv').hidden = false;
  $('sheet').classList.remove('collapsed');
  $('convCancel').textContent = 'やめる';
  document.querySelectorAll('input[name=tol]').forEach(r => { r.disabled = false; });
  renderList();
}

const tolerance = () => +document.querySelector('input[name=tol]:checked').value;
document.querySelectorAll('input[name=tol]').forEach(r => { r.onchange = () => { if (mode === 'single') convertSingle(); }; });

// 1つだけのとき：変換して地図で見比べてから保存する
function startSingle(file) {
  mode = 'single';
  convFile = file;
  showConv(file.name, file.size);
  $('convSave').hidden = false;
  $('convStart').hidden = true;
  convertSingle();
}

async function convertSingle() {
  stopWorker();
  preview = null;
  featureCache.delete('preview');
  redraw();
  $('convSave').disabled = true;
  $('convProg').hidden = false;
  $('convProg').value = 0;
  $('convStat').textContent = '読み込み中…';
  try {
    const m = await ask({ op: 'convert', file: convFile, tolerance: tolerance() }, ratio => {
      $('convProg').value = ratio;
      $('convStat').textContent = `読み込み中… ${Math.round(ratio * 100)}%`;
    });
    preview = m.data;
    previewSrc = m.src;
    lastStats = m.stats;
    const s = m.stats;
    $('convStat').innerHTML =
      `${fmtBytes(s.inBytes)} → <b>${fmtBytes(s.outBytes)}</b>（線 ${s.lines}本、点 ${fmtNum(s.ptsIn)} → ${fmtNum(s.ptsOut)}）` +
      `<br>${statLine({ id: 'preview', data: preview })}${preview.prof ? '' : '（標高なし）'}`;

    $('convSave').disabled = false;
    redraw();
    fitTo([preview]);
  } catch (err) {
    $('convStat').textContent = '変換できませんでした：' + err.message;
  } finally {
    $('convProg').hidden = true;
  }
}

// 2つ以上・zip のとき：強さを選んで、まとめて変換して保存する
function startBatch(jobs) {
  mode = 'batch';
  batchJobs = jobs;
  showConv(`${fmtNum(jobs.length)}件のログ`, jobs.reduce((a, j) => a + j.size, 0));
  $('convSave').hidden = true;
  $('convStart').hidden = false;
  $('convStart').disabled = false;
  $('convProg').hidden = true;
  $('convStat').textContent = '間引きの強さを選んで「取り込む」を押してください。';
}

$('convStart').onclick = async () => {
  const jobs = batchJobs;
  const keys = new Set(routes.filter(r => r.src).map(r => r.src.name + '|' + r.src.bytes));
  const tol = tolerance();
  const g = gen;
  $('convStart').disabled = true;
  document.querySelectorAll('input[name=tol]').forEach(r => { r.disabled = true; });
  $('convProg').hidden = false;
  const added = [], failed = [];
  let skipped = 0;
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    $('convProg').value = i / jobs.length;
    $('convStat').textContent = `${fmtNum(i + 1)} / ${fmtNum(jobs.length)}：${j.label}`;
    if (keys.has(j.label + '|' + j.size)) { skipped++; continue; }
    try {
      const m = await ask({ op: 'convert', file: j.file, entry: j.entry, tolerance: tol });
      const r = newRecord(m.data, m.stats.outBytes, m.src);
      await putRoute(r);
      routes.push(r);
      added.push(r);
      keys.add(m.src.name + '|' + m.src.bytes);
      if (added.length % 25 === 0) { renderList(); redraw(); }
    } catch (err) {
      if (g !== gen) return;
      failed.push(`${j.label}（${err.message}）`);
    }
  }
  if (g !== gen) return;
  $('convProg').value = 1;
  let msg = `${fmtNum(added.length)}件を取り込みました。`;
  if (skipped) msg += `取り込み済みの${fmtNum(skipped)}件は飛ばしました。`;
  if (failed.length) msg += `読めなかった${failed.length}件：${failed.slice(0, 3).join('、')}${failed.length > 3 ? ' ほか' : ''}`;
  $('convStat').textContent = msg;
  $('convStart').hidden = true;
  $('convCancel').textContent = '閉じる';
  for (const r of added) openYears.add(yearOf(r.data));
  renderList();
  redraw();
  if (added.length) fitTo(added.map(r => r.data));
};

function closeConv() {
  stopWorker();
  mode = null;
  convFile = null;
  preview = null;
  batchJobs = [];
  featureCache.delete('preview');
  $('conv').hidden = true;
  renderList();
  redraw();
}

$('convCancel').onclick = closeConv;
$('convSave').onclick = async () => {
  const data = preview, src = previewSrc;
  closeConv();
  await addRoute(data, lastStats.outBytes, src);
  toast(`「${data.name}」を保存しました`);
};

function newRecord(data, bytes, src) {
  return {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    created: Date.now(), visible: true, bytes, src, data,
  };
}

async function addRoute(data, bytes, src) {
  const r = newRecord(data, bytes, src);
  await putRoute(r);
  routes.push(r);
  openYears.add(yearOf(data));
  renderList();
  await mapReady;
  redraw();
  fitTo([data]);
}

// ---------- 起動 ----------

(async () => {
  routes = await listRoutes();
  tags = (await getMeta('tags')) || [];
  photoCount = await countPhotos();
  renderTagAdmin();
  renderList();

  await mapReady;
  redraw();
  navigator.storage?.persist?.();

  // Android の共有メニューから送られたファイル（sw.js が一時保存している）
  if (new URLSearchParams(location.search).has('shared') && 'caches' in window) {
    history.replaceState(null, '', location.pathname);
    const cache = await caches.open('share');
    const files = [];
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      await cache.delete(req);
      const name = decodeURIComponent(res.headers.get('X-Filename') || 'shared.kml');
      files.push(new File([await res.blob()], name));
    }
    if (files.length) openFiles(files);
  }
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
