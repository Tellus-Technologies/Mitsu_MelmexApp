// src/offline/db.js
import * as SQLite from "expo-sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { despertarLatido } from "./latido";
import { conRescateDeEspacio } from "./rescateEspacio";

const DB_NAME = "mitsuapp_offline.db";
let _db = null;

export function getDb() {
  if (!_db) {
    // ✅ SDK 54+ (nuevo API)
    if (typeof SQLite.openDatabaseSync === "function") {
      _db = SQLite.openDatabaseSync(DB_NAME);
    } else if (typeof SQLite.openDatabase === "function") {
      // fallback si tu expo-sqlite aún trae openDatabase (algunas versiones)
      _db = SQLite.openDatabase(DB_NAME);
    } else {
      throw new Error(
        "expo-sqlite: no existe openDatabaseSync/openDatabase. Revisa instalación de expo-sqlite."
      );
    }
  }
  return _db;
}

/* =========================
   Blindaje de SQLite
   - Handle nativo inválido (pasa en algunos Android al volver de segundo plano o
     tras recargar): se reabre la base y se reintenta una vez.
   - Base ocupada (SQLITE_BUSY / locked): se espera un momento y se reintenta.
   Así un error raro de SQLite no deja la app trabada ni obliga a reinstalar.
   ========================= */
function esHandleInvalido(e) {
  const m = String(e?.message || e || "").toLowerCase();
  return (
    m.includes("nativedatabase") ||
    m.includes("has been rejected") ||
    m.includes("nullpointer") ||
    m.includes("database is closed") ||
    m.includes("not open") ||
    m.includes("access to closed") ||
    m.includes("shared object")
  );
}

