// src/services/pdfFirmaSap.js
// PDF de "pendiente de firma": reenvío individual a SAP y lectura de errores del envío masivo.
import api from "./api";
import * as FileSystem from "expo-file-system/legacy";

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
  const info = await FileSystem.getInfoAsync(uri);
  if (!info?.exists) throw new Error("El PDF ya no existe en el teléfono.");

  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: "base64" });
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
