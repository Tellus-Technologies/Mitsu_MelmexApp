// src/services/recepcionesSupervisor.js
// Recepción de material en tránsito (supervisor).
// Reutiliza el OData que ya existe en BTP / SAP:
//   - NotificationHeaderSet  -> órdenes de los avisos del supervisor
//   - OrderSupplySet         -> material (Matnr / Maktx) por posición de reserva
//   - OrderSupplyTrackSet    -> recorrido: entrega (0905), salida/tránsito (0910),
//                               recepción (0920) y pedido de traslado (0120)
//   - POST OrderSupplyTrackSet -> registra la recepción (101) en SAP
import api from "./api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { esReciente, TTL, cacheFresco } from "../offline/frescura";
import { cacheDelete } from "../offline/db";

const SRV = "/api/odata/ZCS_GET_NOTIFICATION_SRV";
const MESES_ATRAS = 6;     // órdenes de avisos creados en los últimos 6 meses
const LOTE = 5;            // órdenes consultadas en paralelo

// Último resultado en memoria (la pantalla de detalle lo lee sin volver a consultar)
let _ultimo = { envios: [], cargadoEn: 0 };

/* ---------------- helpers ---------------- */
const s = (v) => String(v ?? "").trim();
const sinCeros = (v) => s(v).replace(/^0+(?=\d)/, "");

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.d?.results)) return payload.d.results;
  if (Array.isArray(payload?.value)) return payload.value;
  if (Array.isArray(payload?.results)) return payload.results;
  return [];
}

const toOdataDateTime = (d, endOfDay = false) => {
  const date = new Date(d);
  if (endOfDay) date.setHours(23, 59, 59, 0);
  else date.setHours(0, 0, 0, 0);
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(
    date.getHours()
  )}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
};

