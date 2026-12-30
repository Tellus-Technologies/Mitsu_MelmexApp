// app/supervisor/averia/index.js
import conFuncion from "../../../src/components/conFuncion"; // interruptor de funcionalidad
import React, { useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
  TextInput,
  Alert,
} from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import Header from "../../../src/components/Header";
import CalendarioFecha from "../../../src/components/CalendarioFecha";
import { useAuth } from "../../../src/context/AuthContext";
import api from "../../../src/services/api";
// FMS NUEVO - INICIO
import {
  usarUsuarioCola,
  useCreaciones, ESTADO, iniciarAutoProceso, procesarCreaciones,
  reintentarVerificacion, reenviar, descartar,
  getProximaPasadaEn,
} from "../../../src/offline/ordenCreacionQueue";
import { OPCIONES_CREACION } from "../../../src/offline/ordenCreacionConfig";
// FMS NUEVO - FIN

import {
  loadAveriasListCache,
  saveAveriasListCache,
} from "../../../src/offline/averiasCache";
// RECEPCIÓN DE MATERIAL - INICIO
import { useFocusEffect } from "expo-router";
import { fetchEstadoMaterialOrdenes } from "../../../src/services/recepcionesSupervisor";
import { esReciente, TTL } from "../../../src/offline/frescura";
import { precargarDetallesAvisos } from "../../../src/services/avisoDetallePrefetch";
import { precargarCatalogosSupervisor } from "../../../src/services/catalogosSupervisor";
import PanelOfflineSupervisor from "../../../src/components/offline/PanelOfflineSupervisor";
import { fetchPrestamosAvisos, estadoPrincipal, LOAN_UI } from "../../../src/services/prestamosSupervisor";
import { usePrestamosCola, ACTIVOS_PRE, ESTADO_PRE } from "../../../src/offline/prestamoQueue";
import { useRecepciones, ACTIVOS as REC_ACTIVOS, ESTADO_REC } from "../../../src/offline/recepcionQueue";

const MATERIAL_UI = {
  EN_COLA: { texto: "Recepción en cola · se enviará sola", icon: "cloud-upload-outline", color: "#6B7280", bg: "#F1F3F5" },
  REVISAR: { texto: "Recepción con error · revisar", icon: "alert-circle-outline", color: "#C62828", bg: "#FDECEC" },
  POR_RECEPCIONAR: { texto: "Material en camino · Recepcionar", icon: "car-outline", color: "#0A6ED1", bg: "#EAF3FC" },
  SOLICITADO: { texto: "Material solicitado a almacén", icon: "time-outline", color: "#B7791F", bg: "#FDF4E3" },
  RECIBIDO: { texto: "Material recibido en base", icon: "checkmark-circle-outline", color: "#2E7D32", bg: "#E8F5E9" },
};
// RECEPCIÓN DE MATERIAL - FIN

const COLORS = {
  pageBg: "#F4F6F9",
  cardBg: "#FFFFFF",
  border: "#E4E9F0",
  title: "#0B1F3B",
  text: "#52616B",
  accent: "#0A6ED1",
  danger: "#E76565",
  warning: "#F5C044",
  success: "#6FCF97",
  inProgressOrder: "#0A6ED1", // 🔵 Azul operativo para indicar que ya tiene orden generada en curso
};

const ymd = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

