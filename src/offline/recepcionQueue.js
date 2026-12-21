// src/offline/recepcionQueue.js
// Recepción de material "guardar primero, enviar después" (mismo modelo que ordenCreacionQueue).
// Una recepción por posición de envío. Si no hay red se queda en cola y se reintenta sola.
// Antes de reenviar SIEMPRE se pregunta a SAP si ya quedó, para no duplicar el 101.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { conRescateDeEspacio } from "./rescateEspacio";
import { registrar as registrarBitacora, PASO } from "./bitacora";
import NetInfo from "@react-native-community/netinfo";
import { AppState } from "react-native";
import { useEffect, useState } from "react";
import api from "../services/api";
import {
  URL_RECEPCION,
  armarPayloadRecepcion,
  verificarRecepcion,
  recepcionActualPosicion,
  invalidarEstadoOrden,
  mensajeSap,
} from "../services/recepcionesSupervisor";
import { crearLatido } from "./latido";

const KEY = "recepcionQueue:v1";
let usuario = "";
const clave = () => `${KEY}:${usuario}`;

const POST_TIMEOUT_MS = 90000;
const MARGEN_SIN_CONFIRMAR_MS = 10 * 60 * 1000;
const MIN_VERIFICACIONES = 3;
const BACKOFF_MS = [5000, 15000, 30000, 60000, 120000, 300000];
const HEARTBEAT_MS = 30000;

export const ESTADO_REC = {
  PENDIENTE: "PENDIENTE", // guardada en el teléfono, aún no enviada
  ENVIANDO: "ENVIANDO", // POST en curso
  CONFIRMANDO: "CONFIRMANDO", // sin respuesta: se pregunta a SAP, NO se reenvía
  RECIBIDA: "RECIBIDA", // SAP la registró
  ERROR: "ERROR", // SAP (o la API) la rechazó: decisión del usuario
  SIN_CONFIRMAR: "SIN_CONFIRMAR", // pasó el margen sin saber: decisión manual
};

export const ACTIVOS = [ESTADO_REC.PENDIENTE, ESTADO_REC.ENVIANDO, ESTADO_REC.CONFIRMANDO];

export const TEXTO_REC = {
  PENDIENTE: "En cola · se enviará al haber conexión",
  ENVIANDO: "Enviando a SAP…",
  CONFIRMANDO: "Verificando con SAP…",
  RECIBIDA: "Recibido en SAP",
  ERROR: "No se pudo registrar",
  SIN_CONFIRMAR: "Sin confirmar",
};

/* ---------- almacenamiento con acceso serializado ---------- */
let cache = null;
const listeners = new Set();
let chain = Promise.resolve();

export function usarUsuarioRecepcion(correo) {
  const nuevo = String(correo || "").trim().toLowerCase();
  if (nuevo === usuario) return;
  usuario = nuevo;
  cache = null;
  return leer().then((m) => notificar(m));
}

function notificar(m) {
  const snap = { ...m };
  listeners.forEach((l) => {
    try {
      l(snap);
    } catch {}
  });
}

