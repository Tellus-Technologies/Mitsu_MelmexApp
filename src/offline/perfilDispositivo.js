// src/offline/perfilDispositivo.js
// Perfil del teléfono (RAM, espacio libre, versión de Android) para que la app se adapte:
// en teléfonos viejos o con poca memoria baja el ritmo (menos descargas a la vez, envíos
// en lotes chicos, pausas) y avisa al usuario. También detecta si la app se cerró de golpe
// a medio proceso (falta de memoria) para avisar y revisar lo pendiente.
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Device from "expo-device";
import * as FileSystem from "expo-file-system/legacy";
import { registrar as registrarBitacora, PASO } from "./bitacora";

const GB = 1024 * 1024 * 1024;

export const NIVEL = { NORMAL: "NORMAL", BAJO: "BAJO", CRITICO: "CRITICO" };

// Qué tan rápido trabaja la app según el teléfono
const AJUSTES = {
  NORMAL: { concurrencia: 3, maxDetalles: 140, maxOrdenesComponentes: 40, maxOrdenesPorEnvioFirma: 4, pausaMs: 0 },
  BAJO: { concurrencia: 2, maxDetalles: 80, maxOrdenesComponentes: 20, maxOrdenesPorEnvioFirma: 2, pausaMs: 300 },
  CRITICO: { concurrencia: 1, maxDetalles: 40, maxOrdenesComponentes: 10, maxOrdenesPorEnvioFirma: 1, pausaMs: 800 },
};

let perfil = { nivel: NIVEL.NORMAL, motivos: [], ...AJUSTES.NORMAL, listo: false };

/** Ajustes vigentes (sin await: usa el último perfil calculado; NORMAL si aún no hay) */
export function ajustesDispositivo() {
  return perfil;
}

/** Calcula el perfil del teléfono. Se llama al abrir la app. */
export async function evaluarDispositivo() {
  const motivos = [];
  let nivel = NIVEL.NORMAL;
  const subir = (n) => {
    if (n === NIVEL.CRITICO || (n === NIVEL.BAJO && nivel === NIVEL.NORMAL)) nivel = n;
  };

  const ramGB = Device.totalMemory ? Device.totalMemory / GB : null;
  let libreGB = null;
  try {
    libreGB = (await FileSystem.getFreeDiskStorageAsync()) / GB;
  } catch {}
  const api = Platform.OS === "android" ? Device.platformApiLevel || null : null;

  if (ramGB != null && ramGB < 3) { subir(NIVEL.CRITICO); motivos.push(`RAM de ${ramGB.toFixed(1)} GB`); }
  else if (ramGB != null && ramGB < 4) { subir(NIVEL.BAJO); motivos.push(`RAM de ${ramGB.toFixed(1)} GB`); }

  if (libreGB != null && libreGB < 0.5) { subir(NIVEL.CRITICO); motivos.push(`solo ${Math.round(libreGB * 1024)} MB libres`); }
  else if (libreGB != null && libreGB < 1.5) { subir(NIVEL.BAJO); motivos.push(`${libreGB.toFixed(1)} GB libres`); }

  if (api != null && api < 28) { subir(NIVEL.BAJO); motivos.push(`Android antiguo (API ${api})`); }

  perfil = {
    nivel,
    motivos,
    ramGB: ramGB != null ? Number(ramGB.toFixed(1)) : null,
    libreGB: libreGB != null ? Number(libreGB.toFixed(2)) : null,
    api,
    modelo: Device.modelName || null,
    ...AJUSTES[nivel],
    listo: true,
  };
  console.log("[DISPOSITIVO]", JSON.stringify(perfil));
  if (nivel !== NIVEL.NORMAL) {
    registrarBitacora({ accion: "DISPOSITIVO", paso: PASO.INFO, mensaje: `Teléfono ${nivel}: ${motivos.join(", ")}`, extra: perfil });
  }
  return perfil;
}

/** Texto para avisar al usuario (null si el teléfono está bien) */
export function avisoDispositivo(p = perfil) {
  if (!p || p.nivel === NIVEL.NORMAL) return null;
  const critico = p.nivel === NIVEL.CRITICO;
  return {
    critico,
    titulo: critico ? "Tu teléfono tiene muy poca capacidad" : "Tu teléfono tiene capacidad limitada",
    texto:
      `${p.motivos.join(" · ")}. La app trabajará más despacio para no trabarse. ` +
      "Cierra otras apps (WhatsApp, Facebook, cámara) antes de firmar o finalizar." +
      (p.libreGB != null && p.libreGB < 1.5 ? " Libera espacio borrando fotos o videos que no necesites." : "") +
      " Tu información se guarda en el teléfono antes de enviarse.",
  };
}

/* ===================== Detección de cierre inesperado ===================== */
const KEY_ACTIVIDAD = "@mitsu:actividadEnCurso";

/** Marca el inicio de un proceso pesado (generar PDFs, enviar firmas, finalizar) */
export async function marcarActividad(accion, datos = {}) {
  try {
    await AsyncStorage.setItem(KEY_ACTIVIDAD, JSON.stringify({ accion, datos, ts: Date.now() }));
  } catch {}
}

/** Marca que el proceso terminó (bien o con error controlado) */
export async function terminarActividad() {
  try {
    await AsyncStorage.removeItem(KEY_ACTIVIDAD);
  } catch {}
}

/**
 * Al abrir la app: si quedó una actividad marcada, la app se cerró a medio proceso
 * (falta de memoria, batería, el sistema la mató). Devuelve la actividad para avisar.
 */
export async function revisarCierreInesperado() {
  try {
    const raw = await AsyncStorage.getItem(KEY_ACTIVIDAD);
    if (!raw) return null;
    await AsyncStorage.removeItem(KEY_ACTIVIDAD);
    const act = JSON.parse(raw);
    registrarBitacora({
      accion: "APP",
      paso: PASO.BLOQUEADO,
      mensaje: `La app se cerró inesperadamente durante: ${act?.accion || "?"}`,
      extra: act,
    });
    return act;
  } catch {
    return null;
  }
}

const NOMBRES = {
  FIRMA_ENVIO: "el envío de órdenes firmadas",
  FINALIZAR_ORDEN: "la finalización de una orden",
  TBM: "el registro del TBM/KY",
};
export const nombreActividad = (a) => NOMBRES[a] || "un proceso";

export const pausa = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
