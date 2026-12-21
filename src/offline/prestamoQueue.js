// src/offline/prestamoQueue.js
// Acciones de préstamo "guardar primero, enviar después" (mismo modelo que la recepción):
//   PRESTAMO      -> pedir la refacción en préstamo (crea el ZB)
//   ERA_CAUSA     -> la pieza era la causa y se queda
//   NO_ERA_CAUSA  -> no era la causa: se devuelve (crea el Retiro)
// Sin red se queda en cola y se reintenta sola. Antes de reenviar SIEMPRE se pregunta a SAP.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { conRescateDeEspacio } from "./rescateEspacio";
import { registrar as registrarBitacora, PASO } from "./bitacora";
import NetInfo from "@react-native-community/netinfo";
import { AppState } from "react-native";
import { useEffect, useState } from "react";
import api from "../services/api";
import {
  URL_PRESTAMO,
  armarPayloadPrestamo,
  verificarAccionPrestamo,
  invalidarPrestamos,
  mensajeSap,
} from "../services/prestamosSupervisor";
import { crearLatido } from "./latido";

const KEY = "prestamoQueue:v1";
let usuario = "";
const clave = () => `${KEY}:${usuario}`;

const POST_TIMEOUT_MS = 90000;
const MARGEN_SIN_CONFIRMAR_MS = 10 * 60 * 1000;
const MIN_VERIFICACIONES = 3;
const BACKOFF_MS = [5000, 15000, 30000, 60000, 120000, 300000];
const HEARTBEAT_MS = 30000;

export const ESTADO_PRE = {
  PENDIENTE: "PENDIENTE",
  ENVIANDO: "ENVIANDO",
  CONFIRMANDO: "CONFIRMANDO",
  HECHO: "HECHO",
  ERROR: "ERROR",
  SIN_CONFIRMAR: "SIN_CONFIRMAR",
};
export const ACTIVOS_PRE = [ESTADO_PRE.PENDIENTE, ESTADO_PRE.ENVIANDO, ESTADO_PRE.CONFIRMANDO];

export const TEXTO_PRE = {
  PENDIENTE: "En cola · se enviará al haber conexión",
  ENVIANDO: "Enviando a SAP…",
  CONFIRMANDO: "Verificando con SAP…",
  HECHO: "Registrado en SAP",
  ERROR: "No se pudo registrar",
  SIN_CONFIRMAR: "Sin confirmar",
};

export const TEXTO_ACCION = {
  PRESTAMO: "Solicitud de préstamo",
  ERA_CAUSA: "Era la causa · se queda",
  NO_ERA_CAUSA: "No era la causa · devolver",
};

/* ---------- almacenamiento con acceso serializado ---------- */
let cache = null;
const listeners = new Set();
let chain = Promise.resolve();

function notificar(m) {
  const snap = { ...m };
  listeners.forEach((l) => {
    try {
      l(snap);
    } catch {}
  });
}

export function usarUsuarioPrestamo(correo) {
  const nuevo = String(correo || "").trim().toLowerCase();
  if (nuevo === usuario) return;
  usuario = nuevo;
  cache = null;
  return leer().then((m) => notificar(m));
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
      if (k) await conRescateDeEspacio(() => AsyncStorage.setItem(k, JSON.stringify(m)), "colaPrestamos");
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
    accion: "PRESTAMO",
    paso: pasoPorEstado[it?.estado] || it?.estado,
    orden: it?.orden || it?.aviso || it?.avisoId || null,
    ref: it?.id,
    mensaje: cambios?.error || (cambios?.documento ? `Documento ${cambios.documento}` : null),
    extra: { estado: it?.estado, intentos: it?.intentos, accion: it?.accion },
  });
}

export async function leerPrestamosCola() {
  return { ...(await leer()) };
}

