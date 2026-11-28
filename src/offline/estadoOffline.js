// src/offline/estadoOffline.js
// ¿Qué órdenes ya se pueden abrir SIN internet? Revisa el detalle guardado de cada orden
// (encabezado + operaciones) y si tiene materiales por operación guardados.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isPrefetchActive } from "./prefetchOrdenesTecnico";
import { precargaComponentesActiva } from "./componentesTecnicoCache";

const DETAIL_PREFIX = "ordenesTecnico:detail:";
const sinCeros = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

export const ESTADO_OFFLINE = { COMPLETO: "completo", PARCIAL: "parcial", SIN: "sin" };

export function precargaEnCurso() {
  return isPrefetchActive() || precargaComponentesActiva();
}

/**
 * @param {string[]} orderIds órdenes que se están mostrando
 * @returns {{porOrden: Object, completas:number, parciales:number, faltan:number, total:number, conMateriales:number}}
 */
export async function estadoOrdenesOffline(orderIds = []) {
  const ids = [...new Set(orderIds.map(sinCeros).filter(Boolean))];
  const res = { porOrden: {}, completas: 0, parciales: 0, faltan: 0, total: ids.length, conMateriales: 0 };
  if (!ids.length) return res;
  try {
    const keys = await AsyncStorage.getAllKeys();
    const detallePorId = new Map();
    keys.filter((k) => k.startsWith(DETAIL_PREFIX)).forEach((k) => detallePorId.set(sinCeros(k.slice(DETAIL_PREFIX.length)), k));
    const conMat = new Set(
      keys.filter((k) => k.startsWith("orderComponents:") && k !== "orderComponents:meta").map((k) => sinCeros(k.split(":")[1])),
    );

    const pedir = ids.filter((id) => detallePorId.has(id));
    const pares = pedir.length ? await AsyncStorage.multiGet(pedir.map((id) => detallePorId.get(id))) : [];
    const datos = new Map(pares.map(([k, v]) => [sinCeros(k.slice(DETAIL_PREFIX.length)), v]));

    for (const id of ids) {
      let estado = ESTADO_OFFLINE.SIN;
      const raw = datos.get(id);
      if (raw) {
        try {
          const d = JSON.parse(raw)?.data || {};
          const ops = Array.isArray(d.operaciones) ? d.operaciones.length : 0;
          estado = d._prefetch_complete === true && ops > 0 ? ESTADO_OFFLINE.COMPLETO : ESTADO_OFFLINE.PARCIAL;
        } catch {
          estado = ESTADO_OFFLINE.PARCIAL;
        }
      }
      res.porOrden[id] = estado;
      if (estado === ESTADO_OFFLINE.COMPLETO) res.completas += 1;
      else if (estado === ESTADO_OFFLINE.PARCIAL) res.parciales += 1;
      else res.faltan += 1;
      if (conMat.has(id)) res.conMateriales += 1;
    }
  } catch {}
  return res;
}

export const estadoDeOrden = (estado, orderId) => estado?.porOrden?.[sinCeros(orderId)] || null;
