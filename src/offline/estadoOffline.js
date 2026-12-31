// src/offline/estadoOffline.js
// ¿Qué órdenes ya se pueden abrir SIN internet? Revisa el detalle guardado de cada orden
// (encabezado + operaciones) y si tiene materiales por operación guardados.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isPrefetchActive } from "./prefetchOrdenesTecnico";
import { precargaComponentesActiva } from "./componentesTecnicoCache";
import { cacheResumenPorPrefijos } from "./db";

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
          const st = d._prefetch_status;
          // Se puede abrir sin internet si ya se bajaron sus operaciones, dirección y
          // contactos. El tipo de equipo NO cuenta: si SAP no lo trae, volver a
          // descargar no lo arregla y la orden se quedaba en "Descarga incompleta"
          // para siempre (la precarga ya no la reintentaba).
          const completa = st
            ? st.operaciones === true && Array.isArray(d.operaciones) && st.addresses !== false && st.partners !== false
            : d._prefetch_complete === true && ops > 0;
          estado = completa ? ESTADO_OFFLINE.COMPLETO : ESTADO_OFFLINE.PARCIAL;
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

/* =====================================================================
   SUPERVISOR: misma idea que el mecánico. Una orden se puede abrir sin
   internet si tiene guardados su encabezado (cache:ordenDetalle:) y sus
   operaciones (cache:operaciones:). Lo descarga prefetchDetallesDeOrdenes
   en la lista de órdenes del supervisor.
   ===================================================================== */
const SUP_DET = "cache:ordenDetalle:";
const SUP_OPS = "cache:operaciones:";
let precargasSupervisor = 0;
const avisosSupervisor = new Set();

/** La lista de órdenes del supervisor avisa cuándo empieza y termina de descargar */
export function marcarPrecargaSupervisor(delta) {
  precargasSupervisor = Math.max(0, precargasSupervisor + delta);
  avisosSupervisor.forEach((fn) => {
    try { fn(); } catch {}
  });
}
export const precargaSupervisorEnCurso = () => precargasSupervisor > 0;
export function subscribePrecargaSupervisor(fn) {
  avisosSupervisor.add(fn);
  return () => avisosSupervisor.delete(fn);
}

export async function estadoOrdenesOfflineSupervisor(orderIds = []) {
  const ids = [...new Set(orderIds.map(sinCeros).filter(Boolean))];
  const res = { porOrden: {}, completas: 0, parciales: 0, faltan: 0, total: ids.length, conMateriales: 0 };
  if (!ids.length) return res;
  const filas = await cacheResumenPorPrefijos([SUP_DET, SUP_OPS]);
  const det = new Set();
  const ops = new Set();
  for (const f of filas) {
    const k = String(f?.key || "");
    if (!Number(f?.lleno)) continue;
    if (k.startsWith(SUP_DET)) det.add(sinCeros(k.slice(SUP_DET.length)));
    else if (k.startsWith(SUP_OPS)) ops.add(sinCeros(k.slice(SUP_OPS.length)));
  }
  for (const id of ids) {
    const d = det.has(id);
    const o = ops.has(id);
    const estado = d && o ? ESTADO_OFFLINE.COMPLETO : d || o ? ESTADO_OFFLINE.PARCIAL : ESTADO_OFFLINE.SIN;
    res.porOrden[id] = estado;
    if (estado === ESTADO_OFFLINE.COMPLETO) res.completas += 1;
    else if (estado === ESTADO_OFFLINE.PARCIAL) res.parciales += 1;
    else res.faltan += 1;
  }
  return res;
}
