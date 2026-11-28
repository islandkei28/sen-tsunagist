// 変換したルートを端末の中（IndexedDB）に保存する
//   routes：ルート / meta：タグの一覧など（{ k, v }）/ photos：ルートに付けた写真（{ id, route, blob, created }）
const DB = 'kml-light', STORE = 'routes';

let dbp;
const db = () => dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open(DB, 2);
  r.onupgradeneeded = () => {
    const d = r.result;
    if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id' });
    if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
    if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' }).createIndex('route', 'route');
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});

async function tx(mode, fn, store = STORE) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
  });
}

export const listRoutes = () => tx('readonly', s => s.getAll());
export const putRoute = r => tx('readwrite', s => s.put(r));
export const putRoutes = list => tx('readwrite', s => { for (const r of list) s.put(r); });
export const deleteRoute = async id => {
  await tx('readwrite', s => s.delete(id));
  await tx('readwrite', s => {
    const q = s.index('route').openCursor(IDBKeyRange.only(id));
    q.onsuccess = () => { const c = q.result; if (c) { c.delete(); c.continue(); } };
  }, 'photos');
};

export const getMeta = async k => (await tx('readonly', s => s.get(k), 'meta'))?.v;
export const setMeta = (k, v) => tx('readwrite', s => s.put({ k, v }), 'meta');

export const listPhotos = route => tx('readonly', s => route ? s.index('route').getAll(route) : s.getAll(), 'photos');
export const putPhotos = list => tx('readwrite', s => { for (const p of list) s.put(p); }, 'photos');
export const deletePhoto = id => tx('readwrite', s => s.delete(id), 'photos');
export const countPhotos = () => tx('readonly', s => {
  // ルートごとの枚数（一覧に出す）。写真そのものは読まない
  const out = new Map(), q = s.index('route').openKeyCursor();
  q.onsuccess = () => { const c = q.result; if (c) { out.set(c.key, (out.get(c.key) || 0) + 1); c.continue(); } };
  return { get result() { return out; } };
}, 'photos');
