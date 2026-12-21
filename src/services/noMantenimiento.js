// src/services/noMantenimiento.js
import api from "./api";
import { cacheFresco, TTL } from "../offline/frescura";
import { enviarOEncolar } from "../offline/enviarOEncolar";

export const ESTATUS_CARTA_NO_MANTTO = "0600";

/** Datos para la carta. Caché primero: sin señal usa lo último descargado. */
export async function fetchDatosNoMantenimiento(orderid, { force = false } = {}) {
  const id = String(orderid || "").trim();

  if (!id) {
    throw new Error("Falta orderid para consultar datos de no mantenimiento.");
  }

  return cacheFresco(
    `cartaNoMantto:datos:${id}`,
    TTL.DETALLE,
    async () => {
      const res = await api.get(`/api/carta-no-mantenimiento/datos/${id}`);
      return res.data;
    },
    { force },
  );
}

function armarBodyCarta(payload = {}) {
  const orderid = String(payload?.orderid || payload?.Orderid || "").trim();

  if (!orderid) {
    throw new Error("Falta orderid para guardar la carta de no mantenimiento.");
  }

  return {
    ...payload,

    orderid,
    Orderid: orderid,

    // Nueva regla:
    // Carta No Mantto únicamente se identifica con 0600.
    estatus_code: ESTATUS_CARTA_NO_MANTTO,
    userstatus: ESTATUS_CARTA_NO_MANTTO,
    causa_code: ESTATUS_CARTA_NO_MANTTO,
  };
}

/** Envío directo (se conserva por compatibilidad). */
export async function guardarCartaNoMantenimiento(payload = {}) {
  const body = armarBodyCarta(payload);
  const res = await api.post("/api/carta-no-mantenimiento", body);
  return res.data;
}

/**
 * Envío a prueba de señal:
 *  - Sin internet o si la señal se cae a medio envío: queda en la cola del teléfono.
 *  - Si el backend guardó pero SAP no aplicó el 0600: también queda en cola y se
 *    reintenta solo hasta que SAP lo confirme (no se queda "con observación" para siempre).
 * @returns {{ enviado: boolean, encolado: boolean, sapPendiente: boolean, data?: any }}
 */
export async function enviarCartaNoMantenimiento(payload = {}) {
  const body = armarBodyCarta(payload);
  const orderid = body.orderid;
  const base = {
    type: "CARTA_NO_MANTTO",
    orderId: orderid,
    endpoint: "/api/carta-no-mantenimiento",
    payload: body,
    dedupeKey: `CARTA_NO_MANTTO:${orderid}`,
    validarReturn: false,
    validarSapOk: true,
    // Que nadie la haya cerrado mientras tanto
    precondicion: { tipo: "ordenAbierta", orderId: orderid },
    descripcion: "Carta No Mantenimiento (0600)",
  };

  const r = await enviarOEncolar(base);
  if (r.encolado) return { ...r, sapPendiente: true };

  if (r.data?.sap?.ok === false) {
    // Se reintenta desde la cola hasta que SAP confirme el 0600
    await enviarOEncolar({ ...base, soloCola: true });
    return { enviado: true, encolado: true, sapPendiente: true, data: r.data };
  }

  return { ...r, sapPendiente: false };
}
