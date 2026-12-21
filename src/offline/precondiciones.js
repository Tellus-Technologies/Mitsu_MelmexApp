// src/offline/precondiciones.js
// "Validar antes de actuar": justo antes de mandar algo a SAP se relee SÓLO esa
// orden para no actuar sobre algo que otra persona ya cambió (cerró, reprogramó,
// quitó de Carta No Mantto…).
//
// Se usa de dos formas:
//  - En línea, antes de enviar (enviarOEncolar): si cambió, se avisa al usuario.
//  - En la cola (sapQueue), antes de cada envío: si cambió, NO se envía y queda
//    bloqueado con el motivo en Diagnóstico (no se pierde, no se duplica).
// Si no hay señal para revisar, se lanza el error de red y la cola espera.
//
// Precondiciones (se guardan como datos, no como funciones, para la cola):
//   { tipo: "ordenAbierta", orderId }                 -> no FINALIZADA / C/PENDIENTES
//   { tipo: "ordenEnEstatus", orderId, estatus }      -> sigue con ese estatus (p. ej. 0600)
//   { tipo: "ordenSinCerrarNiCarta", orderId }        -> ni cerrada ni Carta No Mantto

const PRIORIDAD = ["0600", "0500", "0301", "0300", "0400", "0200", "0100"];
const CERRADAS = ["0300", "0301", "0500"];

export const NOMBRE_ESTATUS = {
  "0100": "PENDIENTE",
  "0200": "EN PROCESO",
  "0300": "FINALIZADA",
  "0301": "FINALIZADA (supervisor)",
  "0400": "PENDIENTE DE FIRMA",
  "0500": "FINALIZADA C/PENDIENTES",
  "0600": "CARTA NO MANTTO",
};

const nombre = (c) => NOMBRE_ESTATUS[c] || (c ? `estatus ${c}` : "SIN EMPEZAR");

function codigoDe(orden) {
  const n = (v) => {
    const t = String(v ?? "").trim();
    return /^\d{1,4}$/.test(t) ? t.padStart(4, "0") : "";
  };
  const directo = n(orden?.estatus_code);
  if (directo) return directo;
  const texto = [orden?.userstatus, orden?.UserStatus, orden?.Userstatus, orden?.UserStText]
    .filter(Boolean)
    .join(" ");
  const codigos = (texto.match(/\d{1,4}/g) || []).map(n);
  return PRIORIDAD.find((c) => codigos.includes(c)) || "";
}

/** Estatus actual en SAP (siempre consulta, no caché). Lanza si no hay red. */
export async function estatusActualOrden(apiInstance, orderId) {
  const oid = String(orderId || "").trim();
  const res = await apiInstance.get(`/api/ordenes/sap/${encodeURIComponent(oid)}`, { timeout: 20000 });
  return codigoDe(res?.data || {});
}

/** null = se puede enviar; texto = motivo por el que NO se envía */
export async function evaluarPrecondicion(apiInstance, pre) {
  if (!pre || !pre.tipo || !pre.orderId) return null;
  const ids = Array.isArray(pre.orderId) ? pre.orderId : [pre.orderId];
  const motivos = [];

  for (const id of ids) {
    const actual = await estatusActualOrden(apiInstance, id);
    const oid = String(id).replace(/^0+/, "");

    if (pre.tipo === "ordenAbierta" && CERRADAS.includes(actual)) {
      motivos.push(`La orden #${oid} ya está ${nombre(actual)}.`);
    } else if (pre.tipo === "ordenEnEstatus" && actual !== String(pre.estatus).padStart(4, "0")) {
      motivos.push(`La orden #${oid} ya no está en ${nombre(pre.estatus)}; ahora está ${nombre(actual)}.`);
    } else if (pre.tipo === "ordenSinCerrarNiCarta" && (CERRADAS.includes(actual) || actual === "0600")) {
      motivos.push(`La orden #${oid} ya está ${nombre(actual)}.`);
    }
  }

  return motivos.length ? `${motivos.join(" ")} No se envió para no pisar el cambio.` : null;
}
