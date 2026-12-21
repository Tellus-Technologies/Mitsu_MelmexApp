// src/offline/enviarOEncolar.js
// Envío "a prueba de señal" para las pantallas de mantenimiento.
//
//  - Con señal: intenta mandar a SAP. Si SAP contesta con error (rechazo real),
//    se avisa al usuario porque hay que corregir algo.
//  - Si la señal se cae a medio envío (sin respuesta, timeout, 502/503/504…) o
//    no hay internet: se guarda en la cola del teléfono (sapQueue) y se manda
//    sola al volver la señal. Los archivos/PDF se guardan como archivo local,
//    así que no se pierden aunque se cierre la app.
//  - `soloCola: true` fuerza a encolar (p. ej. si un paso anterior quedó en cola
//    y éste no debe adelantarse).
import NetInfo from "@react-native-community/netinfo";
import api from "../services/api";
import { upsertSapQueueItem, processSapQueue } from "./sapQueue";
import { registrar as registrarBitacora, PASO } from "./bitacora";
import { invalidarTodo } from "./frescura";
import { evaluarPrecondicion } from "./precondiciones";

async function hayRed() {
  try {
    const st = await NetInfo.fetch();
    return !!st?.isConnected && st?.isInternetReachable !== false;
  } catch {
    return false;
  }
}

export function esFallaDeRed(error) {
  if (!error?.response) return true;
  return [401, 403, 408, 429, 502, 503, 504].includes(Number(error.response.status));
}

/** Errores E/A que SAP mete en Return aunque conteste 200/201 */
export function erroresReturnSap(data) {
  const d = data?.d || data || {};
  const lista = []
    .concat(d?.Return?.results || d?.Return || [])
    .concat(d?.ReturnSet?.results || d?.ReturnSet || []);
  return (Array.isArray(lista) ? lista : [])
    .filter((r) => ["E", "A"].includes(String(r?.Type || r?.type || "").toUpperCase()))
    .map((r) => String(r?.Message || r?.message || "").trim())
    .filter(Boolean);
}

export function mensajeErrorSap(err, fallback = "SAP rechazó la operación.") {
  return (
    err?.response?.data?.error?.message?.value ||
    err?.response?.data?.error?.message ||
    err?.response?.data?.message ||
    err?.response?.data?.d?.message ||
    err?.message ||
    fallback
  );
}

/**
 * @returns {Promise<{ enviado: boolean, encolado: boolean, data?: any }>}
 * Lanza error SOLO cuando SAP rechazó (hay respuesta con error).
 */
export async function enviarOEncolar({
  type, // p. ej. "SUP_CARTA_NO_MANTTO"
  orderId,
  endpoint,
  method = "POST",
  payload,
  dedupeKey,
  params,
  timeoutMs = 300000,
  descripcion,
  soloCola = false,
  validarReturn = true,
  dependeDe, // dedupeKey del paso anterior: espera a que ése pase
  validarSapOk = false, // backend propio que responde { sap: { ok } }
  precondicion, // ver src/offline/precondiciones.js: se revisa antes de enviar
}) {
  const orden = String(orderId || "").trim();
  const llave = dedupeKey || `${type}:${orden}`;

  registrarBitacora({ accion: type, paso: PASO.GUARDADO, orden, ref: llave, mensaje: descripcion });

  const encolar = async (motivo) => {
    await upsertSapQueueItem({
      type,
      orderId: orden,
      endpoint,
      method,
      payload,
      dedupeKey: llave,
      params,
      timeoutMs,
      validarReturn,
      descripcion,
      modulo: "MANTENIMIENTO",
      dependeDe,
      validarSapOk,
      precondicion,
    });
    console.log(`[ENVIO] ${type} ${orden} en cola (${motivo})`);
    // Si hay señal, que intente de una vez en segundo plano
    hayRed().then((on) => {
      if (on) processSapQueue({ apiInstance: api }).catch(() => {});
    });
    return { enviado: false, encolado: true };
  };

  if (soloCola) return encolar("paso anterior en cola");
  if (!(await hayRed())) return encolar("sin internet");

  // Validar antes de actuar: releer la orden. Sin señal para revisar -> a la cola
  // (la cola la revisa antes de enviarla).
  if (precondicion) {
    let motivo = null;
    try {
      motivo = await evaluarPrecondicion(api, precondicion);
    } catch (e) {
      if (esFallaDeRed(e)) return encolar("no se pudo revisar la orden");
    }
    if (motivo) {
      registrarBitacora({ accion: type, paso: PASO.SAP_ERROR, orden, ref: llave, mensaje: motivo });
      const e = new Error(motivo);
      e.rechazoSap = true;
      e.ordenCambio = true;
      throw e;
    }
  }

  try {
    const m = String(method || "POST").toLowerCase();
    const resp = await api.request({ url: endpoint, method: m, data: payload, params, timeout: timeoutMs });

    const errores = validarReturn ? erroresReturnSap(resp?.data) : [];
    if (errores.length) {
      const e = new Error(errores.join("\n"));
      e.rechazoSap = true;
      throw e;
    }

    registrarBitacora({ accion: type, paso: PASO.SAP_OK, orden, ref: llave });
    invalidarTodo();
    return { enviado: true, encolado: false, data: resp?.data };
  } catch (error) {
    if (!error?.rechazoSap && esFallaDeRed(error)) {
      return encolar(`red: ${error?.message || "sin respuesta"}`);
    }
    registrarBitacora({
      accion: type,
      paso: PASO.SAP_ERROR,
      orden,
      ref: llave,
      mensaje: mensajeErrorSap(error),
    });
    throw error;
  }
}

/** Texto estándar para avisar que quedó en cola */
export const MSG_EN_COLA =
  "No hay señal estable. Quedó guardado en el teléfono y se enviará a SAP automáticamente al recuperar la conexión. Puedes revisarlo en Diagnóstico › Envíos a SAP.";
