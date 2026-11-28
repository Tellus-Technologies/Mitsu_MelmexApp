// src/services/pdfFirmaSap.js
// PDF de "pendiente de firma": reenvío individual a SAP y lectura de errores del envío masivo.
import api from "./api";
import * as FileSystem from "expo-file-system/legacy";
import { resolverUriLocal } from "../offline/archivosLocales";

const ENDPOINT_ORDEN = "/api/odata/ZCS_CHANGE_WORKORDER_SRV/WorkOrderSet";

const s = (v) => String(v ?? "").trim();
const sinCeros = (v) => s(v).replace(/^0+(?=\d)/, "");
const arr = (v) => (Array.isArray(v) ? v : Array.isArray(v?.results) ? v.results : []);
const esError = (r) => ["E", "A", "X"].includes(s(r?.Type).toUpperCase());

/** Nombre con el que se manda a SAP (quita el prefijo <orden>_<timestamp>_ de la copia local) */
export function nombrePdfSap(item) {
  if (item?.sapFileName) return item.sapFileName;
  return s(item?.fileName).replace(/^\d+_\d{10,}_/, "") || `mantenimiento_${s(item?.orderId)}.pdf`;
}

/**
 * Sube SOLO el PDF a la orden (no cambia estatus). Lanza error si SAP regresa mensajes E/A.
 */
export async function reenviarPdfFirma({ orderId, uri, fileName }) {
  if (!s(orderId)) throw new Error("Falta la orden.");
  const real = await resolverUriLocal(uri);
  if (!real) throw new Error("El PDF ya no existe en el teléfono.");

  const base64 = await FileSystem.readAsStringAsync(real, { encoding: "base64" });
  if (!base64) throw new Error("El PDF está vacío.");

  const body = {
    WorkOrderHeader: { Orderid: s(orderId) },
    Attachments: [
      { DocId: s(orderId), FileName: fileName, MimeType: "application/pdf", Base64: base64 },
    ],
    Return: [],
  };

  const res = await api.post(ENDPOINT_ORDEN, body, { timeout: 300000 });
  const ret = arr(res?.data?.d?.Return ?? res?.data?.Return);
  const errores = ret.filter(esError);
  if (errores.length) {
    throw new Error(errores.map((e) => e?.Message || "Error SAP").join("\n"));
  }
  return res?.data;
}

/**
 * Del response del envío masivo (WorkOrderBulkSet), saca los errores por orden.
 * Devuelve { porOrden: { [orden]: mensaje }, generales: [mensajes sin orden] }.
 * Es tolerante: si SAP no regresa detalle, devuelve vacío.
 */
export function erroresEnvioMasivo(data, ordenes = []) {
  const raiz = data?.d ?? data ?? {};
  const porOrden = {};
  const generales = [];
  const ids = ordenes.map(sinCeros).filter(Boolean);

  // 1) Retorno por orden dentro de WorkOrderSet
  arr(raiz?.WorkOrderSet).forEach((wo) => {
    const orden = sinCeros(wo?.OrderId || wo?.Orderid || wo?.WorkOrderHeader?.Orderid);
    const errs = arr(wo?.Return).filter(esError);
    if (orden && errs.length) porOrden[orden] = errs.map((e) => e?.Message).filter(Boolean).join(" · ");
  });

  // 2) Retorno general: si el mensaje menciona una orden, se le asigna
  arr(raiz?.Return).filter(esError).forEach((e) => {
    const msg = s(e?.Message);
    const orden = ids.find((id) => msg.includes(id)) || sinCeros(e?.MessageV1 || e?.Orderid || "");
    if (orden && ids.includes(orden)) porOrden[orden] = [porOrden[orden], msg].filter(Boolean).join(" · ");
    else if (msg) generales.push(msg);
  });

  return { porOrden, generales };
}

/**
 * Copia un PDF a la carpeta de la cola SAP y regresa la referencia que entiende la cola
 * (__sapQueueLocalFileV1). Así el Base64 NO se carga en memoria al encolar: la cola lo
 * lee justo al enviar, un paquete a la vez, y borra su copia al terminar.
 */
export async function refPdfParaCola(uriPdf, orderId) {
  const carpeta = `${FileSystem.documentDirectory}sap_queue_files/`;
  const infoCarpeta = await FileSystem.getInfoAsync(carpeta);
  if (!infoCarpeta.exists) await FileSystem.makeDirectoryAsync(carpeta, { intermediates: true });
  const safe = String(orderId || "orden").replace(/[^a-zA-Z0-9_-]/g, "_");
  const destino = `${carpeta}firma_${safe}_${Date.now()}_${Math.random().toString(16).slice(2)}.pdf`;
  const origen = (await resolverUriLocal(uriPdf)) || uriPdf;
  await FileSystem.copyAsync({ from: origen, to: destino });
  const info = await FileSystem.getInfoAsync(destino);
  if (!info.exists || (typeof info.size === "number" && info.size < 200)) {
    throw new Error("No se pudo preparar el PDF para la cola.");
  }
  return { __sapQueueLocalFileV1: true, uri: destino, dataUrlPrefix: "", createdAt: Date.now() };
}
