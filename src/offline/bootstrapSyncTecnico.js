// src/offline/bootstrapSyncTecnico.js

import { marcarComponentesVencidos } from "./componentesTecnicoCache";
import { isOnline } from "./net";

import {
  buildOfflineWindow,
  filterOrdenesByWindow,
  saveOrdenesTecnicoList,
  loadOrdenesTecnicoList,
  pruneDetallesNoUsados,
  isCacheFresh,
  ORDENES_CACHE_TTL_MS,
  MAX_DETAIL_CACHE_ITEMS,
  // FMS NUEVO - INICIO
  isOrderInWindow,
  // FMS NUEVO - FIN
} from "./ordenesTecnicoCache";

import {
  getLocalStatusPatch,
  applyStatusPatchToOrdenes,
  reconcileStatusPatchesWithSap,
} from "./ordenesTecnicoLocalPatch";

import { prefetchOrdenesTecnicoDetalles } from "./prefetchOrdenesTecnico";

import api from "../services/api";
// FMS NUEVO - INICIO
import AsyncStorage from "@react-native-async-storage/async-storage";
// FMS NUEVO - FIN

/**
 * Normaliza las propiedades de cada orden.
 *
 * SAP y el backend pueden mandar propiedades con nombres distintos.
 * Esta función crea una estructura consistente.
 */
function normalizeOrdenFromList(row) {
  if (!row) return null;

  const Orderid = String(
    row?.Orderid ||
      row?.OrderId ||
      row?.OrderID ||
      "",
  ).trim();

  if (!Orderid) return null;

  return {
    ...row,

    Orderid,

    order_type:
      row?.order_type ||
      row?.OrderType ||
      row?.OrderTypeTxt ||
      null,

    equipment:
      row?.equipment ||
      row?.Equipment ||
      null,

    plant:
      row?.plant ||
      row?.Plant ||
      null,

    start_date:
      row?.start_date ||
      row?.StartDate ||
      row?.BasicStartDate ||
      null,

    finish_date:
      row?.finish_date ||
      row?.FinishDate ||
      row?.BasicFinDate ||
      null,

    short_text:
      row?.short_text ||
      row?.ShortText ||
      row?.shorttext ||
      null,

    userstatus:
      row?.userstatus ||
      row?.Userstatus ||
      row?.UserStatus ||
      row?.UserSt ||
      null,

    estatus_code:
      row?.estatus_code ||
      row?.EstatusCode ||
      row?.StatusCode ||
      null,

    estatus_label:
      row?.estatus_label ||
      row?.EstatusLabel ||
      row?.StatusText ||
      null,
  };
}

/**
 * Obtiene todos los OrderId válidos de una lista.
 */
function getOrderIds(orders = []) {
  return Array.from(
    new Set(
      (Array.isArray(orders) ? orders : [])
        .map((item) =>
          String(
            item?.Orderid ||
              item?.OrderId ||
              item?.orderid ||
              "",
          ).trim(),
        )
        .filter(Boolean),
    ),
  );
}

function normalizeStatusCode(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";

  const matches = text.match(/(?:^|\D)(0?[1-6]00)(?=\D|$)/g);

  if (matches?.length) {
    const last = matches[matches.length - 1].match(/0?[1-6]00/);
    if (last?.[0]) return last[0].padStart(4, "0");
  }

  const number = Number.parseInt(text, 10);
  return Number.isNaN(number)
    ? text
    : String(number).padStart(4, "0");
}

function getOrderStatusCode(order) {
  return normalizeStatusCode(
    order?.estatus_code ??
      order?.userstatus ??
      order?.Userstatus ??
      order?.UserStatus ??
      order?.UserStText ??
      "",
  );
}

function parseOrderDateMs(order) {
  const value =
    order?.start_date ??
    order?.StartDate ??
    order?.BasicStartDate ??
    null;

  if (!value) return Number.POSITIVE_INFINITY;

  if (typeof value === "string" && value.startsWith("/Date(")) {
    const milliseconds = Number.parseInt(
      value.replace("/Date(", "").replace(")/", ""),
      10,
    );

    return Number.isFinite(milliseconds)
      ? milliseconds
      : Number.POSITIVE_INFINITY;
  }

  const parsed = new Date(value).getTime();

  return Number.isFinite(parsed)
    ? parsed
    : Number.POSITIVE_INFINITY;
}

/**
 * Construye las pistas de estatus que utiliza la precarga para no
 * sobrescribir con un estado anterior el valor efectivo de la lista.
 */
function buildStatusByOrderId(orders = []) {
  return Object.fromEntries(
    (Array.isArray(orders) ? orders : [])
      .map((order) => {
        const orderId = String(
          order?.Orderid ||
            order?.OrderId ||
            order?.orderid ||
            "",
        ).trim();

        if (!orderId) return null;

        return [
          orderId,
          {
            estatus_code: order?.estatus_code ?? null,
            userstatus:
              order?.userstatus ??
              order?.Userstatus ??
              order?.UserStatus ??
              order?.UserStText ??
              null,
            estatus_label: order?.estatus_label ?? null,
            isPendingSignature: order?.isPendingSignature,
            isFinal: order?.isFinal,
            checkin_done: order?.checkin_done,
          },
        ];
      })
      .filter(Boolean),
  );
}

