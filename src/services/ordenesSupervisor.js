// src/services/ordenesSupervisor.js
import api from "./api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { cacheGet, cacheSet } from "../offline/db";
import { cacheKeys } from "../offline/keys";
import { isOnline } from "../offline/net";
import { esReciente, TTL } from "../offline/frescura";

/* ======================
   Helpers: SAP /Date(…)/ -> ms
   ====================== */
function sapDateToMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;

  const s = String(value);
  const m = s.match(/\/Date\((\-?\d+)(?:[+-]\d{4})?\)\//);
  if (!m) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }

  // Los milisegundos OData ya representan el instante; el offset es metadata.
  return Number(m[1]);
}

/* ======================
   Normaliza OData/Array a Array
   ====================== */
function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  const odata = payload?.d?.results;
  if (Array.isArray(odata)) return odata;
  const results = payload?.results;
  if (Array.isArray(results)) return results;
  return [];
}

/* ======================
   Lee userKey estable desde AsyncStorage("user")
   ====================== */
async function getUserKeyFromStorage() {
  try {
    // Tú guardas esto en AuthContext
    const userStr = await AsyncStorage.getItem("user");
    const u = userStr ? JSON.parse(userStr) : null;

    // Usa el campo más estable que tengas.
    // Si tu user trae email/correo -> perfecto.
    return (
      u?.correo ||
      u?.email ||
      u?.upn ||
      u?.username ||
      u?.userPrincipalName ||
      u?.oid ||
      "unknown"
    );
  } catch {
    return "unknown";
  }
}

/* ======================
   Mapea objeto SAP -> UI
   - si ya viene normalizado, también lo respeta
   ====================== */
function mapOrdenToUi(o) {
  // Caso A: ya viene normalizado (backend)
  if (o && (o.orderid || o.Orderid)) {
    const orderid = o.orderid ?? o.Orderid ?? "";
    const equipment = o.equipment ?? o.Equipment ?? "";
    const nombre_orden = o.nombre_orden ?? o.ShortText ?? o.shortText ?? "";

    const startMs =
      typeof o.startdate === "number"
        ? o.startdate
        : sapDateToMs(o.startdate ?? o.StartDate);

    const finishMs =
      typeof o.finishdate === "number"
        ? o.finishdate
        : sapDateToMs(o.finishdate ?? o.FinishDate);

    const userstatus = o.userstatus ?? o.Userstatus ?? "";
    //se declaran los campos que se agregaron al json
    const id_mecanico = o.id_mecanico ?? o.IdMecanico ?? "";
    const nombre_mecanico = o.nombre_mecanico ?? o.NombreMec ?? "";
    const nombre_cliente = o.nombre_cliente ?? o.NombreCliente ?? "";

    return {
      ...o,
      orderid: String(orderid),
      equipment: String(equipment),
      nombre_orden: String(nombre_orden || ""),
      startdate: startMs,
      finishdate: finishMs,
      userstatus: String(userstatus || ""),

      // Se agregaron estos campos al json
      id_mecanico: String(id_mecanico || ""),
      nombre_mecanico: String(nombre_mecanico || ""),
      nombre_cliente: String(nombre_cliente || ""),
    };
  }

  // Caso B: SAP crudo (OData)
  return {
    orderid: String(o?.Orderid ?? ""),
    equipment: String(o?.Equipment ?? ""),
    nombre_orden: String(o?.ShortText ?? ""),
    order_type: String(o?.OrderType ?? o?.Ordertype ?? o?.Auart ?? ""),
    startdate: sapDateToMs(o?.StartDate),
    finishdate: sapDateToMs(o?.FinishDate),
    userstatus: String(o?.Userstatus ?? ""),
    // Se agregaron estos campos al json
    id_mecanico: String(o?.IdMecanico ?? ""),
    nombre_mecanico: String(o?.NombreMec ?? ""),
    nombre_cliente: String(o?.NombreCliente ?? ""),
    _raw: o,
  };
}

