// app/supervisor/recepciones/[envio].js
// Detalle de un envío en tránsito: comentarios de almacén y confirmación de recepción.
// La recepción se guarda en la cola del teléfono y se envía a SAP (también sin conexión).
import conFuncion from "../../../src/components/conFuncion"; // interruptor de funcionalidad
import React, { useMemo, useState } from "react";
import {
  View,
  Text,
  ScrollView,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import Header from "../../../src/components/Header";
import { useAuth } from "../../../src/context/AuthContext";
import { getEnvio, formatCantidad } from "../../../src/services/recepcionesSupervisor";
import {
  ESTADO_REC,
  TEXTO_REC,
  ACTIVOS,
  useRecepciones,
  encolarRecepcion,
  procesarRecepciones,
  reenviarRecepcion,
  reintentarVerificacionRecepcion,
  descartarRecepcion,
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
  success: "#2E7D32",
  successSoft: "#E8F5E9",
  warning: "#B26A00",
  warningSoft: "#FDF4E3",
  danger: "#C62828",
  dangerSoft: "#FDECEC",
  gray: "#6B7280",
  graySoft: "#F1F3F5",
};

const ESTILO_REC = {
  PENDIENTE: { color: COLORS.gray, bg: COLORS.graySoft, icon: "cloud-upload-outline" },
  ENVIANDO: { color: COLORS.accent, bg: COLORS.accentSoft, icon: "sync-outline" },
  CONFIRMANDO: { color: COLORS.accent, bg: COLORS.accentSoft, icon: "search-outline" },
  RECIBIDA: { color: COLORS.success, bg: COLORS.successSoft, icon: "checkmark-circle" },
  ERROR: { color: COLORS.danger, bg: COLORS.dangerSoft, icon: "close-circle" },
  SIN_CONFIRMAR: { color: COLORS.warning, bg: COLORS.warningSoft, icon: "help-circle" },
};

function DetalleRecepcion() {
  const { envio: envioId } = useLocalSearchParams();
  const { user } = useAuth();
  const envio = getEnvio(String(envioId || ""));
  const cola = useRecepciones();

  const nombreSupervisor = String(
    user?.name || user?.nombre || user?.displayName || user?.given_name ||
    user?.email || user?.correo || ""
  ).trim();

  const [cantidades, setCantidades] = useState(() => {
    const m = {};
    (envio?.items || []).forEach((it) => (m[it.key] = formatCantidad(it.pendiente)));
    return m;
  });
  const [observaciones, setObservaciones] = useState("");
  const [guardando, setGuardando] = useState(false);

  // Posiciones que todavía se pueden capturar (sin recepción en cola o con error)
  const editables = useMemo(
    () => (envio?.items || []).filter((it) => !cola[it.key] || cola[it.key].estado === ESTADO_REC.ERROR),
    [envio, cola]
  );
  const todasEnCola = envio && editables.length === 0;
  const hayActivas = envio && envio.items.some((it) => ACTIVOS.includes(cola[it.key]?.estado));

  if (!envio) {
    return (
      <View style={styles.container}>
        <Header title="Recepción" />
        <View style={styles.center}>
          <Ionicons name="alert-circle-outline" size={44} color={COLORS.muted} />
          <Text style={styles.centerText}>No se encontró el envío. Regresa y actualiza la lista.</Text>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => router.back()}>
            <Text style={styles.secondaryText}>Regresar</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const validar = () => {
    for (const it of editables) {
      const q = parseFloat(String(cantidades[it.key] || "").replace(",", "."));
      if (Number.isNaN(q) || q <= 0) return `Indica la cantidad recibida de ${it.descripcion}.`;
      if (q > it.pendiente) {
        return `De ${it.descripcion} sólo vienen ${formatCantidad(it.pendiente)} ${it.uom}.`;
      }
    }
    return "";
  };

  const confirmar = () => {
    const err = validar();
    if (err) {
      Alert.alert("Revisa las cantidades", err);
      return;
    }
    const resumen = editables
      .map((it) => `• ${it.descripcion}: ${cantidades[it.key]} ${it.uom}`)
      .join("\n");
    Alert.alert(
      "Confirmar recepción",
      `Se registrará en SAP la entrada en ${envio.hacia || "tu base"}:\n\n${resumen}\n\nSi no hay conexión, se guarda y se envía sola después.`,
      [
        { text: "Cancelar", style: "cancel" },
        { text: "Confirmar", onPress: guardarYEnviar },
      ]
    );
  };

  const guardarYEnviar = async () => {
    setGuardando(true);
    try {
      for (const it of editables) {
        const q = parseFloat(String(cantidades[it.key]).replace(",", "."));
        await encolarRecepcion({
          item: it,
          cantidad: q,
          recibidoPor: nombreSupervisor,
          observaciones,
        });
      }
      globalThis.__RECEPCION_HECHA__ = true;
      await procesarRecepciones(); // si hay red, se envía en este momento
    } finally {
      setGuardando(false);
    }
  };

  const accionReenviar = (rec) =>
    Alert.alert(
      "Reenviar recepción",
      rec.estado === ESTADO_REC.SIN_CONFIRMAR
        ? "No se pudo confirmar si SAP registró la entrada. Revisa en MIGO/MB51 que la entrega NO tenga ya el 101; si ya lo tiene, se duplicaría."
        : "Se enviará de nuevo a SAP.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Reenviar",
          style: "destructive",
          onPress: async () => {
            await reenviarRecepcion(rec.id);
            procesarRecepciones();
          },
        },
      ]
    );

  const accionDescartar = (rec) =>
    Alert.alert("Descartar", "Se quita esta recepción de la cola. El material sigue en tránsito en SAP.", [
      { text: "Cancelar", style: "cancel" },
      { text: "Descartar", style: "destructive", onPress: () => descartarRecepcion(rec.id) },
    ]);

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Header title="Recepción" />

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {/* Encabezado del envío */}
        <View style={styles.card}>
          <Text style={styles.title}>
            {envio.entrega ? `Entrega ${envio.entrega}` : `Traslado ${envio.items[0]?.ebeln}`}
          </Text>
          <View style={styles.route}>
            <Text style={styles.routeText}>{envio.desde || "Almacén general"}</Text>
            <Ionicons name="arrow-forward" size={16} color={COLORS.accent} />
            <Text style={styles.routeText}>{envio.hacia || "Base"}</Text>
          </View>
          <View style={styles.row}>
            <Ionicons name="calendar-outline" size={14} color={COLORS.muted} />
            <Text style={styles.rowText}>Salió: {envio.fechaSalida || "—"}</Text>
          </View>
          {!!envio.embarcadoPor && (
            <View style={styles.row}>
              <Ionicons name="person-outline" size={14} color={COLORS.muted} />
              <Text style={styles.rowText}>{envio.embarcadoPor}</Text>
            </View>
          )}
        </View>

        {/* Comentarios de almacén */}
        <View style={styles.notes}>
          <View style={styles.notesHeader}>
            <Ionicons name="document-text-outline" size={16} color={COLORS.accent} />
            <Text style={styles.notesTitle}>Comentarios de almacén</Text>
          </View>
          <Text style={styles.notesText}>
            {envio.notas || "Almacén no capturó comentarios (vehículo, placas, chofer o guía)."}
          </Text>
        </View>

        {/* Materiales */}
        <Text style={styles.section}>Materiales del envío</Text>
        {envio.items.map((it) => {
          const rec = cola[it.key];
          const est = rec ? ESTILO_REC[rec.estado] : null;
          const editable = !rec || rec.estado === ESTADO_REC.ERROR;
          return (
            <View key={it.key} style={styles.card}>
              <Text style={styles.matTitle}>{it.descripcion}</Text>
              <Text style={styles.matSub}>
                {it.material ? `${it.material} · ` : ""}Orden {it.orden}
                {it.aviso ? ` · Aviso ${it.aviso}` : ""}
              </Text>
              <Text style={styles.matSub}>
                {it.entrega ? `Entrega ${it.entrega}${it.entregaPos ? "/" + it.entregaPos : ""} · ` : ""}
                Traslado {it.ebeln}/{it.ebelp}
                {it.recibido > 0 ? ` · ya recibido ${formatCantidad(it.recibido)} ${it.uom}` : ""}
              </Text>

              <View style={styles.qtyRow}>
                <View>
                  <Text style={styles.qtyLabel}>En camino</Text>
                  <Text style={styles.qtyValue}>
                    {formatCantidad(it.pendiente)} {it.uom}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={styles.qtyLabel}>Recibido</Text>
                  <TextInput
                    style={[styles.qtyInput, !editable && styles.qtyInputDone]}
                    keyboardType="decimal-pad"
                    editable={editable && !guardando}
                    value={editable ? cantidades[it.key] : formatCantidad(rec.cantidad)}
                    onChangeText={(v) => setCantidades((c) => ({ ...c, [it.key]: v }))}
                  />
                </View>
              </View>

              {!!rec && (
                <View style={[styles.result, { backgroundColor: est.bg }]}>
                  {[ESTADO_REC.ENVIANDO, ESTADO_REC.CONFIRMANDO].includes(rec.estado) ? (
                    <ActivityIndicator size="small" color={est.color} />
                  ) : (
                    <Ionicons name={est.icon} size={16} color={est.color} />
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.resultText, { color: est.color }]}>
                      {TEXTO_REC[rec.estado]}
                      {rec.estado === ESTADO_REC.RECIBIDA && rec.documento ? ` · Documento ${rec.documento}` : ""}
                    </Text>
                    {!!rec.error && (
                      <Text style={[styles.resultDetail, { color: est.color }]} numberOfLines={4}>
                        {rec.error}
                      </Text>
                    )}
                  </View>
                </View>
              )}

              {!!rec && [ESTADO_REC.ERROR, ESTADO_REC.SIN_CONFIRMAR].includes(rec.estado) && (
                <View style={styles.actions}>
                  {rec.estado === ESTADO_REC.SIN_CONFIRMAR && (
                    <TouchableOpacity
                      style={styles.actionBtn}
                      onPress={async () => {
                        await reintentarVerificacionRecepcion(rec.id);
                        procesarRecepciones();
                      }}
                    >
                      <Text style={styles.actionText}>Verificar otra vez</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={styles.actionBtn} onPress={() => accionReenviar(rec)}>
                    <Text style={styles.actionText}>Reenviar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtn, { borderColor: COLORS.danger }]}
                    onPress={() => accionDescartar(rec)}
                  >
                    <Text style={[styles.actionText, { color: COLORS.danger }]}>Descartar</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        })}

        {/* Observaciones */}
        {!todasEnCola && (
          <>
            <Text style={styles.section}>Observaciones (opcional)</Text>
            <TextInput
              style={styles.obs}
              placeholder="Llegó la caja golpeada"
              placeholderTextColor={COLORS.muted}
              multiline
              maxLength={50}
              editable={!guardando}
              value={observaciones}
              onChangeText={setObservaciones}
            />
          </>
        )}
        <Text style={styles.hint}>Recibe: {nombreSupervisor || "—"}</Text>
        {hayActivas && (
          <Text style={styles.hint}>
            Puedes salir de esta pantalla: la recepción se sigue enviando sola en cuanto haya conexión.
          </Text>
        )}
      </ScrollView>

      <View style={styles.footer}>
        {todasEnCola ? (
          <TouchableOpacity style={styles.primaryBtn} onPress={() => router.back()}>
            <Ionicons name="checkmark-done" size={18} color="#fff" />
            <Text style={styles.primaryText}>{hayActivas ? "Listo (se envía en segundo plano)" : "Listo"}</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[styles.primaryBtn, guardando && { opacity: 0.7 }]}
            onPress={confirmar}
            disabled={guardando}
          >
            {guardando ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Ionicons name="checkmark-circle-outline" size={18} color="#fff" />
            )}
            <Text style={styles.primaryText}>{guardando ? "Guardando…" : "Confirmar recepción"}</Text>
          </TouchableOpacity>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.pageBg },
  content: { padding: 16, paddingBottom: 120 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  centerText: { marginTop: 10, color: COLORS.text, textAlign: "center" },
  card: {
    backgroundColor: COLORS.cardBg,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 12,
  },
  title: { fontSize: 18, fontWeight: "800", color: COLORS.title },
  route: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6, marginBottom: 4 },
  routeText: { fontSize: 15, fontWeight: "700", color: COLORS.accent },
  row: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  rowText: { fontSize: 13, color: COLORS.text },
  notes: {
    backgroundColor: COLORS.accentSoft,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.accent,
    padding: 12,
    marginBottom: 16,
  },
  notesHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 },
  notesTitle: { fontSize: 13, fontWeight: "800", color: COLORS.title },
  notesText: { fontSize: 14, color: COLORS.title, lineHeight: 20 },
  section: { fontSize: 14, fontWeight: "800", color: COLORS.title, marginBottom: 8, marginTop: 4 },
  matTitle: { fontSize: 15, fontWeight: "800", color: COLORS.title },
  matSub: { fontSize: 12, color: COLORS.text, marginTop: 2 },
  qtyRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", marginTop: 12 },
  qtyLabel: { fontSize: 12, color: COLORS.muted },
  qtyValue: { fontSize: 18, fontWeight: "800", color: COLORS.title, marginTop: 2 },
  qtyInput: {
    marginTop: 2,
    minWidth: 90,
    height: 42,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    fontSize: 18,
    fontWeight: "800",
    textAlign: "center",
    color: COLORS.title,
    backgroundColor: "#FAFBFC",
  },
  qtyInputDone: { backgroundColor: COLORS.graySoft, borderColor: COLORS.graySoft },
  result: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10, padding: 8, borderRadius: 10 },
  resultText: { fontSize: 12, fontWeight: "800" },
  resultDetail: { fontSize: 12, marginTop: 2 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  actionBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  actionText: { color: COLORS.accent, fontWeight: "700" },
  obs: {
    minHeight: 64,
    backgroundColor: COLORS.cardBg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 12,
    fontSize: 14,
    color: COLORS.title,
    textAlignVertical: "top",
  },
  hint: { marginTop: 6, fontSize: 12, color: COLORS.muted },
  footer: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    padding: 16,
    paddingBottom: 28,
    backgroundColor: COLORS.cardBg,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 50,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
  },
  primaryText: { color: "#fff", fontSize: 16, fontWeight: "800" },
  secondaryBtn: {
    marginTop: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  secondaryText: { color: COLORS.accent, fontWeight: "800" },
});

// Pantalla bloqueada si la funcionalidad 'recepciones' está apagada (src/config/funciones.js)
export default conFuncion("recepciones", DetalleRecepcion);