/**
 * Solamente se seleccionan los candidatos cuyos detalles pesados se intentarán precargar.
 *
 * Primero van las ordenes del díay después las fechas más
 * cercanas al día actual priorizando las pendientes de firma
 */
function getDetailPrefetchOrderIds(orders = []) {
  const uniqueOrders = new Map();

  /*
   * Normalizamos HOY a las 00:00.
   *
   * Esto permite comparar solamente el día de la orden
   * y no la hora exacta.
   */
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const todayMs = today.getTime();

  /*
   * Evitamos órdenes duplicadas.
   */
  (Array.isArray(orders) ? orders : []).forEach((order) => {
    const orderId = String(
      order?.Orderid ||
        order?.OrderId ||
        order?.orderid ||
        "",
    ).trim();

    if (orderId && !uniqueOrders.has(orderId)) {
      uniqueOrders.set(orderId, order);
    }
  });

  /*
   * Determina el grupo de prioridad.
   *
   * 0 = órdenes de HOY
   * 1 = órdenes anteriores PENDIENTES DE FIRMA (0400)
   * 2 = demás órdenes anteriores
   * 3 = órdenes posteriores a HOY
   * 4 = órdenes sin fecha válida
   */
  const getPriorityGroup = (order) => {
    const dateMs = parseOrderDateMs(order);

    if (!Number.isFinite(dateMs)) {
      return 4;
    }

    const orderDate = new Date(dateMs);
    orderDate.setHours(0, 0, 0, 0);

    const orderDayMs = orderDate.getTime();
    const statusCode = getOrderStatusCode(order);

    // PRIORIDAD PRINCIPAL:
    // cualquier orden correspondiente al día actual.
    if (orderDayMs === todayMs) {
      return 0;
    }

    // Después de las de hoy:
    // órdenes anteriores pendientes de firma.
    if (
      orderDayMs < todayMs &&
      statusCode === "0400"
    ) {
      return 1;
    }

    // Después:
    // cualquier otra orden anterior.
    if (orderDayMs < todayMs) {
      return 2;
    }

    // Finalmente:
    // órdenes posteriores, que con nuestra ventana
    // serán básicamente las de mañana.
    if (orderDayMs > todayMs) {
      return 3;
    }

    return 4;
  };

  return Array.from(uniqueOrders.entries())
    .sort(([orderIdA, orderA], [orderIdB, orderB]) => {
      const priorityA = getPriorityGroup(orderA);
      const priorityB = getPriorityGroup(orderB);

      /*
       * Primero manda el grupo de prioridad.
       */
      if (priorityA !== priorityB) {
        return priorityA - priorityB;
      }

      const dateA = parseOrderDateMs(orderA);
      const dateB = parseOrderDateMs(orderB);

      /*
       * Dentro de las órdenes anteriores queremos
       * primero las más recientes:
       *
       * ayer
       * hace 2 días
       * hace 3 días
       * ...
       */
      if (
        priorityA === 1 ||
        priorityA === 2
      ) {
        if (dateA !== dateB) {
          return dateB - dateA;
        }
      }

      /*
       * Para las órdenes futuras:
       * primero la fecha más cercana.
       */
      if (priorityA === 3) {
        if (dateA !== dateB) {
          return dateA - dateB;
        }
      }

      /*
       * Si tienen exactamente la misma prioridad
       * y fecha, mantenemos un orden estable.
       */
      return orderIdA.localeCompare(orderIdB);
    })
    .slice(0, MAX_DETAIL_CACHE_ITEMS)
    .map(([orderId]) => orderId);
}

/**
 * Aplica los cambios locales pendientes a una lista.
 *
 * Esto evita que una respuesta atrasada de SAP haga retroceder:
 *
 * 0300 -> 0200
 * 0300 -> 0100
 * 0400 -> 0200
 * 0200 -> 0100
 */
async function applyLocalStatuses(userEmail, orders = []) {
  try {
    const patchMap = await getLocalStatusPatch(userEmail);

    return applyStatusPatchToOrdenes(
      Array.isArray(orders) ? orders : [],
      patchMap,
    );
  } catch (error) {
    console.log(
      "[BOOTSTRAP TECNICO] No se pudieron aplicar parches locales:",
      error?.message || error,
    );

    return Array.isArray(orders) ? orders : [];
  }
}

/**
 * Inicia la precarga de detalles sin detener la carga de la lista.
 *
 * La función de precarga revisa cuáles detalles ya existen y solamente
 * descarga los faltantes o vencidos.
 */
function startDetailsPrefetch({
  orderIds,
  statusByOrderId = {},
  ttlMs,
  reason,
  force = false,
  abiertasFuera = [],
}) {
  if (!Array.isArray(orderIds) || !orderIds.length) {
    return;
  }

  console.log("[BOOTSTRAP TECNICO] Iniciando precarga:", {
    reason,
    total: orderIds.length,
  });

  prefetchOrdenesTecnicoDetalles({
    orderIds,
    statusByOrderId,
    concurrency: 3,
    force,
    ttlMs,
    abiertasFuera,
  })
    .then((result) => {
      console.log(
        "[BOOTSTRAP TECNICO] Resultado precarga:",
        {
          reason,
          ...result,
        },
      );
    })
    .catch((error) => {
      console.log(
        "[BOOTSTRAP TECNICO] Error precargando detalles:",
        {
          reason,
          error: error?.message || error,
        },
      );
    });
}



