// src/services/avisoDetallePrefetch.js
// Precarga en segundo plano el detalle de los avisos de la lista, para que al
// abrir un aviso se muestre al instante (misma caché que usa detalles.js).
import api from "./api";
import { ajustesDispositivo } from "../offline/perfilDispositivo";
import { isOnline } from "../offline/net";
import { esReciente, TTL } from "../offline/frescura";
import { loadAveriaDetailCache, saveAveriaDetailCache } from "../offline/averiasCache";

const LIMITE = 30; // avisos más recientes de la lista
export const LIMITE_PRECARGA_AVISOS = LIMITE;
const concurrencia = () => ajustesDispositivo().concurrencia; // según el teléfono

/** Misma consulta que hace la pantalla de detalle */
export async function fetchAvisoDetalleOnline(averiaid) {
  const res = await api.get(
    `/api/odata/ZCS_GET_NOTIFICATION_SRV/NotificationHeaderSet('${encodeURIComponent(averiaid)}')`,
    { params: { $expand: "NotificationItemsSet,NotificationTextSet", $format: "json" } }
  );
  const hdr = res?.data?.d ?? res?.data ?? null;
  if (!hdr) throw new Error("No se encontró cabecera de aviso.");

  const items = hdr.NotificationItemsSet?.results ?? hdr.NotificationItemsSet ?? [];
  const textos = hdr.NotificationTextSet?.results ?? hdr.NotificationTextSet ?? [];
  const codeGroup = hdr.CodeGroup ?? hdr.Codegroup ?? hdr.CODEGROUP ?? hdr.codeGroup ?? null;
  const coding = hdr.Coding ?? hdr.CODING ?? hdr.coding ?? null;
  const orderId = hdr.Orderid ?? hdr.OrderId ?? hdr.Aufnr ?? null;
  const hdrFixed = { ...(hdr || {}), CodeGroup: codeGroup, Coding: coding, Orderid: orderId };

  return { hdrFixed, items, textos };
}

let enCurso = null;

/** ¿Se están descargando detalles de avisos en este momento? */
export const precargaAvisosEnCurso = () => !!enCurso;

/** Precarga los detalles que no estén frescos. No bloquea ni lanza errores. */
export function precargarDetallesAvisos(avisoIds = []) {
  if (enCurso) return enCurso; // una precarga a la vez
  enCurso = (async () => {
    try {
      if (!(await isOnline())) return;
      const ids = [...new Set(avisoIds.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, LIMITE);

      // Sólo los que no tienen caché reciente
      const faltan = [];
      for (const id of ids) {
        const c = await loadAveriaDetailCache({ averiaid: id });
        if (!(c?.header && Array.isArray(c.items) && esReciente(c.savedAt, TTL.DETALLE))) faltan.push(id);
      }
      if (!faltan.length) return;
      console.log("[AVISOS PREFETCH] detalles a precargar:", faltan.length);

      let i = 0;
      const worker = async () => {
        while (i < faltan.length) {
          const id = faltan[i++];
          try {
            const { hdrFixed, items, textos } = await fetchAvisoDetalleOnline(id);
            await saveAveriaDetailCache({ averiaid: id, header: hdrFixed, items, textos });
          } catch {}
        }
      };
      await Promise.all(Array.from({ length: concurrencia() }, worker));
    } finally {
      enCurso = null;
    }
  })();
  return enCurso;
}
