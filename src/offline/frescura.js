// src/offline/frescura.js
// "Si el dato es reciente, no vuelvas a pedirlo".
// Usa la caché SQLite que ya existe (kv_cache guarda updated_at), así sobrevive
// a cambiar de pantalla y a cerrar la app.
//
//  - Dentro del TTL  -> se usa la caché, cero llamadas a SAP.
//  - force: true     -> siempre va a SAP (jalar para refrescar / botón actualizar).
//  - Sin red         -> caché (aunque esté vieja).
//  - Cualquier escritura exitosa (POST/PUT/PATCH/DELETE) invalida todo: la
//    siguiente vista vuelve a pedir una vez y ya queda fresca.
import { cacheGet, cacheSet } from "./db";
import { isOnline } from "./net";

// ====== Tiempos de vida (ajústalos aquí) ======
export const TTL = {
  LISTA: 10 * 60 * 1000, // listas operativas: órdenes, averías, cartas, recepción
  DETALLE: 30 * 60 * 1000, // detalle de orden / aviso / operaciones
  CATALOGO: 24 * 60 * 60 * 1000, // catálogos y equipos a cargo
};

// Momento de la última escritura: lo cacheado antes de eso ya no cuenta como fresco
let invalidadoEn = 0;
export const invalidarTodo = () => {
  invalidadoEn = Date.now();
};

/** ¿Un dato guardado en `ts` sigue fresco? */
export const esReciente = (ts, ttl) => {
  const t = Number(ts) || 0;
  // Los catálogos (mecánicos, BOM, consumibles, categorías) no cambian porque el
  // supervisor cree una orden o un préstamo: no se invalidan con escrituras.
  const vigente = ttl >= TTL.CATALOGO || t > invalidadoEn;
  return t > 0 && vigente && Date.now() - t < ttl;
};

const enCurso = new Map(); // key -> Promise (evita pedir lo mismo dos veces a la vez)

/**
 * Devuelve el valor de `key`. Sólo llama a `fetcher` si no está fresco o si force.
 * fetcher: async () => valor (lo que se guarda en caché)
 */
export async function cacheFresco(key, ttl, fetcher, { force = false } = {}) {
  let cached = null;
  try {
    cached = await cacheGet(key);
  } catch {}

  const hay = cached && cached.value !== null && cached.value !== undefined;
  if (!force && hay && esReciente(cached.updatedAt, ttl)) {
    return cached.value;
  }

  if (!(await isOnline())) {
    if (hay) return cached.value;
  }

  if (enCurso.has(key)) return enCurso.get(key);

  const p = (async () => {
    try {
      const valor = await fetcher();
      try {
        await cacheSet(key, valor);
      } catch {}
      return valor;
    } catch (e) {
      if (hay) return cached.value; // falla la red: lo último que hubo
      throw e;
    } finally {
      enCurso.delete(key);
    }
  })();
  enCurso.set(key, p);
  return p;
}

// Escrituras que SÍ cambian lo que muestra el supervisor (avisos, órdenes, préstamos…).
// Las demás (ubicación cada 30 s, asistencia RH, etc.) NO invalidan la caché.
const ESCRITURAS_QUE_INVALIDAN = [
  "ZCS_CREATE_WORKORDER_SRV",
  "ZCS_CHANGE_WORKORDER_SRV",
  "ZCS_RESCHEDULE_WORKORDER_SRV",
  "ZCS_CREATE_CONFIRMATION_SRV",
  "ZCS_CREATE_NOTIFICATION_SRV",
  "ZCS_CHANGE_AVISO_SRV",
  "ZCS_GET_NOTIFICATION_SRV", // recepción y préstamos
  "/api/aviso-averia",
  "/api/carta-no-mantenimiento",
  "/api/mantenimiento",
];

/** Engancha la invalidación a la instancia axios (se llama una vez en api.js) */
export function instalarInvalidacionPorEscritura(api) {
  api.interceptors.response.use((res) => {
    const m = String(res?.config?.method || "get").toLowerCase();
    if (m !== "get" && m !== "head" && m !== "options") {
      const url = String(res?.config?.url || "");
      if (ESCRITURAS_QUE_INVALIDAN.some((x) => url.includes(x))) invalidarTodo();
    }
    return res;
  });
}
