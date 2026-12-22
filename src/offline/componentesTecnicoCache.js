// src/offline/componentesTecnicoCache.js
// Materiales (componentes) por operación de las órdenes del técnico.
// - Misma llave que ya usaba el detalle de la orden: orderComponents:<orden>:<operación>
//   (se guarda el arreglo tal cual, compatible con lo existente).
// - Se precargan en segundo plano para las órdenes que el técnico aún va a trabajar
//   (sin iniciar, 0100 check-in o 0200 en proceso), así abren sin internet.
// - Una sola llamada por ORDEN (/ordenes/:id/componentes) y se reparte por operación.
//   Si la API todavía no tiene esa ruta, se usa la de una llamada por operación.
// - Vigencia 12 h: los materiales planeados casi no cambian. Si SAP avisa (delta)
//   que la orden cambió, se marcan vencidos y se vuelven a pedir.
// - Primero las órdenes con fecha más cercana a hoy.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ajustesDispositivo } from "./perfilDispositivo";
import api from "../services/api";
import { isOnline } from "./net";
import {
  getOrdenesTecnicoDetailCacheUsage,
  loadOrdenTecnicoDetail,
  ORDENES_CACHE_TTL_MS,
  isStorageFullError,
} from "./ordenesTecnicoCache";

export const COMPONENTS_KEY = (orderId, activity) =>
  `orderComponents:${String(orderId).trim()}:${String(activity).trim()}`;
const META_KEY = "orderComponents:meta"; // { llave: ts }
export const COMPONENTES_TTL_MS = 12 * 60 * 60 * 1000;
const pad4 = (a) => String(a ?? "").trim().padStart(4, "0");

// Se precargan las órdenes que aún se van a trabajar: sin estatus todavía (no iniciadas),
// 0100 (check-in) y 0200 (en proceso). Se omiten finalizadas, pendientes de firma y carta.
const ESTATUS_NO_PRECARGAR = ["0300", "0400", "0500", "0600"];
// Límites según el teléfono (ver perfilDispositivo.js)
const maxOrdenes = () => ajustesDispositivo().maxOrdenesComponentes;
const concurrencia = () => ajustesDispositivo().concurrencia;

let metaMem = null;
async function leerMeta() {
  if (metaMem) return metaMem;
  try {
    metaMem = JSON.parse((await AsyncStorage.getItem(META_KEY)) || "{}") || {};
  } catch {
    metaMem = {};
  }
  return metaMem;
}
async function guardarMeta() {
  try {
    await AsyncStorage.setItem(META_KEY, JSON.stringify(metaMem || {}));
  } catch {}
}

export async function componentesFrescos(orderId, activity, ttlMs = COMPONENTES_TTL_MS) {
  const meta = await leerMeta();
  const ts = Number(meta[COMPONENTS_KEY(orderId, activity)] || 0);
  return ts > 0 && Date.now() - ts < ttlMs;
}

export async function guardarComponentes(orderId, activity, data) {
  const k = COMPONENTS_KEY(orderId, activity);
  await AsyncStorage.setItem(k, JSON.stringify(Array.isArray(data) ? data : []));
  const meta = await leerMeta();
  meta[k] = Date.now();
  await guardarMeta();
}

