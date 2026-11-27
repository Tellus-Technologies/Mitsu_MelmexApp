// src/offline/bitacora.js
// "Caja negra" de la app: registro de cada acción crítica y de cada paso de su envío a SAP.
//
// - Vive en la base SQLite de la app (expo-sqlite), NO en AsyncStorage: si AsyncStorage
//   se llena, la bitácora sigue escribiendo.
// - Se escribe ANTES de mandar y DESPUÉS de cada respuesta. Si la app se traba a medio
//   envío, queda el último paso registrado ("ENVIANDO" sin respuesta) y se sabe qué revisar.
// - Nunca guarda PDFs, fotos ni Base64: solo la ruta del archivo y mensajes cortos.
// - Nunca lanza error: si no puede escribir, la app sigue normal.
// - Se conservan 90 días.
import { getDb } from "./db";

const DIAS_CONSERVAR = 90;
const MAX_TEXTO = 500;

// Pasos estándar (para filtros y conteos)
export const PASO = {
  GUARDADO: "GUARDADO", // capturado en el teléfono
  ENCOLADO: "ENCOLADO", // en cola, esperando red
  ENVIANDO: "ENVIANDO", // request salió hacia SAP
  SAP_OK: "SAP_OK", // SAP respondió bien
  SAP_ERROR: "SAP_ERROR", // SAP o la red respondió con error
  VERIFICANDO: "VERIFICANDO", // sin respuesta clara: se está preguntando a SAP (no se reenvía)
  VERIFICADO: "VERIFICADO", // confirmado leyendo SAP
  BLOQUEADO: "BLOQUEADO", // la cola lo dejó de reintentar (requiere acción)
  DESCARTADO: "DESCARTADO", // el usuario lo eliminó
  INFO: "INFO",
};

let usuarioActual = "";
let tablaLista = null;

export function setUsuarioBitacora(correo) {
  usuarioActual = String(correo || "").trim().toLowerCase();
}

const corta = (v) => {
  if (v == null) return null;
  const t = typeof v === "string" ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
  return t.length > MAX_TEXTO ? `${t.slice(0, MAX_TEXTO)}…` : t;
};
const sinCeros = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

async function asegurarTabla() {
  if (!tablaLista) {
    tablaLista = (async () => {
      const db = getDb();
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS bitacora (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          usuario TEXT,
          accion TEXT NOT NULL,
          paso TEXT NOT NULL,
          orden TEXT,
          ref TEXT,
          mensaje TEXT,
          archivo TEXT,
          extra TEXT,
          subido INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_bitacora_ts ON bitacora(ts);
        CREATE INDEX IF NOT EXISTS idx_bitacora_orden ON bitacora(orden);
        CREATE INDEX IF NOT EXISTS idx_bitacora_subido ON bitacora(subido);
      `);
      return true;
    })().catch((e) => {
      tablaLista = null;
      throw e;
    });
  }
  return tablaLista;
}

/**
 * Registra un evento. No se espera con await en la UI (fire-and-forget).
 * @param {object} e { accion, paso, orden?, ref?, mensaje?, archivo?, extra? }
 */
export function registrar(e = {}) {
  const fila = {
    ts: Date.now(),
    usuario: usuarioActual || null,
    accion: String(e.accion || "GENERAL").toUpperCase(),
    paso: String(e.paso || PASO.INFO).toUpperCase(),
    orden: e.orden ? sinCeros(e.orden) : null,
    ref: corta(e.ref),
    mensaje: corta(e.mensaje),
    archivo: corta(e.archivo),
    extra: corta(e.extra),
  };
  return (async () => {
    try {
      await asegurarTabla();
      await getDb().runAsync(
        `INSERT INTO bitacora (ts, usuario, accion, paso, orden, ref, mensaje, archivo, extra)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [fila.ts, fila.usuario, fila.accion, fila.paso, fila.orden, fila.ref, fila.mensaje, fila.archivo, fila.extra],
      );
    } catch (err) {
      console.log("[BITACORA] no se pudo registrar:", err?.message || err);
    }
  })();
}

