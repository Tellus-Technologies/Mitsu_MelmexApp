// src/services/prestamosSupervisor.js
// Préstamo de refacciones para diagnóstico (consignación ZB ligada al aviso).
// Lee NotifLoanSet (ZCS_GET_NOTIFICATION_SRV) y arma los préstamos por aviso.
import api from "./api";
import { cacheGet, cacheSet, cacheDelete } from "../offline/db";
import { esReciente, TTL, cacheFresco } from "../offline/frescura";
import { isOnline } from "../offline/net";

const SRV = "/api/odata/ZCS_GET_NOTIFICATION_SRV";
export const URL_PRESTAMO = `${SRV}/NotifLoanSet`;
const LOTE_AVISOS = 10; // avisos por consulta ($filter con OR)

const s = (v) => String(v ?? "").trim();
export const sinCeros = (v) => s(v).replace(/^0+(?=\d)/, "");
const mismoMaterial = (a, b) => sinCeros(a).toUpperCase() === sinCeros(b).toUpperCase();

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.d?.results)) return payload.d.results;
  if (Array.isArray(payload?.value)) return payload.value;
  return [];
}

export function mensajeSap(err) {
  const d = err?.response?.data;
  return (
    d?.error?.message?.value ||
    d?.error?.message ||
    d?.message ||
    (typeof d === "string" ? d : "") ||
    err?.message ||
    "No se pudo completar la operación"
  );
}

