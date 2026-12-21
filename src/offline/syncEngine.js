// src/offline/syncEngine.js
import {
  outboxList,
  outboxMarkSending,
  outboxMarkSent,
  outboxMarkError,
  outboxDeleteSent,
  outboxResetSending,
} from "./db";
import { isOnline } from "./net";
import { registrar as registrarBitacora, PASO } from "./bitacora";

let enCurso = null;

// SAP a veces contesta 200/201 con errores dentro de Return: eso NO es éxito.
function erroresReturnSap(data) {
  const d = data?.d || data || {};
  const lista = []
    .concat(d?.Return?.results || d?.Return || [])
    .concat(d?.ReturnSet?.results || d?.ReturnSet || []);
  return (Array.isArray(lista) ? lista : [])
    .filter((r) => ["E", "A"].includes(String(r?.Type || r?.type || "").toUpperCase()))
    .map((r) => String(r?.Message || r?.message || "").trim())
    .filter(Boolean);
}

// apiInstance = tu axios (src/services/api)
export function runOutboxSync(apiInstance, opts = {}) {
  // Una sola corrida a la vez: evita mandar dos veces lo mismo
  if (enCurso) return enCurso;
  enCurso = runOutboxSyncOnce(apiInstance, opts).finally(() => {
    enCurso = null;
  });
  return enCurso;
}

async function runOutboxSyncOnce(apiInstance, { limit = 20 } = {}) {
  const online = await isOnline();
  if (!online) return { ok: false, reason: "offline" };

  // Lo que quedó "enviando" porque la app se cerró a medio camino, se reintenta
  try {
    await outboxResetSending();
  } catch {}

  const items = await outboxList(limit);
  if (!items.length) return { ok: true, processed: 0 };

  let processed = 0;

  for (const item of items) {
    const req = item.request;
    if (!req?.method || !req?.url) {
      await outboxMarkError(item.id, "request inválido");
      continue;
    }

    try {
      await outboxMarkSending(item.id);

      const method = String(req.method).toLowerCase();
      const config = {
        url: req.url,
        method,
        data: req.body ?? undefined,
        params: req.params ?? undefined,
        headers: req.headers ?? undefined,
        timeout: req.timeoutMs || 120000,
      };

      const resp = await apiInstance.request(config);

      const errores = req.validarReturn ? erroresReturnSap(resp?.data) : [];
      if (errores.length) {
        const e = new Error(errores.join(" | "));
        e.response = { status: 200, data: { message: errores.join(" | ") } };
        throw e;
      }

      await outboxMarkSent(item.id);
      registrarBitacora({
        accion: item.type || "OUTBOX",
        paso: PASO.SAP_OK,
        orden: req.orden || null,
        ref: item.dedupe_key || item.id,
      });
      processed += 1;
    } catch (e) {
      const status = e?.response?.status;
      const data = e?.response?.data;
      const msg = status
        ? `HTTP ${status} ${data?.message || data?.error?.message?.value || JSON.stringify(data || "").slice(0, 300)}`
        : e?.message || "error";
      await outboxMarkError(item.id, msg);
      registrarBitacora({
        accion: item.type || "OUTBOX",
        paso: PASO.SAP_ERROR,
        orden: req.orden || null,
        ref: item.dedupe_key || item.id,
        mensaje: msg,
      });
    }
  }

  await outboxDeleteSent();
  return { ok: true, processed };
}