export function usePrestamosCola() {
  const [mapa, setMapa] = useState({});
  useEffect(() => {
    let vivo = true;
    leerPrestamosCola().then((m) => vivo && setMapa(m));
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
export const idAccion = ({ aviso, accion, loandoc, matnr }) =>
  `${String(aviso).replace(/^0+/, "")}:${accion}:${loandoc || String(matnr || "").toUpperCase()}`;

export function encolarAccionPrestamo({ accion, aviso, matnr, descripcion, qty, loandoc, loanitem, usuario: quien, loandocsAntes }) {
  if (!usuario) return Promise.resolve({ ok: false, item: { estado: "SIN_USUARIO" } });
  const id = idAccion({ aviso, accion, loandoc, matnr });
  return mutar((m) => {
    const prev = m[id];
    // No se duplica mientras esté en curso o sin confirmar
    if (prev && ![ESTADO_PRE.ERROR, ESTADO_PRE.HECHO].includes(prev.estado)) return { ok: false, item: prev };
    const ahora = Date.now();
    m[id] = {
      id,
      accion,
      aviso: String(aviso).replace(/^0+/, ""),
      matnr,
      descripcion,
      qty,
      loandoc: loandoc || "",
      loanitem: loanitem || "",
      loandocsAntes: loandocsAntes || [],
      payload: armarPayloadPrestamo({ accion, aviso, matnr, qty, loandoc, loanitem, usuario: quien }),
      estado: ESTADO_PRE.PENDIENTE,
      creadoEn: ahora,
      actualizadoEn: ahora,
      intentos: 0,
      verificaciones: 0,
      error: null,
      documento: null,
    };
    bitacoraCola(m[id]);
    return { ok: true, item: m[id] };
  });
}

export const reenviarAccionPrestamo = (id) => parchear(id, { estado: ESTADO_PRE.PENDIENTE, error: null });
export const reintentarVerificacionPrestamo = (id) =>
  parchear(id, { estado: ESTADO_PRE.CONFIRMANDO, verificaciones: 0, enviadoEn: Date.now() });
export const descartarAccionPrestamo = (id) =>
  mutar((m) => {
    const it = m[id];
    if (it && [ESTADO_PRE.ERROR, ESTADO_PRE.HECHO, ESTADO_PRE.SIN_CONFIRMAR].includes(it.estado)) delete m[id];
  });

// Las HECHAS de más de 1 día ya no se necesitan (SAP ya las refleja)
const limpiarHechas = () =>
  mutar((m) => {
    const limite = Date.now() - 24 * 60 * 60 * 1000;
    Object.keys(m).forEach((k) => {
      if (m[k].estado === ESTADO_PRE.HECHO && (m[k].actualizadoEn || 0) < limite) delete m[k];
    });
  });

/* ---------- procesamiento: una pasada a la vez ---------- */
let corriendo = null;
let repetir = false;
let timer = null;

export function procesarPrestamos() {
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
      latidoPrestamo.despertar();
    }
  })();
  return corriendo;
}

async function hayRed() {
  const net = await NetInfo.fetch();
  if (net?.isConnected && net?.isInternetReachable !== false) return true;
  try {
    await api.get("/health", { timeout: 5000 }); // NetInfo puede atorarse en simulador
    return true;
  } catch {
    return false;
  }
}

async function pasada() {
  if (!usuario) return;
  const activos = Object.values(await leerPrestamosCola()).filter((i) => ACTIVOS_PRE.includes(i.estado));
  if (!activos.length) return;
  if (!(await hayRed())) return;

  for (const id of Object.keys(await leerPrestamosCola())) {
    try {
      let it = (await leerPrestamosCola())[id];
      if (!it) continue;
      if (it.estado === ESTADO_PRE.ENVIANDO) it = await parchear(id, { estado: ESTADO_PRE.CONFIRMANDO });
      if (it.estado === ESTADO_PRE.PENDIENTE) await enviar(it);
      else if (it.estado === ESTADO_PRE.CONFIRMANDO) await confirmar(it);
    } catch (e) {
      console.log("[PRESTAMO QUEUE] Error:", e?.message || e);
    }
  }
}

async function marcarHecho(it, documento) {
  await invalidarPrestamos(it.aviso);
  globalThis.__PRESTAMO_HECHO__ = true;
  return parchear(it.id, { estado: ESTADO_PRE.HECHO, documento: documento || null, error: null });
}

