// src/services/ordenParaFormulario.js
// Encabezado de la orden para los formularios del mecánico, a prueba de señal.
//
// Reemplazos directos de:
//   api.get(`/api/ordenes/sap/${oid}`)                          -> getOrdenSap(oid)
//   api.get(`.../WorkOrderHeaderSet('${oid}')/ToAddresses`)     -> getDireccionesOrden(oid)
// Devuelven la MISMA forma que axios ({ data }), así el formulario no cambia.
//
//  - Con señal: consulta SAP (timeout corto) y guarda la respuesta.
//  - Sin señal o si falla: lo último guardado; si nunca se guardó, la orden que
//    el mecánico ya tiene descargada en su lista (cliente, equipo, dirección…).
//    Así el PDF nunca sale sin cliente ni equipo.
import api from "./api";
import { cacheGet, cacheSet } from "../offline/db";
import { isOnline } from "../offline/net";
import { loadOrdenTecnicoDetail } from "../offline/ordenesTecnicoCache";
import { ordenRecordada } from "../offline/ordenSeleccionada";

const TIMEOUT_MS = 15000;
const K_ORDEN = (oid) => `form:orden:${oid}`;
const K_DIR = (oid) => `form:direcciones:${oid}`;

const limpio = (v) => String(v ?? "").trim();

async function ordenDelTelefono(oid) {
  let det = null;
  // El caché puede tener la orden con o sin ceros a la izquierda
  const variantes = [oid, oid.replace(/^0+(?=\d)/, ""), oid.replace(/^0+(?=\d)/, "").padStart(12, "0")];
  for (const v of [...new Set(variantes)]) {
    if (det) break;
    try {
      det = (await loadOrdenTecnicoDetail(v))?.data || null;
    } catch {}
  }
  if (!det) {
    try {
      det = ordenRecordada(oid) || null;
    } catch {}
  }
  if (!det) return null;

  const socio = Array.isArray(det.partners) ? det.partners.find((p) => p?.Name1) : null;
  const cliente = limpio(det.cliente || det.razon_social || socio?.Name1);

  return {
    ...det,
    Orderid: limpio(det.Orderid || det.OrderId || oid),
    OrderId: limpio(det.OrderId || det.Orderid || oid),
    Equipment: det.Equipment || det.equipment || "",
    equipment: det.equipment || det.Equipment || "",
    StartDate: det.StartDate || det.start_date || "",
    start_date: det.start_date || det.StartDate || "",
    cliente,
    razon_social: det.razon_social || cliente,
    Name1: det.Name1 || cliente,
    direccion: det.direccion || "",
    _desdeTelefono: true,
  };
}

async function guardado(key) {
  try {
    return (await cacheGet(key))?.value ?? null;
  } catch {
    return null;
  }
}

/** Encabezado de la orden. Nunca truena si hay algo en el teléfono. */
export async function getOrdenSap(orderId) {
  const oid = limpio(orderId);

  if (await isOnline()) {
    try {
      const res = await api.get(`/api/ordenes/sap/${encodeURIComponent(oid)}`, { timeout: TIMEOUT_MS });
      if (res?.data) cacheSet(K_ORDEN(oid), res.data).catch(() => {});
      return res;
    } catch (e) {
      console.log("[FORM ORDEN] SAP no respondió, uso lo del teléfono:", e?.message || e);
    }
  }

  const prev = await guardado(K_ORDEN(oid));
  if (prev) return { data: prev, desdeTelefono: true };

  const tel = await ordenDelTelefono(oid);
  if (tel) return { data: tel, desdeTelefono: true };

  throw new Error("Sin señal y la orden no está descargada en el teléfono.");
}

/** Direcciones (ToAddresses) con la forma OData { d: { results } }. */
export async function getDireccionesOrden(orderId) {
  const oid = limpio(orderId);

  if (await isOnline()) {
    try {
      const res = await api.get(
        `/api/odata/ZCS_GET_WORKORDER_SRV/WorkOrderHeaderSet('${oid}')/ToAddresses`,
        { timeout: TIMEOUT_MS },
      );
      const results = res?.data?.d?.results || res?.data?.results || [];
      if (results.length) cacheSet(K_DIR(oid), results).catch(() => {});
      return res;
    } catch (e) {
      console.log("[FORM DIRECCION] SAP no respondió, uso lo del teléfono:", e?.message || e);
    }
  }

  const prev = await guardado(K_DIR(oid));
  if (Array.isArray(prev) && prev.length) return { data: { d: { results: prev } }, desdeTelefono: true };

  const tel = await ordenDelTelefono(oid);
  if (tel && (tel.cliente || tel.direccion)) {
    const fila = { Name1: tel.cliente, Street: tel.direccion, StrSuppl1: "", City: "", TelNumber: "" };
    return { data: { d: { results: [fila] } }, desdeTelefono: true };
  }

  throw new Error("Sin señal y sin dirección guardada.");
}