// ---------- DELTA (sólo avisos que cambiaron) ----------
// SAP regresa ChangedOn (/Date(ms)/, fecha) + ChangedAt (PT15H20M05S, hora) = último
// cambio real del aviso (cabecera o estatus). Se junta como AAAAMMDDhhmmss (hora del servidor).
const cambioSap = (it) => {
  const m = String(it?.ChangedOn || "").match(/\/Date\((-?\d+)/);
  if (!m) return "";
  const d = new Date(Number(m[1]));
  const f = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const t = String(it?.ChangedAt || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
  const hh = String(t?.[1] || 0).padStart(2, "0");
  const mi = String(t?.[2] || 0).padStart(2, "0");
  const ss = String(t?.[3] || 0).padStart(2, "0");
  return `${f}${hh}${mi}${ss}`;
};
// Se pregunta 10 min antes del ancla (por si los relojes no coinciden): nada se escapa
const DELTA_MARGEN_MIN = 10;
const anclaMenos = (ts, min) => {
  const s = String(ts || "");
  if (!/^\d{14}$/.test(s)) return "";
  const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14)));
  d.setUTCMinutes(d.getUTCMinutes() - min);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}`;
};
// Corte en el formato que entiende el servicio: fecha en ChangedOn + hora en ChangedAt
const filtroDelta = (ts) =>
  ` and ChangedOn ge datetime'${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T00:00:00'` +
  ` and ChangedAt ge time'PT${ts.slice(8, 10)}H${ts.slice(10, 12)}M${ts.slice(12, 14)}S'`;
const maxCambio = (items, base = "") =>
  (items || []).reduce((mx, it) => (String(it?.changed_on || "") > mx ? String(it.changed_on) : mx), String(base || ""));

// OData datetime: YYYY-MM-DDTHH:mm:ss (sin Z)
const toOdataDateTime = (d, endOfDay = false) => {
  const date = new Date(d);
  if (endOfDay) date.setHours(23, 59, 59, 0);
  else date.setHours(0, 0, 0, 0);

  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mi = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
};

// const sapDateToISO = (val) => {
//   if (!val) return null;
//   if (typeof val === "string" && val.startsWith("/Date(")) {
//     const ms = parseInt(val.replace("/Date(", "").replace(")/", ""), 10);
//     if (!Number.isNaN(ms)) return new Date(ms).toISOString();
//     return null;
//   }
//   const d = new Date(val);
//   return Number.isNaN(d.getTime()) ? null : d.toISOString();
// };

const sapDateToISO = (val) => {
  if (!val) return null;
  if (typeof val === "string" && val.startsWith("/Date(")) {
    const ms = parseInt(val.replace("/Date(", "").replace(")/", ""), 10);
    if (!Number.isNaN(ms)) {
      const d = new Date(ms);
      // Creamos la fecha usando UTC para evitar el salto de día por la zona horaria local
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(d.getUTCDate()).padStart(2, "0");
      return `${yyyy}-${mm}-${dd}T00:00:00.000Z`;
    }
    return null;
  }
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T00:00:00.000Z`;
};

// Y aseguramos que el formateador imprima la fecha exacta sin alteraciones locales
const formatDate = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  
  // Extraemos directamente los valores UTC para que coincidan con lo que manda SAP
  const day = String(d.getUTCDate()).padStart(2, "0");
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const year = d.getUTCFullYear();
  return `${month}/${day}/${year}`;
};

// const formatDate = (value) => {
//   if (!value) return "—";
//   const d = new Date(value);
//   if (Number.isNaN(d.getTime())) return "—";
//   return d.toLocaleDateString();
// };

// ✅ detecta “offline/network error” sin reventar LogBox con console.error
const isNetworkError = (err) => {
  const msg = String(err?.message || "").toLowerCase();
  return (
    !err?.response &&
    (msg.includes("network") ||
      msg.includes("timeout") ||
      err?.code === "ERR_NETWORK" ||
      err?.code === "ECONNABORTED")
  );
};