export const formatFecha = (v) => {
  const t = s(v);
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  m = t.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  m = t.match(/\/Date\((\d+)/);
  if (m) {
    const d = new Date(Number(m[1]));
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  }
  return t;
};

export const formatCantidad = (v) => {
  const n = parseFloat(s(v));
  if (Number.isNaN(n)) return s(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
};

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

/* ---------------- lecturas ---------------- */

// 1) Órdenes de los avisos del supervisor (mismo filtro que la lista de averías)
export async function fetchOrdenesSupervisor(correo) {
  const hoy = new Date();
  const desde = new Date(hoy.getFullYear(), hoy.getMonth() - MESES_ATRAS, 1);
  const filter =
    `CreatedOn ge datetime'${toOdataDateTime(desde)}'` +
    ` and NotifDate le datetime'${toOdataDateTime(hoy, true)}'` +
    ` and Userstatus eq '${correo}'`;

  const res = await api.get(`${SRV}/NotificationHeaderSet`, {
    params: { $filter: filter, $format: "json" },
  });

  const mapa = new Map();
  extractArray(res?.data).forEach((it) => {
    const orden = sinCeros(it?.Orderid || it?.OrderId || it?.Aufnr);
    if (orden && !mapa.has(orden)) {
      mapa.set(orden, {
        orden,
        aviso: sinCeros(it?.NotifNo),
        equipo: s(it?.Equipment),
        texto: s(it?.ShortText),
      });
    }
  });
  return [...mapa.values()];
}

// Tracking por orden guardado en el teléfono (SQLite, 10 min). Lo comparten la lista
// de averías (pastillas de material) y Recepción, y sobrevive a cerrar/abrir la app.
const claveTrack = (orden) => `track:v1:${sinCeros(orden)}`;

async function fetchTrack(orden, { force = false } = {}) {
  return cacheFresco(
    claveTrack(orden),
    TTL.LISTA,
    async () => {
      const res = await api.get(`${SRV}/OrderSupplyTrackSet`, {
        params: { $filter: `Orderid eq '${orden}'`, $format: "json" },
      });
      return extractArray(res?.data);
    },
    { force }
  );
}

async function fetchMateriales(orden) {
  try {
    const res = await api.get(`${SRV}/OrderSupplySet`, {
      params: { $filter: `Orderid eq '${orden}'`, $format: "json" },
    });
    return extractArray(res?.data);
  } catch {
    return []; // si falla, se muestra sin descripción
  }
}

// 2) De las filas del tracking, saca lo que va en tránsito a la base
function itemsEnTransito(ordenInfo, track, materiales) {
  const porPosicion = new Map();
  track.forEach((t) => {
    const k = `${s(t.Rsnum)}-${s(t.Rspos)}`;
    if (!porPosicion.has(k)) porPosicion.set(k, []);
    porPosicion.get(k).push(t);
  });

  const items = [];
  porPosicion.forEach((rows, k) => {
    const bySeq = (seq) => rows.find((r) => parseInt(r.Seq, 10) === seq);
    const gi = bySeq(910);   // salida a la base
    const gr = bySeq(920);   // recepción en la base
    const po = bySeq(120);   // pedido de traslado
    const dlv = bySeq(905);  // entrega

    const giStatus = s(gi?.Status);
    const grStatus = s(gr?.Status);
    const enCamino = giStatus === "TRANSIT" || (giStatus === "DONE" && grStatus === "PARTIAL");
    if (!gi || !po || !enCamino || !s(po.DocNo)) return;

    const enviado = parseFloat(s(gi.Qty)) || 0;
    const recibido = grStatus === "PARTIAL" ? parseFloat(s(gr?.Qty)) || 0 : 0;
    const pendiente = Math.max(enviado - recibido, 0);
    if (pendiente <= 0) return;

    const mat = materiales.find(
      (m) => `${s(m.Rsnum)}-${s(m.Rspos)}` === k
    );

    items.push({
      key: `${ordenInfo.orden}-${k}`,
      orden: ordenInfo.orden,
      aviso: ordenInfo.aviso,
      equipo: ordenInfo.equipo,
      rsnum: s(gi.Rsnum),
      rspos: s(gi.Rspos),
      ebeln: s(po.DocNo),
      ebelp: s(po.DocItem),
      material: sinCeros(mat?.Matnr),
      descripcion: s(mat?.Maktx) || "Material",
      uom: s(mat?.Meins || mat?.Uom),
      entrega: s(dlv?.DocNo),
      entregaPos: s(dlv?.DocItem),
      enviado,
      recibido,
      pendiente,
      desde: [s(gi.Plant), s(gi.Sloc)].filter(Boolean).join("/"),
      hacia: [s(gr?.Plant), s(gr?.Sloc)].filter(Boolean).join("/"),
      fechaSalida: formatFecha(gi.StepDate),
      embarcadoPor: s(gi.UserName),
      docSalida: s(gi.DocNo),
      notas: s(gi.Notes) || s(dlv?.Notes),
      parcial: grStatus === "PARTIAL",
    });
  });
  return items;
}

// 3) Agrupa por entrega (lo que trae un mismo camión)
function agruparPorEntrega(items) {
  const mapa = new Map();
  items.forEach((it) => {
    const id = it.entrega || `STO-${it.ebeln}`;
    if (!mapa.has(id)) {
      mapa.set(id, {
        id,
        entrega: it.entrega,
        desde: it.desde,
        hacia: it.hacia,
        fechaSalida: it.fechaSalida,
        embarcadoPor: it.embarcadoPor,
        notas: it.notas,
        items: [],
      });
    }
    const g = mapa.get(id);
    g.items.push(it);
    if (!g.notas && it.notas) g.notas = it.notas;
  });

  return [...mapa.values()].map((g) => ({
    ...g,
    ordenes: [...new Set(g.items.map((i) => i.orden))],
    parcial: g.items.some((i) => i.parcial),
  }));
}

/** Lista de envíos en tránsito hacia las órdenes del supervisor */
export async function fetchEnviosEnTransito(correo, { force = false } = {}) {
  // Reciente (en memoria o en el teléfono): no se vuelve a consultar SAP
  if (!force) {
    if (_ultimo.cargadoEn && !_ultimo.desdeCache && esReciente(_ultimo.cargadoEn, TTL.LISTA)) {
      return _ultimo;
    }
    const c = await cargarEnviosCache(correo);
    if (c && esReciente(c.cargadoEn, TTL.LISTA)) {
      _ultimo = { ...c, desdeCache: false };
      return _ultimo;
    }
  }
  const ordenes = await fetchOrdenesSupervisor(correo);
  const items = [];

  for (let i = 0; i < ordenes.length; i += LOTE) {
    const lote = ordenes.slice(i, i + LOTE);
    const resultados = await Promise.all(
      lote.map(async (o) => {
        try {
          const track = await fetchTrack(o.orden, { force });
          if (!track.some((t) => s(t.Status) === "TRANSIT" || s(t.Status) === "PARTIAL")) {
            return [];
          }
          const materiales = await fetchMateriales(o.orden);
          return itemsEnTransito(o, track, materiales);
        } catch (e) {
          console.log("[RECEPCION] Error en orden", o.orden, e?.message);
          return [];
        }
      })
    );
    resultados.forEach((r) => items.push(...r));
  }

  const envios = agruparPorEntrega(items);
  _ultimo = { envios, cargadoEn: Date.now(), ordenesRevisadas: ordenes.length };
  try {
    await AsyncStorage.setItem(claveCache(correo), JSON.stringify(_ultimo));
  } catch {}
  return _ultimo;
}

// Lista guardada en el teléfono (para abrir y recepcionar sin conexión)
const claveCache = (correo) => `recepciones:envios:v1:${s(correo).toLowerCase()}`;

export async function cargarEnviosCache(correo) {
  try {
    const raw = await AsyncStorage.getItem(claveCache(correo));
    if (!raw) return null;
    _ultimo = { ...JSON.parse(raw), desdeCache: true };
    return _ultimo;
  } catch {
    return null;
  }
}

export const getEnvio = (id) => _ultimo.envios.find((e) => e.id === id) || null;

/* ---------------- escritura ---------------- */

export const URL_RECEPCION = `${SRV}/OrderSupplyTrackSet`;

/** Payload del POST de recepción (se guarda tal cual en la cola) */
export function armarPayloadRecepcion({ item, cantidad, recibidoPor, observaciones }) {
  return {
    Orderid: item.orden,
    Rsnum: item.rsnum,
    Rspos: item.rspos,
    Seq: "0920",
    // Se recibe POR ENTREGA (SAP saca el traslado de LIPS); si no hay entrega, por pedido
    DocType: item.entrega ? "Entrega" : "Pedido traslado",
    DocNo: item.entrega || item.ebeln,
    DocItem: item.entrega ? item.entregaPos : item.ebelp,
    Qty: String(cantidad),
    UserName: s(recibidoPor).slice(0, 25),
    Notes: s(observaciones).slice(0, 50),
  };
}

/**
 * Pregunta a SAP si la recepción ya quedó (para no duplicar el 101 en un reintento).
 * Devuelve { documento } si lo recibido en la base ya cubre lo que se mandó, o null.
 * Lanza error si no hay red.
 */
export async function verificarRecepcion({ orden, rsnum, rspos, recibidoAntes, cantidad }) {
  const track = await fetchTrack(sinCeros(orden), { force: true }); // siempre SAP: evita duplicar el 101
  const gr = track.find(
    (t) => s(t.Rsnum) === s(rsnum) && s(t.Rspos) === s(rspos) && parseInt(t.Seq, 10) === 920
  );
  if (!gr || !["DONE", "PARTIAL"].includes(s(gr.Status))) return null;
  const qty = parseFloat(s(gr.Qty)) || 0;
  return qty + 0.0001 >= (Number(recibidoAntes) || 0) + (Number(cantidad) || 0)
    ? { documento: s(gr.DocNo) }
    : null;
}

/** Cuánto lleva recepcionado esa posición en SAP ahora mismo (siempre consulta SAP) */
export async function recepcionActualPosicion({ orden, rsnum, rspos }) {
  const track = await fetchTrack(sinCeros(orden), { force: true });
  const gr = track.find(
    (t) => s(t.Rsnum) === s(rsnum) && s(t.Rspos) === s(rspos) && parseInt(t.Seq, 10) === 920
  );
  if (!gr || !["DONE", "PARTIAL"].includes(s(gr.Status))) return { qty: 0, documento: "" };
  return { qty: parseFloat(s(gr.Qty)) || 0, documento: s(gr.DocNo) };
}

export const invalidarEstadoOrden = (orden) => {
  _estadoCache.delete(sinCeros(orden));
  cacheDelete(claveTrack(orden)).catch(() => {});
};

/* ---------------- estado de material por orden (lista de averías) ---------------- */

// POR_RECEPCIONAR > SOLICITADO > RECIBIDO
const _estadoCache = new Map(); // orden -> { estado, ts }
const TTL_MS = TTL.LISTA;

function estadoDesdeTrack(track) {
  let porRecepcionar = 0;
  let solicitado = 0;
  let recibido = 0;
  let posiciones = 0;

  const porPosicion = new Map();
  track.forEach((t) => {
    const k = `${s(t.Rsnum)}-${s(t.Rspos)}`;
    if (!porPosicion.has(k)) porPosicion.set(k, []);
    porPosicion.get(k).push(t);
  });

  porPosicion.forEach((rows) => {
    const st = (seq) => s(rows.find((r) => parseInt(r.Seq, 10) === seq)?.Status);
    const gi = st(910);
    const gr = st(920);
    const pr = st(110);
    posiciones += 1;
    if (gi === "TRANSIT" || gr === "PARTIAL") porRecepcionar += 1;
    else if (gr === "DONE") recibido += 1;
    else if (pr === "DONE") solicitado += 1;
  });

  if (porRecepcionar) return { estado: "POR_RECEPCIONAR", cantidad: porRecepcionar };
  if (solicitado) return { estado: "SOLICITADO", cantidad: solicitado };
  if (recibido && recibido === posiciones) return { estado: "RECIBIDO", cantidad: recibido };
  return null;
}

/**
 * Estado del material de varias órdenes. Llama onParcial(mapa) conforme avanza
 * para que la lista se vaya pintando sin esperar a todas.
 */
export async function fetchEstadoMaterialOrdenes(ordenes, { onParcial, forzar = false } = {}) {
  const lista = [...new Set(ordenes.map(sinCeros).filter(Boolean))];
  const resultado = {};
  const ahora = Date.now();

  const pendientes = lista.filter((o) => {
    const c = _estadoCache.get(o);
    if (!forzar && c && ahora - c.ts < TTL_MS && esReciente(c.ts, TTL_MS)) {
      resultado[o] = c.estado;
      return false;
    }
    return true;
  });
  if (onParcial) onParcial({ ...resultado });

  for (let i = 0; i < pendientes.length; i += LOTE) {
    const lote = pendientes.slice(i, i + LOTE);
    await Promise.all(
      lote.map(async (o) => {
        try {
          const est = estadoDesdeTrack(await fetchTrack(o, { force: forzar }));
          _estadoCache.set(o, { estado: est, ts: Date.now() });
          resultado[o] = est;
        } catch (e) {
          console.log("[MATERIAL] Error en orden", o, e?.message);
        }
      })
    );
    if (onParcial) onParcial({ ...resultado });
  }
  return resultado;
}

export const limpiarEstadoMaterial = () => _estadoCache.clear();