/* ======================
   Delta por ChangedOn (mismo esquema que el mecánico y los avisos)
   - Una vez al día (y con Recargar) se baja la lista completa del rango.
   - Después sólo se piden las órdenes que cambiaron desde el ancla
     (el ChangedOn más alto que regresó SAP, menos 10 min de margen).
   - Si SAP no regresa ChangedOn, todo sigue como antes (lista completa).
   ====================== */
const DELTA_MARGEN_MIN = 10;
const deltaKeyDe = (key) => `${key}:delta`;

const pad2 = (n) => String(n).padStart(2, "0");
const hoyYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

function restarMinutosSap(ts, minutos) {
  const t = String(ts || "").replace(/\D/g, "").padEnd(14, "0");
  const d = new Date(
    Number(t.slice(0, 4)),
    Number(t.slice(4, 6)) - 1,
    Number(t.slice(6, 8)),
    Number(t.slice(8, 10)),
    Number(t.slice(10, 12)),
    Number(t.slice(12, 14)),
  );
  if (Number.isNaN(d.getTime())) return t;
  d.setMinutes(d.getMinutes() - minutos);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function maxChangedOn(filas = [], actual = "") {
  let max = String(actual || "");
  (Array.isArray(filas) ? filas : []).forEach((f) => {
    const v = String(f?.changed_on || f?.ChangedOn || f?._raw?.ChangedOn || "").replace(/\D/g, "");
    if (v.length >= 14 && v > max) max = v;
  });
  return max || "";
}

const idOrden = (o) => String(o?.orderid || o?.Orderid || "").trim().replace(/^0+(?=\d)/, "");

function mezclarDelta(guardadas = [], cambiadas = []) {
  const porId = new Map();
  (Array.isArray(guardadas) ? guardadas : []).forEach((o) => {
    const k = idOrden(o);
    if (k) porId.set(k, o);
  });
  (Array.isArray(cambiadas) ? cambiadas : []).forEach((o) => {
    const k = idOrden(o);
    if (k) porId.set(k, { ...(porId.get(k) || {}), ...o });
  });
  return Array.from(porId.values());
}

// Fecha SAP (ms a medianoche UTC) -> "YYYY-MM-DD", igual que el filtro del backend
const ymdUtc = (ms) =>
  typeof ms === "number" && !Number.isNaN(ms) ? new Date(ms).toISOString().slice(0, 10) : "";

// Misma regla que la API: StartDate >= inicio y FinishDate <= fin
function dentroDeRango(o, startDate, endDate) {
  const a = ymdUtc(o?.startdate);
  const b = ymdUtc(o?.finishdate);
  if (a && a < startDate) return false;
  if (b && b > endDate) return false;
  return true;
}

// Marca de dónde salió el arreglo (para el aviso de la pantalla)
function etiquetar(arr, origen, updatedAt) {
  const r = (Array.isArray(arr) ? arr : []).slice();
  r.origen = origen; // "cache" | "offline" | "error" | "sap"
  r.updatedAt = Number(updatedAt) || null;
  r.cambiadas = null;
  return r;
}

/** Lo guardado en el teléfono para un periodo (sin ir a SAP), o null. */
export async function leerOrdenesSupervisorCache(startDate, endDate, mode = "range") {
  const userKey = await getUserKeyFromStorage();
  const key = cacheKeys.ordenesSupervisor({ userKey, start: startDate, end: endDate, mode });
  try {
    const cached = await cacheGet(key);
    if (!Array.isArray(cached?.value)) return null;
    return { data: cached.value, updatedAt: Number(cached.updatedAt) || null };
  } catch {
    return null;
  }
}

/* ======================
   Export
   - force: lista completa (botón Recargar)
   - soloCambios: va a SAP aunque la caché esté fresca, pero sólo pide lo que cambió
   El arreglo que regresa trae .cambiadas (ids) cuando se usó delta.
   ====================== */
export async function fetchOrdenesSupervisor(
  startDate,
  endDate,
  mode = "range",
  { force = false, soloCambios = false } = {},
) {
  // ✅ userKey real (no depende de "correo" inexistente)
  const userKey = await getUserKeyFromStorage();

  const key = cacheKeys.ordenesSupervisor({
    userKey,
    start: startDate,
    end: endDate,
    mode,
  });

  // 1) cache primero (rápido / offline)
  const cached = await cacheGet(key);
  const cachedArray = Array.isArray(cached?.value) ? cached.value : null;

  // Datos del delta de este rango
  let meta = null;
  try {
    meta = (await cacheGet(deltaKeyDe(key)))?.value || null;
  } catch {}
  const hoy = hoyYmd();
  const usarDelta =
    !force && !!cachedArray?.length && !!meta?.ancla && meta?.fullDia === hoy;

  // 1.1) si es reciente, no se vuelve a pedir (jalar la lista manda soloCambios)
  if (!force && !soloCambios && cachedArray && esReciente(cached?.updatedAt, TTL.LISTA)) {
    console.log("[ORDENES SUP] caché fresca:", key, "len:", cachedArray.length);
    return etiquetar(cachedArray, "cache", cached?.updatedAt);
  }

  // 2) si no hay red -> cache
  const online = await isOnline();
  if (!online) {
    console.log("[ORDENES SUP OFFLINE] usando cache:", key, "len:", cachedArray?.length || 0);
    return etiquetar(cachedArray, "offline", cached?.updatedAt);
  }

  // 3) hay red: fetch + cache
  try {
    const url = "/api/ordenes/sap/list";

    // ⚠️ tu backend pide "user". Antes tú mandabas "correo".
    // Aquí mandamos userKey (email/correo/oid). Ajusta si tu API exige otra cosa.
    const params = { start: startDate, end: endDate, mode, user: userKey };
    if (usarDelta) params.changedSince = restarMinutosSap(meta.ancla, DELTA_MARGEN_MIN);

    console.log("[ORDENES SUP URL]", `${api.defaults?.baseURL || ""}${url}`, params);

    const res = await api.get(url, { params });

    // soporta array u OData
    const rawArr = extractArray(res?.data);

    // normaliza SIEMPRE
    const mapped = rawArr.map(mapOrdenToUi).filter((x) => x?.orderid);

    // Delta: las cambiadas reemplazan a las guardadas; si una cambió de fecha
    // y ya no cae en el rango, se quita (las reasignadas se limpian con la
    // lista completa del día siguiente o con Recargar)
    let final = mapped;
    let cambiadas = null;
    if (usarDelta) {
      // SAP puede regresar órdenes sin cambio real (cambio sin hora = "todo el día"):
      // sólo cuentan como cambiadas las que llegan distintas a lo guardado.
      const previas = new Map((cachedArray || []).map((o) => [idOrden(o), JSON.stringify(o)]));
      // Número de orden tal cual viene de SAP (con ceros): el detalle lo necesita así
      cambiadas = mapped
        .filter((o) => previas.get(idOrden(o)) !== JSON.stringify(o))
        .map((o) => String(o?.orderid || "").trim())
        .filter(Boolean);
      const setCambiadas = new Set(mapped.map(idOrden).filter(Boolean));
      final = mezclarDelta(cachedArray, mapped).filter(
        (o) => !setCambiadas.has(idOrden(o)) || dentroDeRango(o, startDate, endDate),
      );
    }

    // cachea lo normalizado
    await cacheSet(key, final);

    // Ancla nueva = el ChangedOn más alto (hora del servidor SAP)
    const ancla = maxChangedOn(mapped, usarDelta ? meta.ancla : "");
    if (!usarDelta) {
      await cacheSet(deltaKeyDe(key), { ancla, fullDia: ancla ? hoy : null });
    } else if (ancla && ancla !== meta.ancla) {
      await cacheSet(deltaKeyDe(key), { ancla, fullDia: meta.fullDia });
    }

    if (usarDelta) {
      console.log("[ORDENES SUP][DELTA] SAP regresó:", mapped.length, "con cambio real:", cambiadas, "total:", final.length);
    } else {
      console.log("[ORDENES SUP OK] lista completa len:", final.length, "ej:", final[0]?.orderid || "—");
    }

    const out = etiquetar(final, "sap", Date.now());
    out.cambiadas = cambiadas; // null = lista completa
    return out;
  } catch (e) {
    console.log("[ORDENES SUP ERROR] fallback cache:", e?.message || e);
    return etiquetar(cachedArray, "error", cached?.updatedAt);
  }
}