async function enviar(it) {
  if (it.intentos > 0) {
    try {
      const v = await verificarAccionPrestamo(it);
      if (v) return marcarHecho(it, v.documento);
    } catch {
      return;
    }
  }

  await parchear(it.id, { estado: ESTADO_PRE.ENVIANDO, enviadoEn: Date.now(), intentos: it.intentos + 1 });
  console.log("[PRESTAMO QUEUE] Enviando:", { id: it.id, intento: it.intentos + 1 });
  console.log("[PRESTAMO QUEUE] Payload:", JSON.stringify(it.payload));

  try {
    const res = await api.post(URL_PRESTAMO, it.payload, {
      timeout: POST_TIMEOUT_MS,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    });
    const d = res?.data?.d || res?.data || {};
    const documento = String(d.Loandoc && it.accion === "PRESTAMO" ? d.Loandoc : d.Docno || "").trim();
    return marcarHecho(it, documento);
  } catch (err) {
    const status = err?.response?.status;
    // 4xx = rechazo claro: no se hizo nada en SAP
    if (status && status < 500) {
      return parchear(it.id, { estado: ESTADO_PRE.ERROR, error: mensajeSap(err) });
    }
    // 500 con mensaje de SAP (error en el backend): no se creó nada.
    // Se verifica UNA vez y, si no está, queda en ERROR (sin reintentos automáticos).
    if (respuestaSapConError(err)) {
      try {
        const v = await verificarAccionPrestamo(it);
        if (v) return marcarHecho(it, v.documento);
      } catch {
        return parchear(it.id, { estado: ESTADO_PRE.CONFIRMANDO, verificaciones: 0 });
      }
      return parchear(it.id, { estado: ESTADO_PRE.ERROR, error: mensajeSap(err) });
    }
    // Timeout, red caída, 502/503/504: SAP pudo haberlo hecho. Se pregunta con espera creciente.
    return parchear(it.id, {
      estado: ESTADO_PRE.CONFIRMANDO,
      verificaciones: 0,
      proximaVerificacion: Date.now() + BACKOFF_MS[1],
    });
  }
}

// SAP contestó (500) con su propio mensaje de error: la operación no se completó
function respuestaSapConError(err) {
  const status = err?.response?.status;
  if (!status || [502, 503, 504].includes(status)) return false;
  return !!err?.response?.data?.error;
}

async function confirmar(it) {
  if (it.proximaVerificacion && Date.now() < it.proximaVerificacion) return;
  let v = null;
  try {
    v = await verificarAccionPrestamo(it);
  } catch {
    return;
  }
  if (v) return marcarHecho(it, v.documento);

  const n = (it.verificaciones || 0) + 1;
  const vencido = Date.now() - (it.enviadoEn || it.creadoEn) > MARGEN_SIN_CONFIRMAR_MS;
  return parchear(it.id, {
    verificaciones: n,
    proximaVerificacion: Date.now() + BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)],
    estado: vencido && n >= MIN_VERIFICACIONES ? ESTADO_PRE.SIN_CONFIRMAR : ESTADO_PRE.CONFIRMANDO,
  });
}

async function programarVerificacion() {
  clearTimeout(timer);
  const pendientes = Object.values(await leerPrestamosCola()).filter((i) => i.estado === ESTADO_PRE.CONFIRMANDO);
  if (!pendientes.length) return;
  const n = Math.max(...pendientes.map((i) => i.verificaciones || 0));
  timer = setTimeout(() => procesarPrestamos(), BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)]);
}

// Latido inteligente: sólo late mientras haya préstamos pendientes
const latidoPrestamo = crearLatido({
  nombre: "prestamos",
  ms: HEARTBEAT_MS,
  hayPendientes: async () =>
    Object.values(await leerPrestamosCola()).some((i) => ACTIVOS_PRE.includes(i.estado)),
  procesar: () => procesarPrestamos(),
});

let auto = false;
export function iniciarAutoProcesoPrestamo() {
  if (auto) return;
  auto = true;
  AppState.addEventListener("change", (st) => {
    if (st === "active") procesarPrestamos();
  });
  NetInfo.addEventListener((st) => {
    if (st?.isConnected && st?.isInternetReachable !== false) procesarPrestamos();
  });
  latidoPrestamo.despertar();
  limpiarHechas();
  procesarPrestamos();
}
