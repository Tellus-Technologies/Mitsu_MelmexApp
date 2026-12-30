// app/supervisor/recepciones/index.js
// Envíos de material en tránsito hacia las órdenes del supervisor
import conFuncion from "../../../src/components/conFuncion"; // interruptor de funcionalidad
import React, { useCallback, useEffect, useState } from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import Header from "../../../src/components/Header";
import { useAuth } from "../../../src/context/AuthContext";
import {
  fetchEnviosEnTransito,
  cargarEnviosCache,
  mensajeSap,
} from "../../../src/services/recepcionesSupervisor";
import {
  ESTADO_REC,
  ACTIVOS,
  useRecepciones,
  usarUsuarioRecepcion,
} from "../../../src/offline/recepcionQueue";

const COLORS = {
  pageBg: "#F4F6F9",
  cardBg: "#FFFFFF",
  border: "#E4E9F0",
  title: "#0B1F3B",
  text: "#52616B",
  muted: "#8A96A3",
  accent: "#0A6ED1",
  accentSoft: "#EAF3FC",
  warning: "#B7791F",
  warningSoft: "#FDF4E3",
  danger: "#C62828",
};

function RecepcionesSupervisor() {
  const { user } = useAuth();
  const correo = String(
    user?.email || user?.correo || user?.preferred_username || user?.upn || user?.username || ""
  )
    .trim()
    .toLowerCase();

  const [envios, setEnvios] = useState([]);
  const [revisadas, setRevisadas] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [desdeCache, setDesdeCache] = useState(null); // fecha de la lista guardada
  const cola = useRecepciones();
  useEffect(() => {
    usarUsuarioRecepcion(correo);
  }, [correo]);

  const cargar = useCallback(
    async ({ refresh = false } = {}) => {
      if (!correo) {
        setError("No se pudo obtener el correo del usuario.");
        setLoading(false);
        return;
      }
      try {
        refresh ? setRefreshing(true) : setLoading(true);
        setError("");
        const r = await fetchEnviosEnTransito(correo, { force: refresh });
        setEnvios(r.envios);
        setRevisadas(r.ordenesRevisadas || 0);
        setDesdeCache(null);
      } catch (e) {
        // Sin conexión: se usa la última lista guardada en el teléfono
        const c = await cargarEnviosCache(correo);
        if (c) {
          setEnvios(c.envios || []);
          setRevisadas(c.ordenesRevisadas || 0);
          setDesdeCache(c.cargadoEn || Date.now());
        } else {
          setError(mensajeSap(e));
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [correo]
  );

  useEffect(() => {
    cargar();
  }, [cargar]);

  // Al regresar de una recepción, recarga en silencio
  useFocusEffect(
    useCallback(() => {
      if (globalThis.__RECEPCION_HECHA__) {
        globalThis.__RECEPCION_HECHA__ = false;
        cargar({ refresh: true });
      }
    }, [cargar])
  );

  const visibles = envios.filter(
    (e) => !e.items.every((it) => cola[it.key]?.estado === ESTADO_REC.RECIBIDA)
  );

  const estadoCola = (e) => {
    const recs = e.items.map((it) => cola[it.key]).filter(Boolean);
    if (recs.some((r) => r.estado === ESTADO_REC.ERROR || r.estado === ESTADO_REC.SIN_CONFIRMAR)) {
      return { texto: "Revisar recepción", color: COLORS.danger, bg: "#FDECEC", icon: "alert-circle-outline" };
    }
    if (recs.some((r) => ACTIVOS.includes(r.estado))) {
      return { texto: "Recepción en cola", color: "#6B7280", bg: "#F1F3F5", icon: "cloud-upload-outline" };
    }
    return null;
  };

  const renderItem = ({ item }) => {
    const nMat = item.items.length;
    const ec = estadoCola(item);
    return (
      <TouchableOpacity
        style={styles.card}
        activeOpacity={0.85}
        onPress={() =>
          router.push({
            pathname: "/supervisor/recepciones/[envio]",
            params: { envio: item.id },
          })
        }
      >
        <View style={styles.cardTop}>
          <View style={styles.iconBox}>
            <Ionicons name="cube-outline" size={22} color={COLORS.accent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>
              {item.entrega ? `Entrega ${item.entrega}` : `Traslado ${item.items[0]?.ebeln}`}
            </Text>
            <Text style={styles.cardSub}>
              {item.desde || "Almacén general"} → {item.hacia || "Base"}
            </Text>
          </View>
          {ec ? (
            <View style={[styles.pill, { backgroundColor: ec.bg }]}>
              <Ionicons name={ec.icon} size={13} color={ec.color} />
              <Text style={[styles.pillText, { color: ec.color }]}>{ec.texto}</Text>
            </View>
          ) : (
          <View
            style={[
              styles.pill,
              item.parcial && { backgroundColor: COLORS.warningSoft },
            ]}
          >
            <Ionicons
              name={item.parcial ? "time-outline" : "car-outline"}
              size={13}
              color={item.parcial ? COLORS.warning : COLORS.accent}
            />
            <Text
              style={[styles.pillText, item.parcial && { color: COLORS.warning }]}
            >
              {item.parcial ? "Parcial" : "En tránsito"}
            </Text>
          </View>
          )}
        </View>

        <View style={styles.row}>
          <Ionicons name="calendar-outline" size={14} color={COLORS.muted} />
          <Text style={styles.rowText}>Salió: {item.fechaSalida || "—"}</Text>
          <Ionicons name="layers-outline" size={14} color={COLORS.muted} style={{ marginLeft: 12 }} />
          <Text style={styles.rowText}>
            {nMat} {nMat === 1 ? "material" : "materiales"}
          </Text>
        </View>

        <View style={styles.row}>
          <Ionicons name="construct-outline" size={14} color={COLORS.muted} />
          <Text style={styles.rowText} numberOfLines={1}>
            Orden {item.ordenes.join(", ")}
          </Text>
        </View>

        {!!item.notas && (
          <View style={styles.notesPreview}>
            <Ionicons name="document-text-outline" size={14} color={COLORS.accent} />
            {/* Se muestra completo: chofer, placas, guía, etc. (antes se cortaba a 2 líneas) */}
            <Text style={styles.notesPreviewText}>
              {item.notas}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      <Header title="Recepción de material" />

      <View style={styles.pageHeader}>
        <Text style={styles.pageTitle}>Por recepcionar</Text>
        <Text style={styles.pageSubtitle}>
          {loading
            ? "Buscando envíos de tus órdenes…"
            : `${visibles.length} ${visibles.length === 1 ? "envío" : "envíos"} en camino · ${revisadas} órdenes revisadas`}
        </Text>
        {!!desdeCache && (
          <View style={styles.offlineBanner}>
            <Ionicons name="cloud-offline-outline" size={14} color="#B26A00" />
            <Text style={styles.offlineText}>
              Sin conexión · lista guardada del {new Date(desdeCache).toLocaleString()}. Puedes recepcionar: se envía al volver la señal.
            </Text>
          </View>
        )}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.centerText}>Consultando SAP…</Text>
        </View>
      ) : (
        <FlatList
          data={visibles}
          keyExtractor={(e) => e.id}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => cargar({ refresh: true })} />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons
                name={error ? "alert-circle-outline" : "checkmark-done-circle-outline"}
                size={48}
                color={error ? COLORS.danger : COLORS.muted}
              />
              <Text style={styles.emptyTitle}>
                {error ? "No se pudo consultar" : "No tienes envíos en camino"}
              </Text>
              <Text style={styles.emptyText}>
                {error ||
                  "Cuando almacén embarque material para tus órdenes, aparecerá aquí para que lo recepciones."}
              </Text>
              <TouchableOpacity style={styles.retryBtn} onPress={() => cargar()}>
                <Ionicons name="refresh" size={16} color="#fff" />
                <Text style={styles.retryText}>Actualizar</Text>
              </TouchableOpacity>
            </View>
          }
        />
      )}
    </View>
  );
}

const shadow = Platform.select({
  ios: {
    shadowColor: "#243442",
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  android: { elevation: 2 },
});

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.pageBg },
  pageHeader: {
    backgroundColor: COLORS.cardBg,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  pageTitle: { fontSize: 20, fontWeight: "800", color: COLORS.title },
  pageSubtitle: { marginTop: 2, fontSize: 13, color: COLORS.text },
  listContent: { padding: 16, paddingBottom: 80 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  centerText: { marginTop: 10, color: COLORS.text },
  card: {
    backgroundColor: COLORS.cardBg,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderLeftWidth: 4,
    borderLeftColor: COLORS.accent,
    padding: 14,
    marginBottom: 12,
    ...shadow,
  },
  cardTop: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  cardTitle: { fontSize: 16, fontWeight: "800", color: COLORS.title },
  cardSub: { fontSize: 13, color: COLORS.text, marginTop: 1 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: COLORS.accentSoft,
  },
  pillText: { fontSize: 11, fontWeight: "800", color: COLORS.accent },
  row: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 4 },
  rowText: { fontSize: 13, color: COLORS.text, flexShrink: 1 },
  notesPreview: {
    flexDirection: "row",
    gap: 6,
    marginTop: 10,
    padding: 8,
    borderRadius: 10,
    backgroundColor: COLORS.accentSoft,
  },
  notesPreviewText: { flex: 1, fontSize: 12, color: COLORS.title },
  offlineBanner: {
    flexDirection: "row",
    gap: 6,
    marginTop: 8,
    padding: 8,
    borderRadius: 10,
    backgroundColor: "#FDF4E3",
  },
  offlineText: { flex: 1, fontSize: 12, color: "#B26A00" },
  empty: { alignItems: "center", paddingTop: 60, paddingHorizontal: 24 },
  emptyTitle: { marginTop: 10, fontSize: 16, fontWeight: "800", color: COLORS.title },
  emptyText: { marginTop: 6, fontSize: 13, color: COLORS.text, textAlign: "center" },
  retryBtn: {
    marginTop: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
  },
  retryText: { color: "#fff", fontWeight: "800" },
});

// Pantalla bloqueada si la funcionalidad 'recepciones' está apagada (src/config/funciones.js)
export default conFuncion("recepciones", RecepcionesSupervisor);
