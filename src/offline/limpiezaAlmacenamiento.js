// src/offline/limpiezaAlmacenamiento.js
// Limpieza automática de lo que la app guarda en el teléfono (caché).
// - Corre como máximo 1 vez al día, al abrir la app.
// - SOLO borra copias de datos que se pueden volver a bajar de SAP.
// - NUNCA borra: colas pendientes (recepciones, préstamos, reprogramaciones,
//   avisos offline, outbox sin enviar), sesión/token ni preferencias.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { cachePruneOlderThan, outboxDeleteSent, getDb } from "./db";
import { getSapQueue, getQueueItemOrderIds } from "./sapQueue";
import { registrar as registrarBitacora, purgarBitacora, PASO } from "./bitacora";

const DIA = 24 * 3600 * 1000;
const KEY_ULTIMA = "@mitsu:limpieza:ultima";

const REGLAS = {
  KV_CACHE_DIAS: 30, // órdenes, operaciones, préstamos, catálogos sin uso en 30 días
  LISTAS_DIAS: 15, // listas de avisos por rango de fechas
  LISTAS_POR_USUARIO: 3, // además, solo los 3 rangos más recientes por usuario
  DETALLE_DIAS: 30, // detalle de cada aviso
  OUTBOX_ENVIADOS_DIAS: 7,
  // Modo "poco espacio": si la caché en AsyncStorage pasa de esto, se limpia más fuerte
  // (Android limita AsyncStorage a ~6 MB por defecto)
  LIMITE_ASYNC_BYTES: 4 * 1024 * 1024,
  DETALLE_DIAS_AGRESIVO: 7,
};

// kv_cache: llaves que son colas/estatus, no caché → nunca se borran
// Nunca se borran: colas y borradores de formularios/cartas (lo que el usuario capturó)
const KV_NO_BORRAR = ["reprog:outbox:", "reprog:statusMap:", "borrador:"];

const P_LISTA = "@mitsu:averias:list:";
const P_DETALLE = "@mitsu:averias:detail:";

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const usuarioDeLista = (k) => k.slice(P_LISTA.length).split(":")[0] || "";


/* =====================================================================
   DATOS POR ORDEN DEL TÉCNICO (borradores, tiempos, TBM, firma pendiente)
   Esas llaves no traen fecha, así que se lleva un índice "visto por primera vez".
   Se borran solo si la orden YA NO está activa en el teléfono (sin detalle en la
   ventana offline, sin nada en la cola SAP, sin PDF por enviar) y se vieron
   hace más de N días.
   ===================================================================== */
const KEY_VISTOS = "@mitsu:limpieza:vistos";
const POR_ORDEN = [
  // [prefijo, días mínimos desde que se vio]
  ["orderStart:", 45],
  ["orderFinish:", 45],
  ["orderElapsed:", 45],
  ["opState:", 45],
  ["tbmky_json_", 45],
  ["tbmky_status_", 45],
  ["tbmky_draft_", 45],
  ["manttoElevadoresDraft:", 45],
  ["inspeccion_anual:", 45],
  ["reporte_emergencia:", 45],
  ["reporte_averia_mantenimiento:", 45],
  ["solicitud_cotizacion:", 45],
  ["solicitud_prestamo_refacciones:", 45],
  ["bitacora_mantenimiento:", 45],
  ["preview_", 15],
  ["cache:componentes:", 15],
  ["pendingSign:", 90], // datos para armar el PDF de firma: se guardan más tiempo
];
const DIAS_RH_MODALIDAD = 60; // rh:modalidad:q4:<nómina>:<yyyy-mm-dd> (una llave por día)

const sinCeros = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

function ordenDeLlave(k) {
  for (const [pref, dias] of POR_ORDEN) {
    if (k.startsWith(pref)) {
      const resto = k.slice(pref.length);
      const orden = sinCeros(resto.split(":")[0]);
      return /^\d{5,}$/.test(orden) ? { orden, dias } : null;
    }
  }
  return null;
}

