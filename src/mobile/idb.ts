/** 灵框 · 手机的本地持久层（IndexedDB，第三百二十九轮）
 *
 *  为什么不用 localStorage：整份世界是 JSON（这份库 ~500KB），localStorage 上限 ~5MB、
 *  而且每次写要 `JSON.stringify` 一遍整份数据 —— 库一大就卡。
 *  IndexedDB 直接存结构化对象（不用 stringify），配额是几百 MB 起。
 *
 *  ⚠️ 读取是异步的，但上层很多地方（对账、设置页开合）是同步调用，
 *  所以这里只提供"启动时灌进内存、之后读内存、写走队列"的用法：
 *  `hydrate()` 在 boot 时 await 一次，之后 `get()` 直接读缓存。
 */

const DB_NAME = 'lk-mobile';
const DB_VER = 1;
const STORE = 'kv';

let dbp: Promise<IDBDatabase | null> | null = null;
const cache = new Map<string, unknown>();
let ready = false;
let writeChain: Promise<void> = Promise.resolve();

function openDb(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
  return dbp;
}

function tx(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(STORE, mode).objectStore(STORE);
}

/** 启动时调一次：把 IndexedDB 里的东西读进内存；顺便从 localStorage 迁移旧数据 */
export async function hydrate(keys: string[]): Promise<void> {
  if (ready) return;
  const db = await openDb();
  if (db) {
    for (const k of keys) {
      const v = await new Promise<unknown>((resolve) => {
        try {
          const r = tx(db, 'readonly').get(k);
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => resolve(undefined);
        } catch (e) { resolve(undefined); }
      });
      if (v !== undefined) cache.set(k, v);
    }
    /* 从旧版本（localStorage）搬一次：搬完就删，免得两份数据打架 */
    for (const k of keys) {
      if (cache.has(k)) continue;
      try {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        const v = JSON.parse(raw);
        cache.set(k, v);
        await put(k, v);
        localStorage.removeItem(k);
      } catch (e) { /* 坏掉的旧数据：留着不搬 */ }
    }
  } else {
    /* 没有 IndexedDB（无痕/老浏览器）⇒ 退回 localStorage */
    for (const k of keys) {
      try {
        const raw = localStorage.getItem(k);
        if (raw) cache.set(k, JSON.parse(raw));
      } catch (e) { /* 算了 */ }
    }
  }
  ready = true;
}

/** 读（同步：hydrate 之后就是内存）；没 hydrate 过会返回 undefined */
export function get<T>(key: string): T | undefined {
  return cache.get(key) as T | undefined;
}

export function has(key: string): boolean {
  return cache.has(key);
}

/** 写：先更新内存，再串行落库（避免并发写乱序） */
export function put(key: string, value: unknown): Promise<void> {
  cache.set(key, value);
  writeChain = writeChain.then(async () => {
    const db = await openDb();
    if (!db) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 满了就算了 */ }
      return;
    }
    await new Promise<void>((resolve) => {
      try {
        const req = tx(db, 'readwrite').put(value, key);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      } catch (e) { resolve(); }
    });
  });
  return writeChain;
}

export function del(key: string): Promise<void> {
  cache.delete(key);
  writeChain = writeChain.then(async () => {
    const db = await openDb();
    if (!db) {
      try { localStorage.removeItem(key); } catch (e) { /* 算了 */ }
      return;
    }
    await new Promise<void>((resolve) => {
      try {
        const req = tx(db, 'readwrite').delete(key);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      } catch (e) { resolve(); }
    });
  });
  return writeChain;
}