/** Consulta eventos (más recientes primero) */
export async function consultarBitacora({ orden, accion, desde, limite = 300 } = {}) {
  try {
    await asegurarTabla();
    const cond = [];
    const params = [];
    if (orden) { cond.push("orden = ?"); params.push(sinCeros(orden)); }
    if (accion) { cond.push("accion = ?"); params.push(String(accion).toUpperCase()); }
    if (desde) { cond.push("ts >= ?"); params.push(Number(desde)); }
    const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
    return await getDb().getAllAsync(
      `SELECT * FROM bitacora ${where} ORDER BY ts DESC, id DESC LIMIT ?;`,
      [...params, limite],
    );
  } catch {
    return [];
  }
}

/**
 * Resumen para diagnóstico:
 * - conteo por paso (últimos N días)
 * - "colgados": su último paso fue ENVIANDO/ENCOLADO hace más de 30 min (nunca llegó respuesta)
 * - errores y bloqueados recientes
 */
export async function resumenBitacora({ dias = 7 } = {}) {
  const desde = Date.now() - dias * 24 * 3600 * 1000;
  const res = { dias, total: 0, porPaso: {}, colgados: [], errores: [] };
  try {
    await asegurarTabla();
    const db = getDb();
    const pasos = await db.getAllAsync(
      "SELECT paso, COUNT(*) AS n FROM bitacora WHERE ts >= ? GROUP BY paso;",
      [desde],
    );
    pasos.forEach((p) => {
      res.porPaso[p.paso] = p.n;
      res.total += p.n;
    });
    // Último evento por (accion, ref)
    const ultimos = await db.getAllAsync(
      `SELECT b.* FROM bitacora b
       JOIN (SELECT accion, ref, MAX(id) AS mid FROM bitacora WHERE ts >= ? AND ref IS NOT NULL GROUP BY accion, ref) u
       ON b.id = u.mid ORDER BY b.ts DESC;`,
      [desde],
    );
    const hace30 = Date.now() - 30 * 60 * 1000;
    res.colgados = ultimos.filter(
      (e) => [PASO.ENVIANDO, PASO.ENCOLADO, PASO.GUARDADO, PASO.VERIFICANDO].includes(e.paso) && e.ts < hace30,
    );
    res.errores = ultimos.filter((e) => [PASO.SAP_ERROR, PASO.BLOQUEADO].includes(e.paso));
  } catch {}
  return res;
}

/** Borra lo más viejo que DIAS_CONSERVAR (se llama desde la limpieza diaria) */
export async function purgarBitacora(dias = DIAS_CONSERVAR) {
  try {
    await asegurarTabla();
    const r = await getDb().runAsync("DELETE FROM bitacora WHERE ts < ?;", [
      Date.now() - dias * 24 * 3600 * 1000,
    ]);
    return r?.changes ?? 0;
  } catch {
    return 0;
  }
}

/** Para la capa 2 (subida al servidor): pendientes de subir y marcarlos */
export async function pendientesDeSubir(limite = 200) {
  try {
    await asegurarTabla();
    return await getDb().getAllAsync(
      "SELECT * FROM bitacora WHERE subido = 0 ORDER BY id ASC LIMIT ?;",
      [limite],
    );
  } catch {
    return [];
  }
}
export async function marcarSubidos(ids = []) {
  if (!ids.length) return;
  try {
    await getDb().runAsync(
      `UPDATE bitacora SET subido = 1 WHERE id IN (${ids.map(() => "?").join(",")});`,
      ids,
    );
  } catch {}
}

const fmt = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** Una línea legible por evento (para el reporte de diagnóstico) */
export function lineaBitacora(e) {
  return [
    fmt(e.ts),
    e.accion,
    e.paso,
    e.orden ? `orden ${e.orden}` : "",
    e.ref ? `ref ${e.ref}` : "",
    e.mensaje || "",
    e.archivo ? `archivo ${String(e.archivo).split("/").pop()}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
}
