// src/offline/componentesTecnicoCache.js
// Materiales (componentes) por operación de las órdenes del técnico.
// - Misma llave que ya usaba el detalle de la orden: orderComponents:<orden>:<operación>
//   (se guarda el arreglo tal cual, compatible con lo existente).
// - Se precargan en segundo plano para las órdenes que el técnico aún va a trabajar
//   (sin iniciar, 0100 check-in o 0200 en proceso), así abren sin internet.
// - Vigencia 1 h (igual que el detalle). La fecha de cada llave va en un índice aparte.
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

export async function componentesFrescos(orderId, activity, ttlMs = ORDENES_CACHE_TTL_MS) {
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

export async function fetchComponentes(orderId, activity) {
  const res = await api.get(
    `/api/operaciones/ordenes/${orderId}/operaciones/${activity}/componentes`,
  );
  const data = Array.isArray(res?.data) ? res.data : [];
  await guardarComponentes(orderId, activity, data);
  return data;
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

      // Pares orden/operación de las órdenes que todavía se van a trabajar
      const pares = [];
      for (const id of ids) {
        if (pares.length && new Set(pares.map((p) => p.orden)).size >= maxOrdenes()) break;
        const det = (await loadOrdenTecnicoDetail(id))?.data;
        const raw = String(det?.estatus_code ?? det?.userstatus ?? "").trim();
        const est = /^\d+$/.test(raw) ? raw.padStart(4, "0") : raw;
        if (!det || det.isFinal === true || ESTATUS_NO_PRECARGAR.includes(est)) continue;
        const ops = Array.isArray(det.operaciones) ? det.operaciones : [];
        for (const op of ops) {
          const act = String(op?.activity || op?.Activity || "").trim();
          if (!act) continue;
          if (!force && (await componentesFrescos(id, act))) continue;
          pares.push({ orden: id, act });
        }
      }

      let i = 0;
      let lleno = false;
      const worker = async () => {
        while (i < pares.length && !lleno) {
          const { orden, act } = pares[i++];
          try {
            pedidos += 1;
            await fetchComponentes(orden, act);
          } catch (e) {
            if (isStorageFullError?.(e)) lleno = true;
          }
        }
      };
      await Promise.all(Array.from({ length: concurrencia() }, worker));
      console.log(
        `[COMPONENTES] precargados ${pedidos} operaciones en ${Date.now() - t0} ms${lleno ? " (almacenamiento lleno)" : ""}`,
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