export async function cargarComponentes(orderId, activity) {
  try {
    const raw = await AsyncStorage.getItem(COMPONENTS_KEY(orderId, activity));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

// null = no se sabe todavía; false = la API no tiene la ruta por orden (versión vieja)
let rutaPorOrden = null;

/** Una llamada por operación (respaldo si la API no tiene la ruta por orden) */
async function fetchComponentesOperacion(orderId, activity) {
  const res = await api.get(
    `/api/operaciones/ordenes/${orderId}/operaciones/${activity}/componentes`,
  );
  const data = Array.isArray(res?.data) ? res.data : [];
  await guardarComponentes(orderId, activity, data);
  return data;
}

/**
 * Materiales de TODA la orden en una llamada; se guardan por operación.
 * actividades: operaciones de la orden (las que no traen materiales se guardan
 * vacías para no volver a pedirlas). Regresa { "0010": [...], ... } o null si
 * la API no tiene la ruta por orden.
 */
export async function fetchComponentesOrden(orderId, actividades = []) {
  if (rutaPorOrden === false) return null;
  let res;
  try {
    res = await api.get(`/api/operaciones/ordenes/${orderId}/componentes`);
    rutaPorOrden = true;
  } catch (e) {
    if (e?.response?.status === 404) {
      rutaPorOrden = false;
      return null;
    }
    throw e;
  }
  const todos = Array.isArray(res?.data) ? res.data : [];
  const porOp = {};
  for (const c of todos) {
    const k = pad4(c?.Activity);
    (porOp[k] = porOp[k] || []).push(c);
  }
  const guardar = new Map(); // pad4 -> actividad tal como la usa la app
  for (const a of actividades) if (String(a || "").trim()) guardar.set(pad4(a), String(a).trim());
  for (const k of Object.keys(porOp)) if (!guardar.has(k)) guardar.set(k, k);
  for (const [k, act] of guardar) {
    await guardarComponentes(orderId, act, porOp[k] || []);
  }
  return porOp;
}

/** Materiales de una operación (al abrirla). Si se puede, trae los de toda la orden. */
export async function fetchComponentes(orderId, activity, actividades = []) {
  const porOp = await fetchComponentesOrden(orderId, [activity, ...actividades]);
  if (porOp) return porOp[pad4(activity)] || [];
  return fetchComponentesOperacion(orderId, activity);
}

/** SAP avisó (delta) que estas órdenes cambiaron: sus materiales se vuelven a pedir */
export async function marcarComponentesVencidos(orderIds = []) {
  const ids = new Set((orderIds || []).map((x) => String(x).trim()).filter(Boolean));
  if (!ids.size) return;
  const meta = await leerMeta();
  let cambio = false;
  for (const k of Object.keys(meta)) {
    if (ids.has(k.split(":")[1])) {
      delete meta[k];
      cambio = true;
    }
  }
  if (cambio) await guardarMeta();
}

/** Quita componentes de órdenes cuyo detalle ya no está en el teléfono */
export async function limpiarComponentesHuerfanos() {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const conDetalle = new Set(
      keys
        .filter((k) => k.startsWith("ordenesTecnico:detail:"))
        .map((k) => k.slice("ordenesTecnico:detail:".length)),
    );
    const borrar = keys.filter((k) => {
      if (!k.startsWith("orderComponents:") || k === META_KEY) return false;
      const orden = k.split(":")[1];
      return !conDetalle.has(orden);
    });
    if (borrar.length) {
      await AsyncStorage.multiRemove(borrar);
      const meta = await leerMeta();
      borrar.forEach((k) => delete meta[k]);
      await guardarMeta();
    }
    return borrar.length;
  } catch {
    return 0;
  }
}

// "/Date(1797897600000)/", ISO o "AAAA-MM-DD" -> ms
function parseFechaSap(v) {
  if (!v) return 0;
  const m = String(v).match(/\/Date\((-?\d+)/);
  if (m) return Number(m[1]);
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
}

let enCurso = null;
export const precargaComponentesActiva = () => !!enCurso;

/** Precarga los componentes de las órdenes por trabajar (lo fresco no se vuelve a pedir) */
export function precargarComponentesTecnico({ force = false } = {}) {
  if (enCurso) return enCurso;
  enCurso = (async () => {
    const t0 = Date.now();
    let pedidos = 0;
    try {
      if (!(await isOnline())) return { omitida: "offline" };
      await limpiarComponentesHuerfanos();

      const uso = await getOrdenesTecnicoDetailCacheUsage();
      const ids = Array.isArray(uso?.orderIds) ? uso.orderIds : [];

      // Órdenes que todavía se van a trabajar y tienen operaciones sin materiales vigentes
      const hoy = new Date();
      hoy.setHours(0, 0, 0, 0);
      const candidatas = [];
      for (const id of ids) {
        const det = (await loadOrdenTecnicoDetail(id))?.data;
        const raw = String(det?.estatus_code ?? det?.userstatus ?? "").trim();
        const est = /^\d+$/.test(raw) ? raw.padStart(4, "0") : raw;
        if (!det || det.isFinal === true || ESTATUS_NO_PRECARGAR.includes(est)) continue;
        const ops = Array.isArray(det.operaciones) ? det.operaciones : [];
        const acts = ops.map((op) => String(op?.activity || op?.Activity || "").trim()).filter(Boolean);
        if (!acts.length) continue;
        const pendientes = [];
        for (const act of acts) {
          if (force || !(await componentesFrescos(id, act))) pendientes.push(act);
        }
        if (!pendientes.length) continue;
        const f = new Date(parseFechaSap(det?.start_date ?? det?.startdate) || 0);
        const distancia = Number.isNaN(f.getTime()) || f.getTime() === 0
          ? Number.MAX_SAFE_INTEGER
          : Math.abs(f.getTime() - hoy.getTime());
        candidatas.push({ orden: id, acts, pendientes, distancia });
      }
      // Primero las de hoy / más cercanas; tope según el teléfono
      candidatas.sort((a, b) => a.distancia - b.distancia);
      const elegidas = candidatas.slice(0, maxOrdenes());

      let i = 0;
      let lleno = false;
      const worker = async () => {
        while (i < elegidas.length && !lleno) {
          const { orden, acts, pendientes } = elegidas[i++];
          try {
            pedidos += 1;
            const porOp = await fetchComponentesOrden(orden, acts);
            if (!porOp) {
              // API vieja: una llamada por operación
              for (const act of pendientes) {
                if (lleno) break;
                try {
                  await fetchComponentesOperacion(orden, act);
                } catch (e) {
                  if (isStorageFullError?.(e)) lleno = true;
                }
              }
            }
          } catch (e) {
            if (isStorageFullError?.(e)) lleno = true;
          }
        }
      };
      await Promise.all(Array.from({ length: concurrencia() }, worker));
      console.log(
        `[COMPONENTES] precargadas ${pedidos} órdenes en ${Date.now() - t0} ms${rutaPorOrden === false ? " (API vieja: por operación)" : ""}${lleno ? " (almacenamiento lleno)" : ""}`,
      );
      return { pedidos };
    } catch (e) {
      console.log("[COMPONENTES] error precarga:", e?.message || e);
      return { error: true };
    } finally {
      enCurso = null;
    }
  })();
  return enCurso;
}
