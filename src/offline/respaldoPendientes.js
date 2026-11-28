// src/offline/respaldoPendientes.js
// Protección de lo que NO se ha enviado a SAP frente a actualizaciones de la app.
//
// REGLA PARA EL EQUIPO: las llaves de CLAVES_PROTEGIDAS guardan trabajo del usuario
// pendiente de enviar. NUNCA renombrarlas, cambiar su formato ni borrarlas en una
// versión nueva sin una migración que copie lo viejo a lo nuevo. Si se cambia la llave
// de una cola (p. ej. sapQueue:v3 -> v4), la versión nueva debe leer también la vieja.
//
// Qué hace:
//  - Detecta cuando la app se actualizó (versión/build distintos al último arranque).
//  - Antes de que el código nuevo procese nada, guarda una COPIA de todo lo pendiente
//    en Documents/respaldos/ (se conservan las 5 más recientes) y deja constancia en
//    la bitácora con cuántos pendientes había.
//  - También hace una copia diaria.
//  - El respaldo es para soporte/recuperación manual: NO se restaura solo (para no
//    duplicar envíos que sí llegaron a SAP).
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as Application from "expo-application";
import { registrar as registrarBitacora, PASO } from "./bitacora";

export const CLAVES_PROTEGIDAS = [
  "sapQueue:v3", // cola SAP del técnico (check-in, TBM, notificación, PDFs, firma, aviso)
  "sapQueue:statusAck:v1",
  "pendingFailedSignaturePdfs:index", // PDFs de firma NO enviados
  "sentSignaturePdfs:index",
];
export const PREFIJOS_PROTEGIDOS = [
  "recepcionQueue:", // colas del supervisor
  "prestamoQueue:",
  "ordenCreacion",
  "ordenesTecnico:statusPatch:", // estatus cambiados en el teléfono
  "pendingSign:", // datos para armar el PDF de firma
  "tbmky_", // TBM/KY
  "orderStart:",
  "orderFinish:",
  "orderElapsed:",
  "opState:",
  "manttoElevadoresDraft:",
  "@mitsu:avisoAveria:", // avisos capturados sin internet
  "reprog:outbox:",
];

const KEY_VERSION = "@mitsu:ultimaVersionApp";
const KEY_ULTIMO_RESPALDO = "@mitsu:ultimoRespaldo";
const DIR = () => `${FileSystem.documentDirectory}respaldos/`;
const MAX_RESPALDOS = 5;

const esProtegida = (k) => CLAVES_PROTEGIDAS.includes(k) || PREFIJOS_PROTEGIDOS.some((p) => k.startsWith(p));

async function contarPendientes(pares) {
  const r = { colaSap: 0, pdfsNoEnviados: 0, colasSupervisor: 0, llaves: pares.length };
  for (const [k, v] of pares) {
    try {
      const val = JSON.parse(v || "null");
      if (k === "sapQueue:v3" && Array.isArray(val)) r.colaSap = val.length;
      else if (k === "pendingFailedSignaturePdfs:index" && Array.isArray(val)) r.pdfsNoEnviados = val.length;
      else if (/^(recepcionQueue|prestamoQueue|ordenCreacion)/.test(k) && val && typeof val === "object") {
        r.colasSupervisor += Object.values(val).filter((x) => !["HECHO"].includes(x?.estado)).length;
      }
    } catch {}
  }
  return r;
}

export async function respaldarPendientes(motivo = "diario") {
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter(esProtegida);
    const pares = keys.length ? await AsyncStorage.multiGet(keys) : [];
    const conteo = await contarPendientes(pares);
    const dir = DIR();
    if (!(await FileSystem.getInfoAsync(dir)).exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    const version = `${Application.nativeApplicationVersion || "?"}(${Application.nativeBuildVersion || "?"})`;
    const nombre = `pendientes_${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    await FileSystem.writeAsStringAsync(
      `${dir}${nombre}`,
      JSON.stringify({ creado: new Date().toISOString(), motivo, version, conteo, datos: Object.fromEntries(pares) }),
    );
    // Conserva solo los más recientes
    const archivos = (await FileSystem.readDirectoryAsync(dir)).filter((n) => n.startsWith("pendientes_")).sort();
    for (const viejo of archivos.slice(0, Math.max(0, archivos.length - MAX_RESPALDOS))) {
      await FileSystem.deleteAsync(`${dir}${viejo}`, { idempotent: true }).catch(() => {});
    }
    await AsyncStorage.setItem(KEY_ULTIMO_RESPALDO, String(Date.now()));
    return { ok: true, archivo: nombre, conteo };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/**
 * Al abrir la app (ANTES de procesar colas): si cambió la versión, respalda y registra.
 * Si no cambió, respalda una vez al día. Nunca lanza error.
 */
export async function protegerPendientesAlIniciar() {
  try {
    const actual = `${Application.nativeApplicationVersion || "?"}(${Application.nativeBuildVersion || "?"})`;
    const anterior = await AsyncStorage.getItem(KEY_VERSION);
    if (anterior !== actual) {
      const r = await respaldarPendientes(`actualización ${anterior || "(primera vez)"} -> ${actual}`);
      await AsyncStorage.setItem(KEY_VERSION, actual);
      registrarBitacora({
        accion: "APP",
        paso: PASO.INFO,
        mensaje: `App actualizada ${anterior || "(primera vez)"} -> ${actual}. Pendientes conservados: cola SAP ${r?.conteo?.colaSap ?? "?"}, PDFs sin enviar ${r?.conteo?.pdfsNoEnviados ?? "?"}, colas supervisor ${r?.conteo?.colasSupervisor ?? "?"}`,
        extra: r,
      });
      console.log("[RESPALDO] Versión nueva detectada:", anterior, "->", actual, r?.conteo);
      return r;
    }
    const ultimo = Number((await AsyncStorage.getItem(KEY_ULTIMO_RESPALDO)) || 0);
    if (Date.now() - ultimo > 24 * 3600 * 1000) return respaldarPendientes("diario");
    return null;
  } catch {
    return null;
  }
}