function NotificacionesAveriaSupervisor() {
  // FMS NUEVO - INICIO
  const creaciones = useCreaciones();
  // FMS NUEVO - INICIO
  const accionReenviar = (cr) =>
    Alert.alert(
      "Reenviar creación",
      cr.estado === "SIN_CONFIRMAR"
        ? "No se pudo confirmar si SAP creó la orden. Revisa en SAP (IW53) que el aviso NO tenga orden; si ya la tiene, se duplicaría."
        : "Se enviará de nuevo a SAP.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Reenviar",
          style: "destructive",
          onPress: async () => {
            await reenviar(cr.avisoId);
            procesarCreaciones(OPCIONES_CREACION);
          },
        },
      ],
    );
  const accionDescartar = (cr) =>
    Alert.alert("Descartar", "Se quita esta creación de la cola. El aviso queda sin orden.", [
      { text: "Cancelar", style: "cancel" },
      { text: "Descartar", style: "destructive", onPress: () => descartar(cr.avisoId) },
    ]);
  const botonCr = { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: "#0A6ED1" };
  // FMS NUEVO - FIN
  // FMS NUEVO - INICIO
  const [segundo, setSegundo] = useState(0);
  const hayEnCurso = Object.values(creaciones).some((c) =>
    ["PENDIENTE", "ENVIANDO", "CONFIRMANDO"].includes(c.estado),
  );
  useEffect(() => {
    if (!hayEnCurso) return;
    const t = setInterval(() => setSegundo((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [hayEnCurso]);

  // Cuando una creación pasa a CREADA, se recarga la lista para traer el número de orden de SAP.
  const nCreadas = Object.values(creaciones).filter((c) => c.estado === "CREADA").length;
  useEffect(() => {
    if (nCreadas > 0) fetchAverias({ silent: true, soloCambios: true });
  }, [nCreadas]);
  // FMS NUEVO - FIN
  // FMS NUEVO - FIN
  const { token, user } = useAuth();
  // FMS NUEVO - INICIO
  const correoCola = String(user?.email || user?.correo || "").trim().toLowerCase();
  useEffect(() => {
    usarUsuarioCola(correoCola);
    if (correoCola) iniciarAutoProceso(OPCIONES_CREACION);
  }, [correoCola]);
  // FMS NUEVO - FIN

  const [averias, setAverias] = useState([]);
  // FMS NUEVO - INICIO
  // Si SAP ya devuelve la orden del aviso, la entrada CREADA de la cola ya no hace falta.
  useEffect(() => {
    averias.forEach((a) => {
      const c = creaciones[String(a?.NotifNo || "").trim()];
      if (c?.estado === ESTADO.CREADA && String(a?.order_id || "").trim()) descartar(c.avisoId);
    });
  }, [averias, creaciones]);
  // FMS NUEVO - FIN
  const [loading, setLoading] = useState(true);
  const [jalando, setJalando] = useState(false);
  const [cacheInfo, setCacheInfo] = useState(null); // {savedAt}

  // filtros
  const now = new Date();
 
  const primerDiaMes = new Date(now.getFullYear(), now.getMonth(), 1);
  const ultimoDiaMes = new Date(now.getFullYear(), now.getMonth() + 1, 0);

 // const [startDate, setStartDate] = useState(new Date(now.getFullYear(), 0, 1));
  //const [endDate, setEndDate] = useState(new Date(now.getFullYear(), 11, 31));
  const [startDate, setStartDate] = useState(primerDiaMes);
  const [endDate, setEndDate] = useState(ultimoDiaMes);
  //console.log("📅 Fecha de inicio:", startDate.toLocaleDateString());
  //console.log("📅 Fecha de fin:", endDate.toLocaleDateString());
  const [showStartPicker, setShowStartPicker] = useState(false);
  const [showEndPicker, setShowEndPicker] = useState(false);

  const [query, setQuery] = useState("");

  const getCorreo = () => {
    return (
      user?.email ||
      user?.correo ||
      user?.preferred_username ||
      user?.upn ||
      user?.username ||
      ""
    );
  };

  // Devuelve true si se pintó algo desde caché; deja en ultimaCacheRef cuándo se guardó
  const ultimaCacheRef = React.useRef(0);
  const loadFromCache = async () => {
    const correo = getCorreo();
    if (!correo) return false;

    const startYmd = ymd(startDate);
    const endYmd = ymd(endDate);

    const cached = await loadAveriasListCache({ correo, startYmd, endYmd });
    if (cached?.items?.length) {
      setAverias(cached.items);
      setCacheInfo({ savedAt: cached.savedAt });
      ultimaCacheRef.current = Number(cached.savedAt) || 0;
      return true;
    }
    return false;
  };

  // soloCambios: si hoy ya se bajó la lista completa, sólo pide los avisos que cambiaron.
  // El botón de actualizar y "Aplicar filtros" siempre bajan la lista completa.
  const fetchAverias = async ({ silent = false, soloCambios = false } = {}) => {
    const correo = getCorreo();
    if (!correo) {
      setAverias([]);
      Alert.alert(
        "Sin correo",
        "No se pudo obtener el correo del usuario logueado.",
      );
      setLoading(false);
      return;
    }

    const startYmd = ymd(startDate);
    const endYmd = ymd(endDate);

    try {
      if (!silent) setLoading(true);

      const createdFrom = toOdataDateTime(startDate, false);
      const notifTo = toOdataDateTime(endDate, true);

      let filter = `CreatedOn ge datetime'${createdFrom}' and NotifDate le datetime'${notifTo}' and Userstatus eq '${correo}'`;

      // ¿Se puede pedir sólo lo que cambió?
      const hoy = ymd(new Date());
      const previa = soloCambios ? await loadAveriasListCache({ correo, startYmd, endYmd }) : null;
      const desde =
        previa?.items?.length && previa?.delta?.fullDia === hoy
          ? anclaMenos(previa?.delta?.ancla, DELTA_MARGEN_MIN)
          : "";
      const usarDelta = !!desde;
      if (usarDelta) filter += filtroDelta(desde);

      const res = await api.get(
        `/api/odata/ZCS_GET_NOTIFICATION_SRV/NotificationHeaderSet`,
        {
          params: { $filter: filter,$format: "json" },
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        },
      );

      // 🔍 CONSOLE.LOG PARA INSPECCIONAR LA RESPUESTA DE ODATA
     // console.log("📥 [ODATA RESPUESTA NotificationHeaderSet]:", JSON.stringify(res?.data, null, 2));

      const raw = res?.data;
      const results =
        raw?.d?.results ??
        raw?.value ??
        (Array.isArray(raw?.d) ? raw.d : null) ??
        (Array.isArray(raw) ? raw : []);

      const mapped = (Array.isArray(results) ? results : []).map((it) => {
        const notifISO = sapDateToISO(it?.NotifDate);
        const createdISO = sapDateToISO(it?.CreatedOn);

        let estatus = "pendiente";
        const sys = String(it?.SysStatus || "").toUpperCase();
        if (sys.includes("NOCO") || sys.includes("CERR")) estatus = "cerrada";
        else if (sys.includes("PROC") || sys.includes("INPR"))
          estatus = "en_proceso";

        return {
          NotifNo: it?.NotifNo,
          short_text: it?.ShortText || "",
          equipment: it?.Equipment || "",
          priority: it?.Priority || it?.Priotype || "",
          notif_date: notifISO,
          created_on: createdISO,
          cust_no: it?.CustNo || "",
          funct_loc: it?.MaterialLong || "",
          estatus,
          order_id: it?.Orderid || it?.OrderId || it?.Aufnr || "",
          changed_on: cambioSap(it),
        };
      });

      // Delta: los que cambiaron reemplazan a los guardados (por número de aviso)
      let lista = mapped;
      if (usarDelta) {
        const nuevos = new Map(mapped.map((a) => [String(a.NotifNo || "").trim(), a]));
        lista = [
          ...previa.items.filter((a) => !nuevos.has(String(a?.NotifNo || "").trim())),
          ...mapped,
        ];
        console.log("[AVERIAS][DELTA] Avisos que cambiaron:", [...nuevos.keys()]);
      } else {
        console.log("[AVERIAS][DELTA] Lista completa", mapped.length);
      }

      lista.sort(
        (a, b) =>
          new Date(b.notif_date || 0).getTime() -
          new Date(a.notif_date || 0).getTime(),
      );

      setAverias(lista);
      setCacheInfo(null);

      await saveAveriasListCache({
        correo,
        startYmd,
        endYmd,
        items: lista,
        delta: {
          ancla: maxCambio(mapped, usarDelta ? previa?.delta?.ancla : ""),
          fullDia: usarDelta ? previa.delta.fullDia : hoy,
        },
      });
    } catch (error) {
      const offline = isNetworkError(error);
      const ok = await loadFromCache();

      if (ok) {
        if (offline) {
          console.log("[AVERIAS] Offline: usando cache");
        } else {
          console.log(
            "[AVERIAS] Falló online, usando cache:",
            error?.response?.data || error,
          );
        }
        if (!silent) {
          Alert.alert(
            "Sin conexión",
            "Mostrando las averías guardadas (offline).",
          );
        }
        return;
      }

      console.error(
        "Error al cargar averías por OData:",
        error?.response?.data || error,
      );
      setAverias([]);
      Alert.alert(
        "Error",
        "No se pudieron cargar los avisos de avería y no hay cache guardado.",
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    (async () => {
      const ok = await loadFromCache();
      // Caché reciente: no se vuelve a llamar a SAP (el botón / jalar sí refresca)
      if (ok && esReciente(ultimaCacheRef.current, TTL.LISTA)) {
        setCacheInfo(null);
        setLoading(false);
        return;
      }
      await fetchAverias({ silent: true, soloCambios: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // PRECARGA DE DETALLES - en segundo plano, sólo los que no estén frescos
  const avisosKey = averias.map((a) => String(a?.NotifNo || "").trim()).filter(Boolean).join(",");
  useEffect(() => {
    if (!avisosKey) return;
    // 1) Detalles de los avisos  2) Catálogos para crear orden (BOM, consumibles, mecánicos)
    precargarDetallesAvisos(avisosKey.split(","))
      .catch(() => {})
      .then(() => precargarCatalogosSupervisor({ correo: correoCola }))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avisosKey]);

  // PRÉSTAMOS - estado por aviso (caché 10 min) + acciones en cola
  const [prestamosPorAviso, setPrestamosPorAviso] = useState({});
  const colaPrestamos = usePrestamosCola();
  const cargarPrestamos = (force = false) => {
    if (!avisosKey) return;
    fetchPrestamosAvisos(avisosKey.split(","), { force })
      .then((m) => setPrestamosPorAviso(m || {}))
      .catch((e) => console.log("[PRESTAMOS] error", e?.message));
  };
  useEffect(() => {
    cargarPrestamos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avisosKey]);
  const nPrestamosHechos = Object.values(colaPrestamos).filter((c) => c.estado === ESTADO_PRE.HECHO).length;
  useEffect(() => {
    if (nPrestamosHechos) cargarPrestamos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nPrestamosHechos]);
  const prestamoUi = (notifNo) => {
    const a = String(notifNo || "").trim().replace(/^0+(?=\d)/, "");
    const enCola = Object.values(colaPrestamos).filter((c) => c.aviso === a);
    if (enCola.some((c) => [ESTADO_PRE.ERROR, ESTADO_PRE.SIN_CONFIRMAR].includes(c.estado))) {
      return { texto: "Préstamo con error · revisar", color: "#C62828", bg: "#FDECEC", icon: "alert-circle-outline" };
    }
    if (enCola.some((c) => ACTIVOS_PRE.includes(c.estado))) {
      return { texto: "Préstamo en cola · se enviará solo", color: "#6B7280", bg: "#F1F3F5", icon: "cloud-upload-outline" };
    }
    const lista = prestamosPorAviso[a] || [];
    const est = estadoPrincipal(lista);
    if (!est || est === "DEVUELTO") return null; // devuelto: ya no estorba en la lista
    return LOAN_UI[est];
  };

  // RECEPCIÓN DE MATERIAL - INICIO
  const [materialPorOrden, setMaterialPorOrden] = useState({});
  const colaRecepcion = useRecepciones();
  // Estado de la cola por orden: REVISAR > EN_COLA
  const colaPorOrden = useMemo(() => {
    const m = {};
    Object.values(colaRecepcion).forEach((r) => {
      const o = String(r.orden || "").replace(/^0+(?=\d)/, "");
      if ([ESTADO_REC.ERROR, ESTADO_REC.SIN_CONFIRMAR].includes(r.estado)) m[o] = "REVISAR";
      else if (REC_ACTIVOS.includes(r.estado) && m[o] !== "REVISAR") m[o] = "EN_COLA";
    });
    return m;
  }, [colaRecepcion]);
  const ordenesKey = averias
    .map((a) => String(a?.order_id || "").trim())
    .filter(Boolean)
    .join(",");

  const cargarMaterial = (forzar = false) => {
    const ordenes = ordenesKey ? ordenesKey.split(",") : [];
    if (!ordenes.length) return;
    fetchEstadoMaterialOrdenes(ordenes, {
      forzar,
      onParcial: (m) => setMaterialPorOrden((prev) => ({ ...prev, ...m })),
    }).catch((e) => console.log("[MATERIAL] error", e?.message));
  };

  useEffect(() => {
    cargarMaterial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordenesKey]);

  // Al regresar de recepcionar, refresca el estado
  useFocusEffect(
    React.useCallback(() => {
      cargarMaterial();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ordenesKey])
  );
  // RECEPCIÓN DE MATERIAL - FIN

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return averias;
    return averias.filter((item) => {
      const text = [
        item?.NotifNo,
        item?.short_text,
        item?.equipment,
        item?.cust_no,
        item?.funct_loc,
        item?.estatus,
        item?.order_id,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [averias, query]);

  const renderItem = ({ item: itemSap }) => {
    // FMS NUEVO - INICIO
    // Si la cola ya tiene la orden creada y la lista de SAP aún no la trae, se usa la de la cola.
    const crCreada = creaciones[String(itemSap.NotifNo || "").trim()];
    const item =
      crCreada?.estado === ESTADO.CREADA &&
      crCreada?.orderId &&
      !String(itemSap.order_id || "").trim()
        ? { ...itemSap, order_id: crCreada.orderId }
        : itemSap;
    // FMS NUEVO - FIN
    const tieneOrden = !!String(item.order_id || "").trim();
    // FMS NUEVO - INICIO
    const cr = creaciones[String(item.NotifNo || "").trim()];
    const crActiva = cr && cr.estado !== ESTADO.CREADA ? cr : null;
    const reintentoEn = Math.max(0, Math.ceil((getProximaPasadaEn() - Date.now()) / 1000));
    const CR_TXT = {
      PENDIENTE: "En cola",
      ENVIANDO: "Enviando a SAP…",
      CONFIRMANDO: "Verificando con SAP…",
      ERROR: "Error al crear",
      SIN_CONFIRMAR: "Sin confirmar",
    };
    const CR_COLOR = {
      PENDIENTE: "#6B7280", ENVIANDO: "#0A6ED1", CONFIRMANDO: "#0A6ED1",
      ERROR: "#C62828", SIN_CONFIRMAR: "#B26A00",
    };
    // FMS NUEVO - FIN

    // 🔵 Si ya tiene orden, usamos el color azul operativo en lugar de verde
    const estatusColor = tieneOrden
      ? COLORS.inProgressOrder
      : item.estatus === "pendiente"
        ? COLORS.danger
        : item.estatus === "en_proceso"
          ? COLORS.warning
          : COLORS.success;

    const estatusIcon = tieneOrden
      ? "construct-outline" // Icono de llave/proceso técnico para diferenciarlo de cerrado
      : item.estatus === "pendiente"
        ? "alert-circle-outline"
        : item.estatus === "en_proceso"
          ? "refresh-outline"
          : "checkmark-circle-outline";

    return (
      <TouchableOpacity
        style={styles.card}
        onPress={() => {
          if (tieneOrden) {
            // 🚀 Si ya tiene orden, lo mandamos a la vista de detalles/visualización de la orden existente
            router.push(`/supervisor/averia/${item.NotifNo}/detalles?orderId=${item.order_id}`);
          } else {
            // ➕ Si NO tiene orden, lo mandamos a crearla normalmente
            router.push(`/supervisor/averia/${item.NotifNo}/detalles`);
          }
        }}
      >
        <View style={[styles.sideBar, { backgroundColor: estatusColor }]} />

        <View style={styles.cardBody}>
          <View style={styles.topRow}>
            <View style={styles.titleWrap}>
              <View style={styles.avatar}>
                <Ionicons 
                  name={tieneOrden ? "construct" : "warning-outline"} 
                  size={20} 
                  color={tieneOrden ? COLORS.inProgressOrder : "#0B1F3B"} 
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title} numberOfLines={1}>
                  #{item.NotifNo} — {item.short_text || "Sin descripción"}
                </Text>
                <Text style={styles.subTitle} numberOfLines={1}>
                  Equipo: {item.equipment || "—"}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor: estatusColor + "20",
                  borderColor: estatusColor,
                },
              ]}
            >
              <Ionicons
                name={estatusIcon}
                size={14}
                color={tieneOrden ? COLORS.inProgressOrder : "#0B1F3B"}
                style={{ marginRight: 4 }}
              />
              {/* FMS NUEVO - INICIO */}
              {crActiva ? (
                <Text style={[styles.statusText, { color: CR_COLOR[crActiva.estado], fontWeight: "700" }]}>
                  {CR_TXT[crActiva.estado]}
                  {["PENDIENTE", "CONFIRMANDO"].includes(crActiva.estado) ? ` · reintento en ${reintentoEn}s` : ""}
                </Text>
              ) : null}
              {/* FMS NUEVO - FIN */}
              <Text style={[styles.statusText, tieneOrden && { color: COLORS.inProgressOrder, fontWeight: "700" }]}>
                {crActiva ? "" : tieneOrden ? `Orden: ${item.order_id}` : item.estatus?.replace("_", " ") || "—"}
              </Text>
            </View>
          </View>

          <View style={styles.metaRow}>
            <View style={styles.metaItem}>
              <Ionicons name="time-outline" size={14} color="#52616B" />
              <Text style={styles.metaText}>
                Notif.: {formatDate(item.notif_date)}
              </Text>
            </View>
            <View style={styles.metaItem}>
              <Ionicons name="person-outline" size={14} color="#52616B" />
              <Text style={styles.metaText}>
                Cliente: {item.cust_no || "—"}
              </Text>
            </View>
          </View>

          <View style={styles.metaRow}>
            <View style={styles.metaItem}>
              <Ionicons name="pin-outline" size={14} color="#52616B" />
              <Text style={styles.metaText} numberOfLines={1}>
                {item.funct_loc || "Sin ubicación funcional"}
              </Text>
            </View>
          </View>

          {/* PRÉSTAMO DE REFACCIÓN */}
          {(() => {
            const ui = prestamoUi(item.NotifNo);
            if (!ui) return null;
            return (
              <View style={[styles.materialPill, { backgroundColor: ui.bg, borderColor: ui.color }]}>
                <Ionicons name={ui.icon} size={15} color={ui.color} />
                <Text style={[styles.materialText, { color: ui.color }]} numberOfLines={1}>
                  {ui.texto}
                </Text>
              </View>
            );
          })()}

          {/* RECEPCIÓN DE MATERIAL - INICIO */}
          {(() => {
            const ordenKey = tieneOrden ? String(item.order_id).trim().replace(/^0+(?=\d)/, "") : "";
            const enCola = ordenKey ? colaPorOrden[ordenKey] : null;
            const mat = enCola
              ? { estado: enCola, cantidad: 0 }
              : ordenKey
                ? materialPorOrden[ordenKey]
                : null;
            const ui = mat ? MATERIAL_UI[mat.estado] : null;
            if (!ui) return null;
            const accionable = ["POR_RECEPCIONAR", "REVISAR", "EN_COLA"].includes(mat.estado);
            return (
              <TouchableOpacity
                activeOpacity={accionable ? 0.7 : 1}
                disabled={!accionable}
                onPress={() => router.push("/supervisor/recepciones")}
                style={[styles.materialPill, { backgroundColor: ui.bg, borderColor: ui.color }]}
              >
                <Ionicons name={ui.icon} size={15} color={ui.color} />
                <Text style={[styles.materialText, { color: ui.color }]} numberOfLines={1}>
                  {ui.texto}
                  {mat.cantidad > 1 ? ` (${mat.cantidad})` : ""}
                </Text>
                {accionable ? <Ionicons name="chevron-forward" size={15} color={ui.color} /> : null}
              </TouchableOpacity>
            );
          })()}
          {/* RECEPCIÓN DE MATERIAL - FIN */}

          {/* FMS NUEVO - INICIO */}
          {crActiva && (crActiva.estado === "ERROR" || crActiva.estado === "SIN_CONFIRMAR") ? (
            <View style={{ marginTop: 8 }}>
              {crActiva.error ? (
                <Text style={{ color: "#C62828", fontSize: 12, marginBottom: 6 }} numberOfLines={3}>
                  {crActiva.error}
                </Text>
              ) : null}
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                {crActiva.estado === "SIN_CONFIRMAR" ? (
                  <TouchableOpacity style={botonCr} onPress={() => reintentarVerificacion(crActiva.avisoId)}>
                    <Text style={{ color: "#0A6ED1", fontWeight: "700" }}>Verificar otra vez</Text>
                  </TouchableOpacity>
                ) : null}
                {crActiva.estado === "SIN_CONFIRMAR" ? (
                  <TouchableOpacity style={botonCr} onPress={() => accionReenviar(crActiva)}>
                    <Text style={{ color: "#0A6ED1", fontWeight: "700" }}>Reenviar</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity style={[botonCr, { borderColor: "#C62828" }]} onPress={() => accionDescartar(crActiva)}>
                  <Text style={{ color: "#C62828", fontWeight: "700" }}>Descartar</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
          {/* FMS NUEVO - FIN */}
        </View>
      </TouchableOpacity>
    );
  };

  // Rango sin cruzarse: si "Desde" queda después de "Hasta" (o al revés), se emparejan
  const elegirInicio = (date) => {
    setStartDate(date);
    if (date > endDate) setEndDate(date);
  };
  const elegirFin = (date) => {
    setEndDate(date);
    if (date < startDate) setStartDate(date);
  };

  return (
    <View style={styles.container}>
      <Header title="Avisos de avería" />

      <View style={styles.pageHeader}>
        <View style={{ marginBottom: 8 }}>
          <Text style={styles.pageTitle}>Lista de averías</Text>
          <Text style={styles.pageSubtitle}>
            {loading
              ? "Cargando..."
              : `${filtered.length} notificaciones de avería encontradas`}
          </Text>

          {!!cacheInfo?.savedAt && (
            <View style={styles.offlineBadge}>
              <Ionicons
                name="cloud-offline-outline"
                size={14}
                color={COLORS.title}
              />
              <Text style={styles.offlineBadgeText}>
                Offline · Guardado:{" "}
                {new Date(cacheInfo.savedAt).toLocaleString()}
              </Text>
            </View>
          )}
        </View>

        <TextInput
          style={styles.searchInput}
          placeholder="Buscar por #, equipo, cliente, ubicación, orden…"
          placeholderTextColor="#9AA5B1"
          value={query}
          onChangeText={setQuery}
        />

        <View style={styles.dateRow}>
          <TouchableOpacity
            style={styles.dateBtn}
            onPress={() => {
              // Un solo calendario a la vez; tocar el mismo botón lo cierra
              setShowEndPicker(false);
              setShowStartPicker((v) => !v);
            }}
          >
            <Ionicons name="calendar-outline" size={16} color={COLORS.text} />
            <Text style={styles.dateBtnText}>
              Desde: {startDate.toLocaleDateString()}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.dateBtn}
            onPress={() => {
              setShowStartPicker(false);
              setShowEndPicker((v) => !v);
            }}
          >
            <Ionicons name="calendar-outline" size={16} color={COLORS.text} />
            <Text style={styles.dateBtnText}>
              Hasta: {endDate.toLocaleDateString()}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.refreshBtn}
            onPress={() => fetchAverias()}
          >
            <Ionicons name="refresh-outline" size={18} color="#fff" />
          </TouchableOpacity>
        </View>

        <CalendarioFecha
          visible={showStartPicker}
          value={startDate}
          onSelect={elegirInicio}
          onClose={() => setShowStartPicker(false)}
        />

        <CalendarioFecha
          visible={showEndPicker}
          value={endDate}
          minimumDate={startDate}
          onSelect={elegirFin}
          onClose={() => setShowEndPicker(false)}
        />

        <TouchableOpacity
          style={styles.applyBtn}
          onPress={async () => {
            await loadFromCache();
            await fetchAverias();
          }}
        >
          <Ionicons name="filter-outline" size={16} color="#fff" />
          <Text style={styles.applyBtnText}>Aplicar filtros</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <ActivityIndicator
          style={{ marginTop: 40 }}
          size="large"
          color={COLORS.accent}
        />
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) =>
            item.NotifNo?.toString() ?? Math.random().toString()
          }
          extraData={[creaciones, segundo]}
          renderItem={renderItem}
          // Jalar la lista: sólo los avisos que cambiaron (el botón ↻ baja todo)
          refreshing={jalando}
          onRefresh={async () => {
            setJalando(true);
            try {
              await fetchAverias({ silent: true, soloCambios: true });
            } finally {
              setJalando(false);
            }
          }}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            <PanelOfflineSupervisor
              avisoIds={avisosKey ? avisosKey.split(",") : []}
              correo={correoCola}
              onDescargar={() => {
                precargarDetallesAvisos(avisosKey.split(","))
                  .catch(() => {})
                  .then(() => precargarCatalogosSupervisor({ correo: correoCola }))
                  .catch(() => {});
              }}
            />
          }
          ListEmptyComponent={
            <Text
              style={{ textAlign: "center", marginTop: 24, color: COLORS.text }}
            >
              No hay averías con los filtros actuales.
            </Text>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // RECEPCIÓN DE MATERIAL
  materialPill: {
    marginTop: 10,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  materialText: { fontSize: 12, fontWeight: "800" },

  container: { flex: 1, backgroundColor: COLORS.pageBg },
  pageHeader: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: "#fff",
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
  },
  pageTitle: { fontSize: 18, fontWeight: "700", color: COLORS.title },
  pageSubtitle: { fontSize: 13, color: COLORS.text, marginTop: 3 },

  offlineBadge: {
    marginTop: 8,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: "#F8FAFC",
  },
  offlineBadgeText: { fontSize: 12, fontWeight: "700", color: COLORS.title },

  searchInput: {
    marginTop: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: Platform.OS === "ios" ? 8 : 6,
    backgroundColor: "#F8FAFC",
    fontSize: 14,
    color: COLORS.title,
  },
  dateRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 10,
    gap: 8,
  },
  dateBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: "#F8FAFC",
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 6,
  },
  dateBtnText: { fontSize: 12, color: COLORS.text },
  refreshBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },

  applyBtn: {
    marginTop: 10,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  applyBtnText: { color: "#fff", fontWeight: "900", fontSize: 12 },

  listContent: { paddingHorizontal: 12, paddingBottom: 80 },
  card: {
    flexDirection: "row",
    backgroundColor: COLORS.cardBg,
    borderRadius: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: "#000",
    shadowOpacity: 0.03,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 4 },
    elevation: 1,
    minHeight: 92,
  },
  sideBar: { width: 5, borderTopLeftRadius: 16, borderBottomLeftRadius: 16 },
  cardBody: { flex: 1, paddingHorizontal: 14, paddingVertical: 12 },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    alignItems: "flex-start",
  },
  titleWrap: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#EFF4F9",
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 15, fontWeight: "600", color: COLORS.title },
  subTitle: { fontSize: 12.5, color: "#7A8794", marginTop: 1 },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignSelf: "flex-start",
  },
  statusText: {
    fontSize: 11,
    fontWeight: "500",
    textTransform: "capitalize",
    color: COLORS.title,
  },
  metaRow: { flexDirection: "row", gap: 16, marginTop: 8 },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
  },
  metaText: { fontSize: 12, color: COLORS.text },
});

// Pantalla bloqueada si la funcionalidad 'avisos' está apagada (src/config/funciones.js)
export default conFuncion("avisos", NotificacionesAveriaSupervisor);