async function ordenesActivas(keys) {
  const activas = new Set();
  keys
    .filter((k) => k.startsWith("ordenesTecnico:detail:"))
    .forEach((k) => activas.add(sinCeros(k.slice("ordenesTecnico:detail:".length))));
  try {
    const cola = await getSapQueue();
    (Array.isArray(cola) ? cola : []).forEach((it) =>
      getQueueItemOrderIds(it).forEach((id) => activas.add(sinCeros(id))),
    );
  } catch {}
  try {
    const noEnviados = parse(await AsyncStorage.getItem("pendingFailedSignaturePdfs:index")) || [];
    noEnviados.forEach((x) => activas.add(sinCeros(x?.orderId)));
  } catch {}
  // Órdenes con datos de firma pendiente cuyo PDF firmado todavía NO se envía:
  // se conservan siempre, aunque la orden ya no esté en la ventana (no se pierde la firma)
  try {
    const enviados = new Set(
      (parse(await AsyncStorage.getItem("sentSignaturePdfs:index")) || []).map((x) => sinCeros(x?.orderId)),
    );
    keys
      .filter((k) => k.startsWith("pendingSign:"))
      .map((k) => sinCeros(k.slice("pendingSign:".length).split(":")[0]))
      .filter((o) => o && !enviados.has(o))
      .forEach((o) => activas.add(o));
  } catch {}
  return activas;
}

async function limpiarDatosPorOrden({ diasMax = Infinity } = {}) {
  const keys = await AsyncStorage.getAllKeys();
  const activas = await ordenesActivas(keys);
  const vistos = parse(await AsyncStorage.getItem(KEY_VISTOS)) || {};
  const ahora = Date.now();
  const borrar = [];
  const vigentes = {};

  for (const k of keys) {
    const info = ordenDeLlave(k);
    if (!info) continue;
    const primeraVez = Number(vistos[k] || ahora);
    if (!activas.has(info.orden) && ahora - primeraVez > Math.min(info.dias, diasMax) * DIA) {
      borrar.push(k);
    } else {
      vigentes[k] = primeraVez;
    }
  }

  // Llaves diarias de RH (modalidad de jornada)
  const limiteRh = ahora - DIAS_RH_MODALIDAD * DIA;
  keys
    .filter((k) => k.startsWith("rh:modalidad:"))
    .forEach((k) => {
      const m = k.match(/(\d{4}-\d{2}-\d{2})$/);
      if (m && new Date(`${m[1]}T00:00:00`).getTime() < limiteRh) borrar.push(k);
    });

  if (borrar.length) await AsyncStorage.multiRemove(borrar);
  await AsyncStorage.setItem(KEY_VISTOS, JSON.stringify(vigentes));
  return borrar.length;
}

/* Archivos temporales de PDF/impresión en caché (se generan en cada PDF) */
async function limpiarArchivosTemporales() {
  let borrados = 0;
  const base = FileSystem.cacheDirectory;
  if (!base) return 0;
  const limite = Date.now() - 2 * DIA;
  const revisar = async (dir, filtro) => {
    try {
      const nombres = await FileSystem.readDirectoryAsync(dir);
      for (const n of nombres) {
        if (!filtro(n)) continue;
        const uri = `${dir}${n}`;
        const info = await FileSystem.getInfoAsync(uri);
        const mod = Number(info?.modificationTime || 0) * 1000;
        if (info?.exists && !info.isDirectory && mod && mod < limite) {
          await FileSystem.deleteAsync(uri, { idempotent: true });
          borrados += 1;
        }
      }
    } catch {}
  };
  await revisar(base, (n) => n.startsWith("asset_") || n.toLowerCase().endsWith(".pdf"));
  await revisar(`${base}Print/`, (n) => n.toLowerCase().endsWith(".pdf"));
  return borrados;
}

/**
 * RESCATE cuando el teléfono avisa "database or disk is full" (SQLITE_FULL).
 * Borra SOLO copias que se pueden volver a bajar de SAP. Nunca: sesión, colas,
 * parches de estatus, firmas pendientes ni borradores de formularios.
 */
export async function liberarEspacioEmergencia() {
  const res = { asyncStorage: 0, kvCache: false };
  try {
    const keys = await AsyncStorage.getAllKeys();
    const reconstruibles = keys.filter(
      (k) =>
        k.startsWith("ordenesTecnico:detail:") ||
        k.startsWith("orderComponents:") ||
        k.startsWith("cache:componentes:") ||
        k.startsWith("@mitsu:averias:") ||
        k.startsWith("recepciones:envios:") ||
        k.startsWith("preview_"),
    );
    if (reconstruibles.length) {
      await AsyncStorage.multiRemove(reconstruibles);
      res.asyncStorage = reconstruibles.length;
    }
  } catch (e) {
    res.asyncError = e?.message || String(e);
  }
  try {
    const db = getDb();
    const notLike = KV_NO_BORRAR.map(() => " AND key NOT LIKE ?").join("");
    await db.runAsync(`DELETE FROM kv_cache WHERE 1=1${notLike};`, KV_NO_BORRAR.map((p) => `${p}%`));
    await db.execAsync("VACUUM;");
    res.kvCache = true;
  } catch (e) {
    res.kvError = e?.message || String(e);
  }
  try {
    await limpiarArchivosTemporales();
  } catch {}
  console.log("[STORAGE][RESCATE]", JSON.stringify(res));
  registrarBitacora({ accion: "ALMACENAMIENTO", paso: PASO.INFO, mensaje: "Rescate por almacenamiento lleno", extra: res });
  return res;
}