function esBaseOcupada(e) {
  const m = String(e?.message || e || "").toLowerCase();
  return m.includes("database is locked") || m.includes("sqlite_busy") || m.includes("busy");
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function conReintento(fn) {
  try {
    return await fn();
  } catch (e) {
    if (esHandleInvalido(e)) {
      console.log("[DB] Handle inválido, se reabre la base:", e?.message || e);
      try {
        _db?.closeSync?.();
      } catch {}
      _db = null;
      return fn();
    }
    if (esBaseOcupada(e)) {
      await esperar(250);
      return fn();
    }
    throw e;
  }
}

async function execAsync(sql) {
  return conReintento(() => execAsyncRaw(sql));
}

async function runAsync(sql, params = []) {
  return conReintento(() => runAsyncRaw(sql, params));
}

async function getFirstAsync(sql, params = []) {
  return conReintento(() => getFirstAsyncRaw(sql, params));
}

async function getAllAsync(sql, params = []) {
  return conReintento(() => getAllAsyncRaw(sql, params));
}

async function execAsyncRaw(sql) {
  const db = getDb();
  if (typeof db.execAsync === "function") {
    return db.execAsync(sql);
  }
  // fallback legacy-style si existiera (raro), pero por si acaso:
  return new Promise((resolve, reject) => {
    db.transaction((tx) => {
      tx.executeSql(
        sql,
        [],
        () => resolve(true),
        (_, err) => {
          reject(err);
          return true;
        }
      );
    });
  });
}

async function runAsyncRaw(sql, params = []) {
  const db = getDb();
  if (typeof db.runAsync === "function") {
    return db.runAsync(sql, params);
  }
  return new Promise((resolve, reject) => {
    db.transaction((tx) => {
      tx.executeSql(
        sql,
        params,
        (_, result) => resolve(result),
        (_, err) => {
          reject(err);
          return true;
        }
      );
    });
  });
}

async function getFirstAsyncRaw(sql, params = []) {
  const db = getDb();
  if (typeof db.getFirstAsync === "function") {
    return db.getFirstAsync(sql, params);
  }
  const res = await getAllAsyncRaw(sql, params);
  return Array.isArray(res) && res.length ? res[0] : null;
}

async function getAllAsyncRaw(sql, params = []) {
  const db = getDb();
  if (typeof db.getAllAsync === "function") {
    return db.getAllAsync(sql, params);
  }
  return new Promise((resolve, reject) => {
    db.transaction((tx) => {
      tx.executeSql(
        sql,
        params,
        (_, result) => {
          const rows = [];
          for (let i = 0; i < result.rows.length; i++) rows.push(result.rows.item(i));
          resolve(rows);
        },
        (_, err) => {
          reject(err);
          return true;
        }
      );
    });
  });
}

/* =========================
   Init DB (tablas)
   ========================= */
export async function initDb() {
  // ✅ Cache KV (JSON)
  await execAsync(`
    CREATE TABLE IF NOT EXISTS kv_cache (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // ✅ Outbox (pendientes)
  await execAsync(`
    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY NOT NULL,
      type TEXT NOT NULL,
      request TEXT NOT NULL,
      dedupe_key TEXT,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      last_error TEXT
    );
  `);

  // ✅ Tokens / auth (KV simple)
  await execAsync(`
    CREATE TABLE IF NOT EXISTS auth_kv (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
  `);
}

/* =========================
   KV Cache helpers
   ========================= */
// La caché se puede volver a bajar de SAP: si SQLite falla, se avisa en consola y la
// pantalla sigue (nunca se queda trabada por un error de caché). Si el teléfono está
// lleno, primero se libera espacio reconstruible y se reintenta.
// EXCEPCIÓN: kv_cache también guarda trabajo del usuario (colas de reprogramación,
// borradores). Para esas llaves el error SÍ se lanza: nunca se debe "perder en
// silencio" ni leer como vacío (se sobrescribiría lo pendiente).
const KV_PROTEGIDAS = ["reprog:outbox:", "reprog:statusMap:", "borrador:"];
const esKvProtegida = (key) => KV_PROTEGIDAS.some((p) => String(key || "").startsWith(p));

export async function cacheSet(key, jsonValue) {
  const value = JSON.stringify(jsonValue ?? null);
  const now = Date.now();

  try {
    await conRescateDeEspacio(
      () =>
        runAsync(
          `INSERT INTO kv_cache (key, value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;`,
          [key, value, now]
        ),
      `kv_cache:${key}`
    );
    return true;
  } catch (e) {
    console.log("[DB][CACHE] No se pudo guardar", key, e?.message || e);
    if (esKvProtegida(key)) throw e;
    return false;
  }
}

export async function cacheGet(key) {
  let row = null;
  try {
    row = await getFirstAsync(
      `SELECT value, updated_at FROM kv_cache WHERE key=?;`,
      [key]
    );
  } catch (e) {
    console.log("[DB][CACHE] No se pudo leer", key, e?.message || e);
    if (esKvProtegida(key)) throw e;
    return null;
  }

  if (!row) return null;

  try {
    return { value: JSON.parse(row.value), updatedAt: row.updated_at };
  } catch {
    return { value: null, updatedAt: row.updated_at };
  }
}

// Llaves de kv_cache que empiezan con alguno de los prefijos y si traen datos
// (sin leer ni convertir el valor completo). Para saber qué ya está guardado.
export async function cacheResumenPorPrefijos(prefijos = []) {
  if (!prefijos.length) return [];
  const where = prefijos.map(() => "key LIKE ?").join(" OR ");
  try {
    return await getAllAsync(
      `SELECT key, CASE WHEN value IN ('null','[]','{}','""','') THEN 0 ELSE 1 END AS lleno
         FROM kv_cache WHERE ${where};`,
      prefijos.map((x) => `${x}%`),
    );
  } catch (e) {
    console.log("[DB][CACHE] No se pudo resumir", e?.message || e);
    return [];
  }
}

export async function cacheDelete(key) {
  await runAsync(`DELETE FROM kv_cache WHERE key=?;`, [key]);
}

/* =========================
   Auth KV helpers
   ========================= */
// La sesión se guarda en SQLite y en un espejo en AsyncStorage. Si SQLite da error
// (base dañada, handle inválido…), el login y la sesión offline siguen con el espejo:
// antes un error de SQLite dejaba al mecánico sin poder entrar.
const AUTH_ESPEJO = (k) => `@mitsu:authkv:${k}`;

export async function authSet(key, value) {
  const v = String(value ?? "");
  let errSql = null;
  try {
    await runAsync(
      `INSERT INTO auth_kv (key, value)
       VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value;`,
      [key, v]
    );
  } catch (e) {
    errSql = e;
    console.log("[DB][AUTH] SQLite no guardó", key, "→ se usa el espejo:", e?.message || e);
  }
  try {
    await AsyncStorage.setItem(AUTH_ESPEJO(key), v);
  } catch (e2) {
    // Sólo falla si NO se pudo guardar en ningún lado
    if (errSql) throw errSql;
  }
}

export async function authGet(key) {
  try {
    const row = await getFirstAsync(`SELECT value FROM auth_kv WHERE key=?;`, [key]);
    if (row) {
      // Sesiones de antes del espejo: se copia una vez
      AsyncStorage.getItem(AUTH_ESPEJO(key))
        .then((m) => (m === null ? AsyncStorage.setItem(AUTH_ESPEJO(key), row.value) : null))
        .catch(() => {});
      return row.value;
    }
  } catch (e) {
    console.log("[DB][AUTH] SQLite no leyó", key, "→ se usa el espejo:", e?.message || e);
  }
  try {
    return await AsyncStorage.getItem(AUTH_ESPEJO(key));
  } catch {
    return null;
  }
}

export async function authDel(keys = []) {
  for (const k of keys) {
    try {
      await runAsync(`DELETE FROM auth_kv WHERE key=?;`, [k]);
    } catch (e) {
      console.log("[DB][AUTH] SQLite no borró", k, e?.message || e);
    }
  }
  try {
    await AsyncStorage.multiRemove(keys.map(AUTH_ESPEJO));
  } catch {}
}

/* =========================
   Outbox helpers
   ========================= */
export async function outboxAdd(job) {
  const now = Date.now();

  // dedupe: si existe dedupe_key pendiente/sending, no insertes otro
  if (job?.dedupeKey) {
    const row = await getFirstAsync(
      `SELECT id FROM outbox WHERE dedupe_key=? AND status IN ('pending','sending') LIMIT 1;`,
      [job.dedupeKey]
    );
    if (row?.id) return null;
  }

  await runAsync(
    `INSERT INTO outbox (id, type, request, dedupe_key, status, attempts, created_at, last_error)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, NULL);`,
    [
      job.id,
      job.type,
      JSON.stringify(job.request),
      job.dedupeKey || null,
      now,
    ]
  );

  despertarLatido("sap");
  return job.id;
}

export async function outboxList(limit = 20) {
  const rows = await getAllAsync(
    `SELECT * FROM outbox
     WHERE status IN ('pending','error')
     ORDER BY created_at ASC
     LIMIT ?;`,
    [limit]
  );

  return (rows || []).map((r) => ({
    ...r,
    request: safeParse(r.request),
  }));
}

export async function outboxMarkSending(id) {
  await runAsync(`UPDATE outbox SET status='sending' WHERE id=?;`, [id]);
}

export async function outboxMarkSent(id) {
  await runAsync(`UPDATE outbox SET status='sent', last_error=NULL WHERE id=?;`, [id]);
}

export async function outboxMarkError(id, errText) {
  await runAsync(
    `UPDATE outbox
     SET status='error',
         attempts = attempts + 1,
         last_error = ?
     WHERE id=?;`,
    [String(errText || "error"), id]
  );
}

export async function outboxDeleteSent(olderThanMs = 7 * 24 * 3600 * 1000) {
  const cutoff = Date.now() - olderThanMs;
  await runAsync(`DELETE FROM outbox WHERE status='sent' AND created_at < ?;`, [cutoff]);
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
// ✅ Parche/migración: corregir URLs guardadas en outbox
export async function outboxReplaceRequestUrl(oldUrl, newUrl) {
  const rows = await getAllAsync(
    `SELECT id, request FROM outbox
     WHERE status IN ('pending','error','sending');`,
    []
  );

  let changed = 0;

  for (const r of rows || []) {
    const req = safeParse(r.request);
    if (!req?.url) continue;

    if (String(req.url).trim() === String(oldUrl).trim()) {
      req.url = newUrl;

      await runAsync(`UPDATE outbox SET request=? WHERE id=?;`, [
        JSON.stringify(req),
        r.id,
      ]);

      changed += 1;
    }
  }

  return { ok: true, changed };
}

/**
 * Limpieza de caché: borra filas de kv_cache que no se han actualizado en `olderThanMs`.
 * Nunca toca las llaves que empiecen con `keepPrefixes` (colas/estatus pendientes).
 * Devuelve cuántas filas borró.
 */
export async function cachePruneOlderThan(olderThanMs, keepPrefixes = []) {
  const cutoff = Date.now() - olderThanMs;
  const notLike = keepPrefixes.map(() => " AND key NOT LIKE ?").join("");
  const params = [cutoff, ...keepPrefixes.map((p) => `${p}%`)];
  const row = await getFirstAsync(
    `SELECT COUNT(*) AS n FROM kv_cache WHERE updated_at < ?${notLike};`,
    params
  );
  const n = Number(row?.n || 0);
  if (n > 0) {
    await runAsync(`DELETE FROM kv_cache WHERE updated_at < ?${notLike};`, params);
  }
  return n;
}

/** Quita de la cola lo pendiente con esa llave (para reemplazarlo por una versión nueva) */
export async function outboxRemovePendingByKey(dedupeKey) {
  if (!dedupeKey) return;
  await runAsync(`DELETE FROM outbox WHERE dedupe_key=? AND status IN ('pending','error');`, [dedupeKey]);
}

/** ¿Hay algo pendiente de enviar con esa llave? */
export async function outboxHasPendingKey(dedupeKey) {
  if (!dedupeKey) return false;
  const row = await getFirstAsync(
    `SELECT id FROM outbox WHERE dedupe_key=? AND status IN ('pending','error','sending') LIMIT 1;`,
    [dedupeKey]
  );
  return !!row?.id;
}

/**
 * Si la app se cerró a media transmisión, el registro se quedó en 'sending' y
 * outboxList ya no lo vuelve a tomar (quedaba en el limbo). Lo regresa a 'pending'.
 */
export async function outboxResetSending() {
  await runAsync(`UPDATE outbox SET status='pending' WHERE status='sending';`, []);
}

/** Resumen de lo que sigue en el outbox (para Diagnóstico) */
export async function outboxResumen() {
  const rows = await getAllAsync(
    `SELECT id, type, dedupe_key, status, attempts, created_at, last_error FROM outbox
     WHERE status IN ('pending','error','sending') ORDER BY created_at ASC;`,
    []
  );
  return rows || [];
}

/** Pone en 0 los intentos para que se reintente todo lo que tuvo error */
export async function outboxReintentarTodo() {
  await runAsync(`UPDATE outbox SET status='pending', attempts=0 WHERE status IN ('error','sending');`, []);
}