export const formatFecha = (v) => {
  const m = s(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s(v);
};

/* ---------- Cómo se ve cada estado del préstamo ---------- */
export const LOAN_UI = {
  SOLICITADO: { texto: "Préstamo solicitado", color: "#0A6ED1", bg: "#EAF3FC", icon: "paper-plane-outline" },
  SIN_STOCK: { texto: "Préstamo · sin stock (en abastecimiento)", color: "#B7791F", bg: "#FDF4E3", icon: "time-outline" },
  CONFIRMADO: { texto: "Préstamo confirmado · por surtir", color: "#0A6ED1", bg: "#EAF3FC", icon: "checkmark-outline" },
  EN_SURTIDO: { texto: "Préstamo en surtido", color: "#0A6ED1", bg: "#EAF3FC", icon: "cube-outline" },
  EN_PRESTAMO: { texto: "Refacción en préstamo · en prueba", color: "#6D28D9", bg: "#F3E8FF", icon: "flask-outline" },
  SE_QUEDA: { texto: "Era la causa · la pieza se queda", color: "#2E7D32", bg: "#E8F5E9", icon: "checkmark-circle-outline" },
  POR_DEVOLVER: { texto: "No era la causa · por devolver", color: "#B26A00", bg: "#FDF4E3", icon: "return-up-back-outline" },
  DEVOLUCION: { texto: "Devolución en curso", color: "#6B7280", bg: "#F1F3F5", icon: "return-up-back-outline" },
  DEVUELTO: { texto: "Préstamo devuelto al almacén", color: "#6B7280", bg: "#F1F3F5", icon: "checkmark-done-outline" },
};

// El estado que más le importa al supervisor, si un aviso tiene varios préstamos
const PRIORIDAD = ["EN_PRESTAMO", "POR_DEVOLVER", "SIN_STOCK", "CONFIRMADO", "EN_SURTIDO", "SOLICITADO", "SE_QUEDA", "DEVOLUCION", "DEVUELTO"];
export function estadoPrincipal(prestamos = []) {
  const estados = prestamos.map((p) => p.loanstatus);
  return PRIORIDAD.find((e) => estados.includes(e)) || null;
}

/* ---------- Agrupar filas del OData en préstamos ---------- */
function agrupar(rows) {
  const porAviso = {};
  rows.forEach((r) => {
    const aviso = sinCeros(r.Notifno);
    const key = `${s(r.Loandoc)}-${s(r.Loanitem)}`;
    porAviso[aviso] = porAviso[aviso] || {};
    if (!porAviso[aviso][key]) {
      porAviso[aviso][key] = {
        key,
        aviso,
        loandoc: s(r.Loandoc),
        loanitem: s(r.Loanitem),
        orderid: s(r.Orderid),
        matnr: s(r.Matnr),
        maktx: s(r.Maktx),
        qty: parseFloat(s(r.Qty)) || 0,
        uom: s(r.Uom),
        plant: s(r.Plant),
        loanstatus: s(r.Loanstatus),
        loanstatustext: s(r.Loanstatustext),
        steps: [],
      };
    }
    porAviso[aviso][key].steps.push({
      seq: s(r.Seq),
      tipo: s(r.Steptype),
      texto: s(r.Steptext),
      doctype: s(r.Doctype),
      docno: s(r.Docno),
      fecha: formatFecha(r.Stepdate),
      status: s(r.Status),
      statustext: s(r.Statustext),
      usuario: s(r.UserName),
    });
  });
  const res = {};
  Object.keys(porAviso).forEach((a) => {
    res[a] = Object.values(porAviso[a])
      .map((p) => ({ ...p, steps: p.steps.sort((x, y) => x.seq.localeCompare(y.seq)) }))
      .sort((x, y) => y.loandoc.localeCompare(x.loandoc));
  });
  return res;
}

const claveCache = (aviso) => `prestamos:v1:${sinCeros(aviso)}`;
export const invalidarPrestamos = (aviso) => cacheDelete(claveCache(aviso)).catch(() => {});

/**
 * Préstamos de varios avisos: { [aviso]: prestamo[] }.
 * Usa la caché si es reciente (10 min); pide a SAP sólo los que faltan, de 10 en 10.
 */
export async function fetchPrestamosAvisos(avisos = [], { force = false } = {}) {
  const lista = [...new Set(avisos.map(sinCeros).filter(Boolean))];
  const res = {};
  const faltan = [];

  for (const a of lista) {
    let c = null;
    try {
      c = await cacheGet(claveCache(a));
    } catch {}
    if (Array.isArray(c?.value)) res[a] = c.value;
    if (force || !Array.isArray(c?.value) || !esReciente(c?.updatedAt, TTL.LISTA)) faltan.push(a);
  }

  if (!faltan.length || !(await isOnline())) return res;

  for (let i = 0; i < faltan.length; i += LOTE_AVISOS) {
    const lote = faltan.slice(i, i + LOTE_AVISOS);
    try {
      const filter = lote.map((a) => `Notifno eq '${a}'`).join(" or ");
      const r = await api.get(URL_PRESTAMO, { params: { $filter: filter, $format: "json" } });
      const agrupado = agrupar(extractArray(r?.data));
      for (const a of lote) {
        res[a] = agrupado[a] || [];
        try {
          await cacheSet(claveCache(a), res[a]);
        } catch {}
      }
    } catch (e) {
      console.log("[PRESTAMOS] error consultando", lote.join(","), e?.message);
    }
  }
  return res;
}

export async function fetchPrestamosAviso(aviso, opts) {
  const r = await fetchPrestamosAvisos([aviso], opts);
  return r[sinCeros(aviso)] || [];
}

/* ---------- Catálogos para elegir la refacción: los mismos (y la misma caché) que crear orden ---------- */
export { fetchCategoriasMantto, fetchMaterialesBom } from "./catalogosSupervisor";

/* ---------- Escritura (la usa la cola) ---------- */
export function armarPayloadPrestamo({ accion, aviso, matnr, qty, loandoc, loanitem, usuario }) {
  return {
    Notifno: sinCeros(aviso),
    Loandoc: s(loandoc),
    Loanitem: s(loanitem),
    Seq: accion === "PRESTAMO" ? "0010" : "0050",
    Action: accion,
    Matnr: s(matnr),
    Qty: qty ? String(qty) : "",
    UserName: s(usuario).slice(0, 35),
  };
}

/**
 * Pregunta a SAP si la acción ya quedó (para no duplicar en un reintento).
 * Devuelve { documento } si ya quedó, null si no. Lanza error si no hay red.
 */
export async function verificarAccionPrestamo(it) {
  const prestamos = await fetchPrestamosAviso(it.aviso, { force: true });

  if (it.accion === "PRESTAMO") {
    const antes = new Set(it.loandocsAntes || []);
    const nuevo = prestamos.find((p) => mismoMaterial(p.matnr, it.matnr) && !antes.has(p.loandoc));
    return nuevo ? { documento: nuevo.loandoc } : null;
  }

  const p = prestamos.find((x) => x.loandoc === s(it.loandoc));
  if (!p) return null;
  if (it.accion === "ERA_CAUSA") {
    return p.loanstatus === "SE_QUEDA" ? { documento: p.loandoc } : null;
  }
  if (it.accion === "NO_ERA_CAUSA") {
    // Quedó completo cuando ya existe el Retiro (paso 0060)
    const ka = p.steps.find((st) => st.tipo === "KA" && st.status === "DONE");
    return ka ? { documento: ka.docno } : null;
  }
  return null;
}