/* =====================================================================
   MODO AHORRO (poco espacio en el teléfono)
   Se activa si quedan menos de 1 GB libres o si una escritura falla por espacio.
   Borra SOLO lo que ya no se necesita; nada de lo que el técnico tiene por enviar.
   ===================================================================== */
const ESPACIO_MINIMO_BYTES = 1024 * 1024 * 1024; // 1 GB
const KEY_ULTIMO_AHORRO = "@mitsu:limpieza:ultimoAhorro";

/** Detalles (y materiales) de órdenes ya cerradas: finalizada, c/pendientes, carta no mantto */
async function limpiarOrdenesCerradas() {
  const keys = await AsyncStorage.getAllKeys();
  const detalles = keys.filter((k) => k.startsWith("ordenesTecnico:detail:"));
  const activas = await ordenesActivas([]); // cola SAP y PDFs sin enviar
  const borrar = [];
  for (let i = 0; i < detalles.length; i += 40) {
    const pares = await AsyncStorage.multiGet(detalles.slice(i, i + 40));
    pares.forEach(([k, v]) => {
      const d = parse(v)?.data || {};
      const raw = String(d?.estatus_code ?? "").trim();
      const est = /^\d+$/.test(raw) ? raw.padStart(4, "0") : raw;
      const orden = sinCeros(k.slice("ordenesTecnico:detail:".length));
      if ((d?.isFinal === true || ["0300", "0500", "0600"].includes(est)) && !activas.has(orden)) {
        borrar.push(k);
        keys
          .filter((x) => x.startsWith(`orderComponents:${k.slice("ordenesTecnico:detail:".length)}:`))
          .forEach((x) => borrar.push(x));
      }
    });
  }
  if (borrar.length) await AsyncStorage.multiRemove(borrar);
  return borrar.length;
}

/** PDFs de firma YA ENVIADOS con más de N días (los NO enviados nunca se tocan) */
async function podarPdfsEnviados(dias) {
  const KEY = "sentSignaturePdfs:index";
  const items = parse(await AsyncStorage.getItem(KEY)) || [];
  const limite = Date.now() - dias * DIA;
  const quedan = [];
  let borrados = 0;
  for (const it of items) {
    if (new Date(it?.createdAt || 0).getTime() >= limite) quedan.push(it);
    else {
      if (it?.uri) await FileSystem.deleteAsync(it.uri, { idempotent: true }).catch(() => {});
      borrados += 1;
    }
  }
  if (borrados) await AsyncStorage.setItem(KEY, JSON.stringify(quedan));
  return borrados;
}

export async function modoAhorro(motivo = "") {
  const res = { motivo };
  const paso = async (nombre, fn) => {
    try {
      res[nombre] = await fn();
    } catch (e) {
      res[`${nombre}Error`] = e?.message || String(e);
    }
  };
  await paso("ordenesCerradas", limpiarOrdenesCerradas);
  await paso("porOrden", () => limpiarDatosPorOrden({ diasMax: 15 }));
  await paso("pdfsEnviados", () => podarPdfsEnviados(7));
  await paso("cacheSupervisor", () => limpiarAsyncStorage({ agresivo: true }));
  await paso("kvCache", () => cachePruneOlderThan(7 * DIA, KV_NO_BORRAR));
  await paso("bitacora", () => purgarBitacora(30));
  await paso("temporales", limpiarArchivosTemporales);
  await paso("vacuum", async () => {
    await getDb().execAsync("VACUUM;");
    return true;
  });
  try {
    await AsyncStorage.setItem(KEY_ULTIMO_AHORRO, String(Date.now()));
  } catch {}
  console.log("[STORAGE][AHORRO]", JSON.stringify(res));
  registrarBitacora({ accion: "ALMACENAMIENTO", paso: PASO.INFO, mensaje: "Modo ahorro de espacio", extra: res });
  return res;
}

/**
 * Revisa el espacio libre del teléfono (al abrir la app). Si queda poco, activa el
 * modo ahorro (máximo cada 6 h). Nunca lanza error.
 */