async function leer() {
  if (cache) return cache;
  try {
    if (!usuario) {
      cache = {};
      return cache;
    }
    const raw = await AsyncStorage.getItem(clave());
    cache = raw ? JSON.parse(raw) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function mutar(fn) {
  const run = chain.then(async () => {
    const k = usuario ? clave() : null;
    const m = await leer();
    const res = await fn(m);
    try {
      if (k) await conRescateDeEspacio(() => AsyncStorage.setItem(k, JSON.stringify(m)), "colaRecepciones");
    } catch {}
    notificar(m);
    return res;
  });
  chain = run.catch(() => {});
  return run;
}

const parchear = (id, cambios) =>
  mutar((m) => {
    if (!m[id]) return null;
    m[id] = { ...m[id], ...cambios, actualizadoEn: Date.now() };
    if (cambios?.estado) bitacoraCola(m[id], cambios);
    return m[id];
  });

// Bitácora: cada cambio de estado de la cola queda registrado (caja negra)
function bitacoraCola(it, cambios = {}) {
  const pasoPorEstado = {
    PENDIENTE: PASO.ENCOLADO,
    ENVIANDO: PASO.ENVIANDO,
    CONFIRMANDO: PASO.VERIFICANDO,
    HECHO: PASO.VERIFICADO,
    ERROR: PASO.SAP_ERROR,
    SIN_CONFIRMAR: PASO.BLOQUEADO,
  };
  registrarBitacora({
    accion: "RECEPCION",
    paso: pasoPorEstado[it?.estado] || it?.estado,
    orden: it?.orden || it?.aviso || it?.avisoId || null,
    ref: it?.id,
    mensaje: cambios?.error || (cambios?.documento ? `Documento ${cambios.documento}` : null),
    extra: { estado: it?.estado, intentos: it?.intentos, accion: it?.accion },
  });
}

export async function leerRecepciones() {
  return { ...(await leer()) };
}

export function useRecepciones() {
  const [mapa, setMapa] = useState({});
  useEffect(() => {
    let vivo = true;
    leerRecepciones().then((m) => vivo && setMapa(m));
    const l = (m) => vivo && setMapa(m);
    listeners.add(l);
    return () => {
      vivo = false;
      listeners.delete(l);
    };
  }, []);
  return mapa;
}

/* ---------- acciones ---------- */
// Una posición admite una sola recepción en curso. Si ya hay una (activa o recibida), no se duplica.
export function encolarRecepcion({ item, cantidad, recibidoPor, observaciones }) {
  const id = String(item?.key || "").trim();
  if (!usuario) return Promise.resolve({ ok: false, item: { estado: "SIN_USUARIO" } });
  return mutar((m) => {
    const prev = m[id];
    if (prev && prev.estado !== ESTADO_REC.ERROR) return { ok: false, item: prev };
    const ahora = Date.now();
    m[id] = {
      id,
      payload: armarPayloadRecepcion({ item, cantidad, recibidoPor, observaciones }),
      // datos para verificar y para mostrar
      orden: item.orden,
      rsnum: item.rsnum,
      rspos: item.rspos,
      entrega: item.entrega,
      envioId: item.entrega || `STO-${item.ebeln}`,
      descripcion: item.descripcion,
      uom: item.uom,
      cantidad: Number(cantidad),
      recibidoAntes: Number(item.recibido) || 0,
      estado: ESTADO_REC.PENDIENTE,
      creadoEn: prev?.creadoEn || ahora,
      actualizadoEn: ahora,
      intentos: prev?.intentos || 0,
      verificaciones: 0,
      error: null,
      documento: null,
    };
    bitacoraCola(m[id]);
    return { ok: true, item: m[id] };
  });
}

export const reenviarRecepcion = (id) =>
  parchear(id, { estado: ESTADO_REC.PENDIENTE, error: null });

export const reintentarVerificacionRecepcion = (id) =>
  parchear(id, { estado: ESTADO_REC.CONFIRMANDO, verificaciones: 0, enviadoEn: Date.now() });

export const descartarRecepcion = (id) =>
  mutar((m) => {
    const it = m[id];
    if (it && [ESTADO_REC.ERROR, ESTADO_REC.RECIBIDA, ESTADO_REC.SIN_CONFIRMAR].includes(it.estado)) {
      delete m[id];
    }
  });

// Las RECIBIDAS de más de 1 día ya no se necesitan (SAP ya las refleja)
export const limpiarRecibidas = () =>
  mutar((m) => {
    const limite = Date.now() - 24 * 60 * 60 * 1000;
    Object.keys(m).forEach((k) => {
      if (m[k].estado === ESTADO_REC.RECIBIDA && (m[k].actualizadoEn || 0) < limite) delete m[k];
    });
  });

/* ---------- procesamiento: una sola pasada a la vez ---------- */
let corriendo = null;
let repetir = false;
let timer = null;

export function procesarRecepciones() {
  if (corriendo) {
    repetir = true;
    return corriendo;
  }
  corriendo = (async () => {
    try {
      do {
        repetir = false;
        await pasada();
      } while (repetir);
    } finally {
      corriendo = null;
      programarVerificacion();
      latidoRecepcion.despertar();
    }
  })();
  return corriendo;
}

async function hayRed(hayPendientes) {
  const net = await NetInfo.fetch();
  if (net?.isConnected && net?.isInternetReachable !== false) return true;
  // NetInfo puede atorarse (sobre todo en simulador): se prueba el servidor de verdad
  if (!hayPendientes) return false;
  try {
    await api.get("/health", { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function pasada() {
  if (!usuario) return;
  const activos = Object.values(await leerRecepciones()).filter((i) => ACTIVOS.includes(i.estado));
  if (!activos.length) return;
  if (!(await hayRed(true))) return;

  for (const id of Object.keys(await leerRecepciones())) {
    try {
      let it = (await leerRecepciones())[id];
      if (!it) continue;
      // La app se cerró a mitad del envío: no se sabe si SAP la registró.
      if (it.estado === ESTADO_REC.ENVIANDO) it = await parchear(id, { estado: ESTADO_REC.CONFIRMANDO });
      if (it.estado === ESTADO_REC.PENDIENTE) await enviar(it);
      else if (it.estado === ESTADO_REC.CONFIRMANDO) await confirmar(it);
    } catch (e) {
      console.log("[RECEPCION QUEUE] Error:", e?.message || e);
    }
  }
}

async function marcarRecibida(it, documento) {
  invalidarEstadoOrden(it.orden);
  globalThis.__RECEPCION_HECHA__ = true;
  return parchear(it.id, { estado: ESTADO_REC.RECIBIDA, documento: documento || null, error: null });
}

async function enviar(it) {
  // Validar antes de actuar (también en el PRIMER envío): cuánto lleva recepcionado
  // esa posición en SAP ahora mismo.
  //  - Ya está completa (este teléfono en un intento anterior u otra persona): no se
  //    manda otra entrada de mercancía.
  //  - Alguien recepcionó una parte mientras tanto: no se envía; se pide revisar.
  //  - Sin señal para preguntar: no se envía, se espera.
  try {
    const actual = await recepcionActualPosicion(it);
    const antes = Number(it.recibidoAntes) || 0;
    const cant = Number(it.cantidad) || 0;
    if (actual.qty + 0.0001 >= antes + cant) return marcarRecibida(it, actual.documento);
    if (actual.qty > antes + 0.0001) {
      const otra = +(actual.qty - antes).toFixed(3);
      return parchear(it.id, {
        estado: ESTADO_REC.ERROR,
        error: `Mientras tanto ya se recepcionaron ${otra} de esta posición. Revisa la cantidad pendiente y vuelve a capturar.`,
      });
    }
  } catch (e) {
    if (!e?.response) return;
  }

  await parchear(it.id, { estado: ESTADO_REC.ENVIANDO, enviadoEn: Date.now(), intentos: it.intentos + 1 });
  console.log("[RECEPCION QUEUE] Enviando:", { id: it.id, intento: it.intentos + 1 });

  try {
    const res = await api.post(URL_RECEPCION, it.payload, {
      timeout: POST_TIMEOUT_MS,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    });
    const d = res?.data?.d || res?.data || {};
    return marcarRecibida(it, String(d.DocNo || "").trim());
  } catch (err) {
    const status = err?.response?.status;
    // 4xx = rechazo claro (SAP o la API): no se registró nada
    if (status && status < 500) {
      return parchear(it.id, { estado: ESTADO_REC.ERROR, error: mensajeSap(err) });
    }
    // 500 con mensaje de SAP: no se registró. Se verifica una vez y si no está, ERROR.
    if (status && ![502, 503, 504].includes(status) && err?.response?.data?.error) {
      try {
        const v = await verificarRecepcion(it);
        if (v) return marcarRecibida(it, v.documento);
      } catch {
        return parchear(it.id, { estado: ESTADO_REC.CONFIRMANDO, verificaciones: 0 });
      }
      return parchear(it.id, { estado: ESTADO_REC.ERROR, error: mensajeSap(err) });
    }
    // Timeout, red caída o 502/503/504: SAP pudo haberla registrado. Se pregunta con espera creciente.
    return parchear(it.id, {
      estado: ESTADO_REC.CONFIRMANDO,
      verificaciones: 0,
      proximaVerificacion: Date.now() + BACKOFF_MS[1],
    });
  }
}

async function confirmar(it) {
  if (it.proximaVerificacion && Date.now() < it.proximaVerificacion) return;
  let v = null;
  try {
    v = await verificarRecepcion(it);
  } catch {
    return; // sin red: no cuenta como verificación
  }
  if (v) return marcarRecibida(it, v.documento);

  const n = (it.verificaciones || 0) + 1;
  const vencido = Date.now() - (it.enviadoEn || it.creadoEn) > MARGEN_SIN_CONFIRMAR_MS;
  return parchear(it.id, {
    verificaciones: n,
    proximaVerificacion: Date.now() + BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)],
    estado: vencido && n >= MIN_VERIFICACIONES ? ESTADO_REC.SIN_CONFIRMAR : ESTADO_REC.CONFIRMANDO,
  });
}

async function programarVerificacion() {
  clearTimeout(timer);
  const pendientes = Object.values(await leerRecepciones()).filter(
    (i) => i.estado === ESTADO_REC.CONFIRMANDO
  );
  if (!pendientes.length) return;
  const n = Math.max(...pendientes.map((i) => i.verificaciones || 0));
  timer = setTimeout(() => procesarRecepciones(), BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)]);
}

const latidoRecepcion = crearLatido({
  nombre: "recepciones",
  ms: HEARTBEAT_MS,
  hayPendientes: async () =>
    Object.values(await leerRecepciones()).some((i) => ACTIVOS.includes(i.estado)),
  procesar: () => procesarRecepciones(),
});

/* ---------- disparadores automáticos ---------- */
let auto = false;
export function iniciarAutoProcesoRecepcion() {
  if (auto) return;
  auto = true;
  AppState.addEventListener("change", (st) => {
    if (st === "active") procesarRecepciones();
  });
  NetInfo.addEventListener((st) => {
    if (st?.isConnected && st?.isInternetReachable !== false) procesarRecepciones();
  });
  // Latido inteligente: sólo late mientras haya recepciones pendientes
  latidoRecepcion.despertar();
  limpiarRecibidas();
  procesarRecepciones();
}