// FMS NUEVO - INICIO
/* =========================================================================
   FASE 1 ("HOY"): lista del día + detalle completo, guardados ANTES de pedir
   el rango. Si el rango tarda o falla, lo de hoy ya está en disco.
   ========================================================================= */
const TODAY_TTL_MS = 10 * 60 * 1000; // datos de hoy: refresco cada 10 min
const TODAY_LIST_TIMEOUT_MS = 20000;
const TODAY_DETAILS_MAX_WAIT_MS = 45000; // espera máxima del detalle antes del rango
const TODAY_RETRY_MS = 20000; // un único reintento de lo que quede incompleto
const RANGE_LIST_TIMEOUT_MS = 90000;
// SOLO DESARROLLO: simula un rango lento (p. ej. 60000) para probar la fase 1.
const DEBUG_DELAY_RANGE_MS = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const localYmd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

const SYNC_META_KEY = (email) => `ordenesTecnico:syncPhases:${email}`;

async function readSyncMeta(email) {
  try {
    const raw = await AsyncStorage.getItem(SYNC_META_KEY(email));
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function writeSyncMeta(email, patch) {
  try {
    const current = await readSyncMeta(email);
    await AsyncStorage.setItem(
      SYNC_META_KEY(email),
      JSON.stringify({ ...current, ...patch }),
    );
  } catch {}
}

// Para que las pantallas recarguen cuando termina una fase en segundo plano.
const syncListeners = new Set();

export function subscribeBootstrapSync(listener) {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

function emitSync(event) {
  syncListeners.forEach((listener) => {
    try {
      listener(event);
    } catch {}
  });
}

let todayPhasePromise = null; // evita dos fases "hoy" simultáneas

function refreshTodayPhase(email, { force = false, waitDetails = false } = {}) {
  if (todayPhasePromise) return todayPhasePromise;

  const promise = (async () => {
    const t0 = Date.now();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = localYmd(today);

    const meta = await readSyncMeta(email);
    const stale =
      force ||
      meta.todayYmd !== todayStr ||
      !isCacheFresh(meta.todayAt, TODAY_TTL_MS);

        // FMS ELIMINADO - INICIO
    // if (!stale) return { ran: false, ok: false, reason: "fresh" };
    // if (!(await isOnline())) return { ran: false, ok: false, reason: "offline" };
    // FMS ELIMINADO - FIN

    // FMS NUEVO - INICIO
    if (!stale) {
      console.log("[BOOTSTRAP][HOY] Omitida: datos del día vigentes", {
        haceSeg: Math.round((Date.now() - Number(meta.todayAt || 0)) / 1000),
      });
      return { ran: false, ok: false, reason: "fresh" };
    }

    if (!(await isOnline())) {
      console.log("[BOOTSTRAP][HOY] Omitida: sin conexión");
      return { ran: false, ok: false, reason: "offline" };
    }
    // FMS NUEVO - FIN

    try {
      const params = new URLSearchParams({
        start: todayStr,
        end: todayStr,
        mode: "range",
      });

      console.log("[BOOTSTRAP][HOY] Consultando SAP:", { start: todayStr, end: todayStr });

      const response = await api.get(`/api/ordenes/sap/list?${params.toString()}`, {
        timeout: TODAY_LIST_TIMEOUT_MS,
      });

      const normalized = (Array.isArray(response?.data) ? response.data : [])
        .map(normalizeOrdenFromList)
        .filter(Boolean);

      const todayOrders = filterOrdenesByWindow(normalized, today, today);
      const effectiveToday = await reconcileStatusPatchesWithSap(email, todayOrders);

      // Se reemplazan solo las órdenes de hoy; el resto de la lista no se toca.
      const cached = await loadOrdenesTecnicoList(email);
      const cachedList = Array.isArray(cached?.data) ? cached.data : [];
      const todayWindow = { start: today, end: today };
      const keepOthers = cachedList.filter((o) => !isOrderInWindow(o, todayWindow));
      const merged = [...keepOthers, ...effectiveToday];

      // updatedAt NO cambia: el rango sigue contando como "no sincronizado".
      const saved = await saveOrdenesTecnicoList(
        email,
        merged,
        buildOfflineWindow(new Date()),
        Number(cached?.updatedAt) || 0,
      );

      await writeSyncMeta(email, { todayYmd: todayStr, todayAt: Date.now() });

      console.log("[BOOTSTRAP][HOY] Lista del día guardada:", {
        ordenes: effectiveToday.length,
        saved,
        ms: Date.now() - t0,
      });

      // Detalle completo de las órdenes de hoy (frescura de 10 min).
      const ids = getOrderIds(effectiveToday);
      const statusByOrderId = buildStatusByOrderId(effectiveToday);
      let detailsPromise = Promise.resolve(null);

      if (ids.length) {
        detailsPromise = prefetchOrdenesTecnicoDetalles({
          orderIds: ids,
          statusByOrderId,
          concurrency: 3,
          force,
          ttlMs: TODAY_TTL_MS,
        })
          .then((result) => {
            console.log("[BOOTSTRAP][HOY] Detalles del día:", {
              ok: result?.ok,
              fresh: result?.fresh,
              partial: result?.partial,
              fail: result?.fail,
              total: result?.total,
              ms: Date.now() - t0,
            });

            // Un único reintento de lo que haya quedado incompleto.
            if ((result?.partial || 0) + (result?.fail || 0) > 0) {
              setTimeout(() => {
                prefetchOrdenesTecnicoDetalles({
                  orderIds: ids,
                  statusByOrderId,
                  concurrency: 2,
                  force: true,
                  ttlMs: TODAY_TTL_MS,
                }).catch(() => {});
              }, TODAY_RETRY_MS);
            }

            return result;
          })
          .catch((error) => {
            console.log("[BOOTSTRAP][HOY] Error en detalles:", error?.message || error);
            return null;
          });
      }

      if (waitDetails) {
        await Promise.race([detailsPromise, sleep(TODAY_DETAILS_MAX_WAIT_MS)]);
      }

      emitSync({ phase: "today", ok: true });

      return {
        ran: true,
        ok: true,
        data: merged,
        todayOrders: effectiveToday,
        ms: Date.now() - t0,
      };
    } catch (error) {
      console.log(
        "[BOOTSTRAP][HOY] Error consultando SAP:",
        error?.response?.data || error?.message || error,
      );
      return { ran: true, ok: false, reason: "error" };
    }
  })().finally(() => {
    todayPhasePromise = null;
  });

  todayPhasePromise = promise;
  return promise;
}

// Si la fase "hoy" tuvo éxito, sus órdenes mandan sobre las del rango.
function mergeTodayFirst(rangeOrders, todayPhase) {
  if (!todayPhase?.ok || !Array.isArray(todayPhase.todayOrders)) return rangeOrders;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayWindow = { start: today, end: today };

  return [
    ...rangeOrders.filter((o) => !isOrderInWindow(o, todayWindow)),
    ...todayPhase.todayOrders,
  ];
}
// FMS NUEVO - FIN

/**
 * Sincroniza las órdenes del técnico.
 *
 * force=false:
 *   Respeta la caché de una hora para la lista.
 *
 * force=true:
 *   Consulta SAP aunque la lista sea reciente.
 *
 * prefetchDetails=true:
 *   Revisa y precarga los detalles faltantes en segundo plano.
 */
export async function bootstrapPrefetchOrdenesTecnico(
  userEmail,
  {
    force = false,
    prefetchDetails = true,
    ttlMs = ORDENES_CACHE_TTL_MS,
    sinRetraso = false, // interno: la corrida diferida ya esperó su turno
    soloCambios = false, // jalar la lista: consulta SAP ya, pero sólo lo que cambió
  } = {},
) {
  const cleanEmail = String(userEmail || "")
    .trim()
    .toLowerCase();

  if (!cleanEmail) {
    return {
      ok: false,
      reason: "missing_user",
      source: "none",
      data: [],
    };
  }

  /*
   * Primero obtenemos la lista guardada.
   */
  const cached = await loadOrdenesTecnicoList(cleanEmail);

  const hasCachedList =
    cached &&
    Array.isArray(cached.data);

  const rawCachedData = hasCachedList
    ? cached.data
    : [];

  /*
   * Incluso la caché debe combinarse con los parches locales.
   */
  const cachedData = await applyLocalStatuses(
    cleanEmail,
    rawCachedData,
  );

  // Con delta disponible (hoy ya se bajó completa) la lista se revisa cada
  // 10 min en lugar de cada hora: pedir sólo lo que cambió cuesta casi nada.
  const metaPre = await readSyncMeta(cleanEmail);
  const deltaDisponible =
    !force &&
    rawCachedData.length > 0 &&
    !!metaPre?.deltaAncla &&
    metaPre?.fullDia === localYmd(new Date());

  const cachedIsFresh = isCacheFresh(
    cached?.updatedAt,
    deltaDisponible ? LISTA_DELTA_TTL_MS : ttlMs,
  );

  /*
   * Si la lista tiene menos de una hora, no consultamos SAP.
   *
   * Sin embargo, sí revisamos todos los detalles. Esto permite
   * continuar una precarga que haya quedado incompleta.
   */
  // if (!force && hasCachedList && cachedIsFresh) {
  //   console.log(
  //     "[BOOTSTRAP TECNICO] Usando caché vigente:",
  //     {
  //       count: cachedData.length,
  //       updatedAt: cached?.updatedAt,
  //     },
  //   );

  //   const orderIds = getOrderIds(cachedData);
  //   const detailOrderIds = getDetailPrefetchOrderIds(cachedData);
  //   const statusByOrderId = buildStatusByOrderId(cachedData);

  //   if (prefetchDetails) {
  //     startDetailsPrefetch({
  //       orderIds: detailOrderIds,
  //       statusByOrderId,
  //       ttlMs,
  //       reason: "cache_fresh",
  //     });
  //   }

  //   return {
  //     ok: true,
  //     reason: "cache_fresh",
  //     source: "cache",
  //     updatedAt: cached?.updatedAt || null,
  //     count: cachedData.length,
  //     data: cachedData,
  //     orderIds,
  //     window: cached?.window || null,
  //   };
  // }

    if (!force && !soloCambios && hasCachedList && cachedIsFresh) {
    console.log("[BOOTSTRAP TECNICO] Usando caché vigente:", {
      count: cachedData.length,
      updatedAt: cached?.updatedAt,
    });

    // FMS NUEVO - INICIO
    // Aunque el rango sea vigente (1 h), lo de HOY se refresca cada 10 min.
    // Se espera como máximo 6 s la lista del día; si SAP tarda, continúa en
    // segundo plano y se guarda sola, sin retrasar el arranque.
    const todayPhase = await Promise.race([
      refreshTodayPhase(cleanEmail, { force: false, waitDetails: false }),
      sleep(6000).then(() => null),
    ]);

    const currentData = todayPhase?.ok
      ? await applyLocalStatuses(cleanEmail, todayPhase.data)
      : cachedData;
    // FMS NUEVO - FIN

    const orderIds = getOrderIds(currentData);
    const detailOrderIds = getDetailPrefetchOrderIds(currentData);
    const statusByOrderId = buildStatusByOrderId(currentData);

    // Lo de HOY ya quedó listo arriba. Lo pesado (detalles del periodo y
    // abiertas de otros meses) va en el turno de este teléfono.
    // Recargar NO fuerza detalles: se renuevan por vigencia (1 h).
    enSuTurno(cleanEmail, sinRetraso || !cachedData.length, "detalles_periodo", () => {
      if (prefetchDetails) {
        startDetailsPrefetch({
          orderIds: detailOrderIds,
          statusByOrderId,
          ttlMs,
          reason: "sap_updated",
          force: false,
        });
      }
      void precargarAbiertasFueraVentana(cleanEmail);
    });

    return {
      ok: true,
      reason: "cache_fresh",
      source: "cache",
      updatedAt: cached?.updatedAt || null,
      count: currentData.length,
      data: currentData,
      orderIds,
      window: cached?.window || null,
    };
  }

  /*
   * La lista no existe, está vencida o el usuario solicitó
   * una actualización manual.
   */
  const online = await isOnline();

  /*
   * Sin conexión no borramos nada.
   *
   * Regresamos la lista guardada con los estatus locales aplicados.
   */
  if (!online) {
    console.log(
      "[BOOTSTRAP TECNICO] Sin conexión:",
      {
        hasCachedList,
        count: cachedData.length,
      },
    );

    return {
      ok: hasCachedList,
      reason: "offline",
      source: hasCachedList ? "cache" : "none",
      updatedAt: cached?.updatedAt || null,
      count: cachedData.length,
      data: cachedData,
      orderIds: getOrderIds(cachedData),
      window: cached?.window || null,
    };
  }

  /*
   * Ventana offline:
   * 15 días anteriores y 1 días posteriores.
   */

    // FMS NUEVO - INICIO
  // Fase 1: hoy primero (espera la lista y hasta 45 s de detalle).
  // Lista vencida pero ya hay algo guardado y no es "Recargar":
  // HOY se actualiza al instante y el periodo completo se consulta en el turno
  // de este teléfono (reparte la carga de 500 teléfonos en ~10 min).
  // Jalar la lista (soloCambios) nunca espera turno: el usuario lo pidió ya.
  if (!force && !sinRetraso && !soloCambios && cachedData.length && !deltaDisponible) {
    const hoy = await refreshTodayPhase(cleanEmail, { force: false, waitDetails: true });
    const datosHoy = hoy?.ok
      ? await applyLocalStatuses(cleanEmail, mergeTodayFirst(cachedData, hoy))
      : cachedData;

    enSuTurno(cleanEmail, false, "periodo_completo", () =>
      bootstrapPrefetchOrdenesTecnico(cleanEmail, { prefetchDetails, ttlMs, sinRetraso: true }),
    );

    return {
      ok: true,
      reason: "periodo_diferido",
      source: "cache",
      updatedAt: cached?.updatedAt || null,
      count: datosHoy.length,
      data: datosHoy,
      orderIds: getOrderIds(datosHoy),
      window: cached?.window || null,
    };
  }

  // "Recargar": lo que estaba esperando turno ya no hace falta
  if (force) cancelarTurnosPendientes();

  // Con delta, la consulta del periodo ya trae lo de hoy que cambió: no se repite.
  const todayPhase = deltaDisponible
    ? null
    : await refreshTodayPhase(cleanEmail, {
        force,
        waitDetails: true,
      });

  if (__DEV__ && DEBUG_DELAY_RANGE_MS > 0) {
    console.log("[BOOTSTRAP][RANGO] Retraso de prueba:", DEBUG_DELAY_RANGE_MS);
    await sleep(DEBUG_DELAY_RANGE_MS);
  }
  // FMS NUEVO - FIN

  const window = buildOfflineWindow(new Date());

  const params = new URLSearchParams({
    start: window.startStr,
    end: window.endStr,
    mode: "range",
  });

  // DELTA (ChangedOn): si SAP ya regresa ChangedOn, hoy ya se bajó la lista
  // completa y no es "Recargar", sólo se piden las órdenes que cambiaron.
  // Una vez al día (y con Recargar) se baja completa para limpiar las que
  // reasignaron a otro mecánico. Si SAP no regresa ChangedOn, todo sigue igual.
  const metaDelta = await readSyncMeta(cleanEmail);
  const hoyYmd = localYmd(new Date());
  const usarDelta =
    !force &&
    rawCachedData.length > 0 &&
    !!metaDelta?.deltaAncla &&
    metaDelta?.fullDia === hoyYmd;
  if (usarDelta) params.set("changedSince", restarMinutosSap(metaDelta.deltaAncla, DELTA_MARGEN_MIN));

  console.log(
    "[BOOTSTRAP TECNICO] Consultando SAP:",
    {
      start: window.startStr,
      end: window.endStr,
      force,
    },
  );

  try {
    /*
     * No enviamos el usuario por query.
     * El backend obtiene el correo desde el token Azure.
     */
    // FMS ELIMINADO - INICIO
    // const response = await api.get(`/api/ordenes/sap/list?${params.toString()}`);
    // FMS ELIMINADO - FIN
    // FMS NUEVO - INICIO
    const response = await api.get(
      `/api/ordenes/sap/list?${params.toString()}`,
      { timeout: RANGE_LIST_TIMEOUT_MS },
    );
    // FMS NUEVO - FIN

    const rawRows = Array.isArray(response?.data)
      ? response.data
      : [];

    const normalizedRows = rawRows
      .map(normalizeOrdenFromList)
      .filter(Boolean);

    // Delta: las cambiadas reemplazan a las guardadas (por número de orden)
    const ordenesCambiadas = usarDelta ? getOrderIds(normalizedRows) : [];
    const filasBase = usarDelta ? mezclarDelta(rawCachedData, normalizedRows) : normalizedRows;
    console.log(
      usarDelta ? "[DELTA] Órdenes que cambiaron:" : "[DELTA] Lista completa",
      usarDelta ? ordenesCambiadas : normalizedRows.length,
    );

    /*
     * Segunda validación de fechas en la aplicación.
     */
    const sapOrdersInWindow = filterOrdenesByWindow(
      filasBase,
      window.start,
      window.end,
    );

    /*
     * Paso importante:
     *
     * La respuesta de SAP se reconcilia contra la cola real.
     * Solo un cambio todavía pendiente o dentro de la breve gracia
     * posterior al envío puede conservar prioridad sobre SAP.
     */
        // FMS ELIMINADO - INICIO
    // const effectiveOrders = await reconcileStatusPatchesWithSap(cleanEmail, sapOrdersInWindow);
    // FMS ELIMINADO - FIN

    // FMS NUEVO - INICIO
    const reconciledRangeOrders = await reconcileStatusPatchesWithSap(
      cleanEmail,
      sapOrdersInWindow,
    );
    const effectiveOrders = mergeTodayFirst(reconciledRangeOrders, todayPhase);
    // FMS NUEVO - FIN

    const orderIds = getOrderIds(effectiveOrders);

    /*
     * Primero se eliminan únicamente los detalles que ya no
     * pertenecen a la ventana. Esto libera caché reconstruible antes
     * de intentar guardar la lista nueva.
     */
    await pruneDetallesNoUsados(orderIds);

    /*
     * Guardamos la lista ya reconciliada. Si Android devuelve
     * SQLITE_FULL, esta función regresa false en vez de lanzar un error.
     * La lista de SAP se conserva en memoria y no desaparece de la UI.
     */
    const listSaved = await saveOrdenesTecnicoList(
      cleanEmail,
      effectiveOrders,
      window,
    );

        // FMS NUEVO - INICIO
    // Ancla del delta = el ChangedOn más alto que regresó SAP (hora del servidor)
    const anclaNueva = maxChangedOn(normalizedRows, usarDelta ? metaDelta?.deltaAncla : "");
    await writeSyncMeta(cleanEmail, {
      rangeAt: Date.now(),
      ...(anclaNueva ? { deltaAncla: anclaNueva } : {}),
      ...(!usarDelta ? { fullDia: anclaNueva ? hoyYmd : null } : {}),
    });
    emitSync({ phase: "range", ok: true });

    // Detalle sólo de las que cambiaron, sin esperar a que venza
    if (usarDelta && ordenesCambiadas.length) {
      // Sus materiales también pueden haber cambiado: se vuelven a pedir
      await marcarComponentesVencidos(ordenesCambiadas).catch(() => {});
    }
    if (usarDelta && ordenesCambiadas.length && prefetchDetails) {
      startDetailsPrefetch({
        orderIds: ordenesCambiadas,
        statusByOrderId: buildStatusByOrderId(effectiveOrders),
        ttlMs,
        reason: "delta_cambiadas",
        force: true,
      });
    }
    // FMS NUEVO - FIN

    /*
     * Conserva exactamente el estatus efectivo que acaba de quedar en
     * el index. La precarga puede consultar un endpoint de detalle que
     * todavía devuelva un estado anterior; estas pistas impiden que ese
     * resultado vuelva a sobrescribir el estado ya reconciliado.
     */
    const statusByOrderId = buildStatusByOrderId(effectiveOrders);
    const detailOrderIds = getDetailPrefetchOrderIds(effectiveOrders);

    /*
     * Precarga detalles en segundo plano.
     *
     * No usamos await porque la lista debe aparecer inmediatamente.
     */
    if (prefetchDetails) {
      startDetailsPrefetch({
        orderIds: detailOrderIds,
        statusByOrderId,
        ttlMs,
        reason: "sap_updated",
        force,
      });
    }

    void precargarAbiertasFueraVentana(cleanEmail, { force });

    console.log(
      "[BOOTSTRAP TECNICO] Lista actualizada:",
      {
        count: effectiveOrders.length,
        listSaved,
        detailsSelected: detailOrderIds.length,
        start: window.startStr,
        end: window.endStr,
      },
    );

    return {
      ok: true,
      reason: "sap_updated",
      source: "sap",
      updatedAt: Date.now(),
      count: effectiveOrders.length,
      data: effectiveOrders,
      orderIds,
      cacheSaved: listSaved,
      window,
    };
  } catch (error) {

        // FMS NUEVO - INICIO
    const cachedDataForError = todayPhase?.ok
      ? await applyLocalStatuses(cleanEmail, todayPhase.data)
      : cachedData;
    // FMS NUEVO - FIN
    /*
     * Si SAP o la API fallan, conservamos la lista anterior
     * y también conservamos sus estatus locales.
     */
    const errorDetail =
      error?.response?.data ||
      error?.message ||
      String(error);

    console.log(
      "[BOOTSTRAP TECNICO] Error consultando SAP:",
      errorDetail,
    );

    /*
     * Aunque la lista SAP falle, intentamos continuar la precarga
     * de los detalles que todavía falten si existe conexión parcial.
     */
    const orderIds = getOrderIds(cachedData);
    const detailOrderIds = getDetailPrefetchOrderIds(cachedData);
    const statusByOrderId = buildStatusByOrderId(cachedData);

    if (prefetchDetails && detailOrderIds.length > 0) {
      startDetailsPrefetch({
        orderIds: detailOrderIds,
        statusByOrderId,
        ttlMs,
        reason: "sap_error_cached_list",
      });
    }

    return {
      ok: hasCachedList,
      reason: "sap_error",
      source: hasCachedList ? "cache" : "none",
      updatedAt: cached?.updatedAt || null,
      count: cachedData.length,
      data: cachedData,
      orderIds,
      window: cached?.window || null,
      error: errorDetail,
    };
  }
}

// FMS NUEVO - INICIO
/* =========================================================================
   ÓRDENES ABIERTAS DE OTROS PERIODOS
   Una orden que el mecánico ya empezó (check-in 0100, en proceso 0200 o
   pendiente de firma 0400) se guarda COMPLETA en el teléfono aunque sea de un
   mes anterior. Así no se queda sin ella si pierde la señal.
   - Una consulta ligera cada 12 h (sólo con señal), de los últimos 60 días.
   - Máximo 30 órdenes. Las cerradas no se guardan (no se junta basura).
   - La limpieza ya conserva estos detalles 30 días mientras sigan abiertas.
   ========================================================================= */
const ABIERTAS_DIAS_ATRAS = 60;
const ABIERTAS_MAX = 30;
const ABIERTAS_CADA_MS = 12 * 60 * 60 * 1000;
const ABIERTAS_KEY = (email) => `ordenesTecnico:abiertasFuera:${email}`;
const CODIGOS_ABIERTA = ["0100", "0200", "0400"];
const PRIORIDAD_ESTATUS = ["0600", "0400", "0300", "0500", "0200", "0100"];

function codigoEfectivo(o) {
  const n = (v) => {
    const t = String(v ?? "").trim();
    return /^\d{1,4}$/.test(t) ? t.padStart(4, "0") : "";
  };
  const directo = n(o?.estatus_code);
  if (directo) return directo;
  const codigos = (String(o?.userstatus || "").match(/\d{1,4}/g) || []).map(n);
  return PRIORIDAD_ESTATUS.find((c) => codigos.includes(c)) || "";
}

/** Lista ligera guardada de órdenes abiertas de otros periodos (para la pantalla) */
export async function leerAbiertasFueraVentana(userEmail) {
  try {
    const raw = await AsyncStorage.getItem(ABIERTAS_KEY(String(userEmail || "").trim().toLowerCase()));
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed?.data) ? parsed.data : [];
  } catch {
    return [];
  }
}

let abiertasEnCurso = null;

export function precargarAbiertasFueraVentana(userEmail, { force = false } = {}) {
  if (abiertasEnCurso) return abiertasEnCurso;
  abiertasEnCurso = precargarAbiertasInterno(userEmail, { force }).finally(() => {
    abiertasEnCurso = null;
  });
  return abiertasEnCurso;
}

async function precargarAbiertasInterno(userEmail, { force }) {
  const email = String(userEmail || "").trim().toLowerCase();
  if (!email) return { ok: false, reason: "missing_user" };

  try {
    const meta = await readSyncMeta(email);
    // "Recargar" no consulta cada vez: como mínimo cada 30 min (protege a SAP con 500 usuarios)
    const espera = force ? 30 * 60 * 1000 : ABIERTAS_CADA_MS;
    if (Date.now() - Number(meta?.abiertasAt || 0) < espera) {
      return { ok: true, reason: "reciente" };
    }
    if (!(await isOnline())) return { ok: false, reason: "offline" };

    const ventana = buildOfflineWindow(new Date());
    const fin = new Date(ventana.start);
    fin.setDate(fin.getDate() - 1);
    const inicio = new Date();
    inicio.setHours(0, 0, 0, 0);
    inicio.setDate(inicio.getDate() - ABIERTAS_DIAS_ATRAS);
    if (fin < inicio) return { ok: true, reason: "sin_rango" };

    const params = new URLSearchParams({ start: localYmd(inicio), end: localYmd(fin), mode: "range" });
    const res = await api.get(`/api/ordenes/sap/list?${params.toString()}`, { timeout: RANGE_LIST_TIMEOUT_MS });
    const filas = (Array.isArray(res?.data) ? res.data : []).map(normalizeOrdenFromList).filter(Boolean);

    const conEstatus = await applyLocalStatuses(email, filas);
    const abiertas = conEstatus
      .filter((o) => !o?.isFinal && CODIGOS_ABIERTA.includes(codigoEfectivo(o)))
      // Las más recientes primero
      .sort((a, b) => String(b?.start_date || "").localeCompare(String(a?.start_date || "")))
      .slice(0, ABIERTAS_MAX);

    await AsyncStorage.setItem(
      ABIERTAS_KEY(email),
      JSON.stringify({ updatedAt: Date.now(), data: abiertas }),
    ).catch(() => {});
    await writeSyncMeta(email, { abiertasAt: Date.now() });

    const ids = getOrderIds(abiertas);
    console.log("[ABIERTAS FUERA] Órdenes abiertas de otros periodos:", ids);
    if (ids.length) {
      startDetailsPrefetch({
        orderIds: ids,
        statusByOrderId: buildStatusByOrderId(abiertas),
        ttlMs: ORDENES_CACHE_TTL_MS,
        reason: "abiertas_fuera_ventana",
        abiertasFuera: ids,
      });
    }
    return { ok: true, count: ids.length };
  } catch (e) {
    console.log("[ABIERTAS FUERA] No se pudieron consultar:", e?.message || e);
    return { ok: false, reason: "error" };
  }
}
// FMS NUEVO - FIN


// FMS NUEVO - INICIO
/* =========================================================================
   TURNO POR TELÉFONO (reparto de carga)
   Cada teléfono tiene un retraso fijo de 0 a 10 min que sale de su correo:
   siempre el mismo para el mismo mecánico. Así 500 teléfonos que abren la app
   a la misma hora llegan a SAP repartidos (~50 por minuto) y no todos juntos.
   Sin retraso: primera vez (nada guardado), botón "Recargar" o corrida que
   ya esperó su turno.
   ========================================================================= */
const TURNO_MAX_MS = 10 * 60 * 1000;
const turnosPendientes = new Map(); // etiqueta -> timer

export function retrasoDeTurnoMs(email) {
  const t = String(email || "").trim().toLowerCase();
  let h = 2166136261; // FNV-1a: mismo correo -> mismo número
  for (let i = 0; i < t.length; i += 1) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % TURNO_MAX_MS;
}

function enSuTurno(email, inmediato, etiqueta, tarea) {
  const ejecutar = () => {
    turnosPendientes.delete(etiqueta);
    try {
      const r = tarea();
      if (r && typeof r.catch === "function") r.catch(() => {});
    } catch (e) {
      console.log(`[TURNO] ${etiqueta} falló:`, e?.message || e);
    }
  };

  if (inmediato) {
    ejecutar();
    return;
  }

  // Si ya hay uno programado no se agenda otro (abrir y cerrar la pantalla no los acumula)
  if (turnosPendientes.has(etiqueta)) return;

  const ms = retrasoDeTurnoMs(email);
  console.log(`[TURNO] ${etiqueta} en ${Math.round(ms / 1000)} s`);
  turnosPendientes.set(etiqueta, setTimeout(ejecutar, ms));
}

/** "Recargar": cancela los turnos en espera (la recarga manual hace todo ya) */
export function cancelarTurnosPendientes() {
  turnosPendientes.forEach((t) => clearTimeout(t));
  turnosPendientes.clear();
}
// FMS NUEVO - FIN


// FMS NUEVO - INICIO
/* =========================================================================
   DELTA POR ChangedOn (AAAAMMDDhhmmss, hora del servidor SAP)
   ========================================================================= */
const DELTA_MARGEN_MIN = 10;
const LISTA_DELTA_TTL_MS = 10 * 60 * 1000; // con delta, la lista se revisa cada 10 min // se pregunta un poco antes del ancla: nada se escapa

function restarMinutosSap(ts, minutos) {
  const t = String(ts || "").replace(/\D/g, "").padEnd(14, "0");
  const d = new Date(
    Number(t.slice(0, 4)),
    Number(t.slice(4, 6)) - 1,
    Number(t.slice(6, 8)),
    Number(t.slice(8, 10)),
    Number(t.slice(10, 12)),
    Number(t.slice(12, 14)),
  );
  if (Number.isNaN(d.getTime())) return t;
  d.setMinutes(d.getMinutes() - minutos);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function maxChangedOn(filas = [], actual = "") {
  let max = String(actual || "");
  (Array.isArray(filas) ? filas : []).forEach((f) => {
    const v = String(f?.changed_on || f?.ChangedOn || "").replace(/\D/g, "");
    if (v.length >= 14 && v > max) max = v;
  });
  return max || "";
}

const idOrden = (o) => String(o?.Orderid || o?.OrderId || o?.orderid || "").trim().replace(/^0+(?=\d)/, "");

function mezclarDelta(guardadas = [], cambiadas = []) {
  const porId = new Map();
  (Array.isArray(guardadas) ? guardadas : []).forEach((o) => {
    const k = idOrden(o);
    if (k) porId.set(k, o);
  });
  (Array.isArray(cambiadas) ? cambiadas : []).forEach((o) => {
    const k = idOrden(o);
    if (k) porId.set(k, { ...(porId.get(k) || {}), ...o });
  });
  return Array.from(porId.values());
}
// FMS NUEVO - FIN