export async function revisarEspacioDisponible() {
  try {
    const libre = await FileSystem.getFreeDiskStorageAsync();
    const info = { libreMB: Math.round(libre / 1024 / 1024) };
    if (libre > 0 && libre < ESPACIO_MINIMO_BYTES) {
      const ultimo = Number((await AsyncStorage.getItem(KEY_ULTIMO_AHORRO)) || 0);
      if (Date.now() - ultimo > 6 * 3600 * 1000) {
        info.ahorro = await modoAhorro(`poco espacio: ${info.libreMB} MB libres`);
      }
      info.pocoEspacio = true;
    }
    console.log("[STORAGE][ESPACIO]", JSON.stringify({ libreMB: info.libreMB, pocoEspacio: !!info.pocoEspacio }));
    return info;
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

async function limpiarAsyncStorage({ agresivo = false } = {}) {
  const keys = await AsyncStorage.getAllKeys();
  const candidatas = keys.filter((k) => k.startsWith(P_LISTA) || k.startsWith(P_DETALLE));
  if (!candidatas.length) return { borradas: 0, bytes: 0 };

  const pares = await AsyncStorage.multiGet(candidatas);
  const ahora = Date.now();
  let bytes = 0;
  const borrar = new Set();
  const listasPorUsuario = {};

  for (const [k, v] of pares) {
    bytes += (k.length + (v ? v.length : 0)) * 2;
    const savedAt = Number(parse(v)?.savedAt || 0);
    const edadDias = savedAt ? (ahora - savedAt) / DIA : Infinity;

    if (k.startsWith(P_DETALLE)) {
      const lim = agresivo ? REGLAS.DETALLE_DIAS_AGRESIVO : REGLAS.DETALLE_DIAS;
      if (edadDias > lim) borrar.add(k);
    } else {
      if (edadDias > REGLAS.LISTAS_DIAS) borrar.add(k);
      const u = usuarioDeLista(k);
      (listasPorUsuario[u] = listasPorUsuario[u] || []).push({ k, savedAt });
    }
  }

  // Solo los N rangos más recientes por usuario (1 si hay poco espacio)
  const maxListas = agresivo ? 1 : REGLAS.LISTAS_POR_USUARIO;
  Object.values(listasPorUsuario).forEach((arr) => {
    arr
      .sort((a, b) => b.savedAt - a.savedAt)
      .slice(maxListas)
      .forEach((x) => borrar.add(x.k));
  });

  if (borrar.size) await AsyncStorage.multiRemove([...borrar]);
  return { borradas: borrar.size, bytes };
}

/**
 * Ejecuta la limpieza si no se ha corrido hoy. `force` la corre siempre.
 * Nunca lanza error (si algo falla, la app sigue normal).
 */
export async function limpiarAlmacenamiento({ force = false } = {}) {
  try {
    if (!force) {
      const ultima = Number((await AsyncStorage.getItem(KEY_ULTIMA)) || 0);
      if (Date.now() - ultima < DIA) return { omitida: true };
    }

    const res = {};
    try {
      res.kvCache = await cachePruneOlderThan(REGLAS.KV_CACHE_DIAS * DIA, KV_NO_BORRAR);
    } catch (e) {
      res.kvCacheError = e?.message || String(e);
    }
    try {
      await outboxDeleteSent(REGLAS.OUTBOX_ENVIADOS_DIAS * DIA);
    } catch {}

    try {
      res.porOrden = await limpiarDatosPorOrden();
    } catch (e) {
      res.porOrdenError = e?.message || String(e);
    }
    try {
      res.temporales = await limpiarArchivosTemporales();
    } catch {}

    let a = await limpiarAsyncStorage();
    // Si después de limpiar normal sigue pesado → limpieza fuerte
    if (a.bytes > REGLAS.LIMITE_ASYNC_BYTES) {
      const b = await limpiarAsyncStorage({ agresivo: true });
      a = { borradas: a.borradas + b.borradas, bytes: a.bytes, agresivo: true };
    }
    res.asyncStorage = a;

    try {
      res.bitacoraPurgada = await purgarBitacora();
    } catch {}

    await AsyncStorage.setItem(KEY_ULTIMA, String(Date.now()));
    registrarBitacora({ accion: "ALMACENAMIENTO", paso: PASO.INFO, mensaje: "Limpieza diaria", extra: res });
    console.log("[STORAGE][LIMPIEZA]", JSON.stringify(res));
    return res;
  } catch (e) {
    console.log("[STORAGE][LIMPIEZA] error:", e?.message || e);
    return { error: true };
  }
}

// Compatibilidad: estas funciones viven en rescateEspacio.js
export { esAlmacenamientoLleno, conRescateDeEspacio } from "./rescateEspacio";
