// src/components/prestamos/PrestamoSeccion.js
// Sección "Préstamo de refacción" del detalle del aviso (supervisor).
// - Muestra los préstamos del aviso (ZB) con su recorrido en SAP.
// - Pedir una refacción en préstamo (elige de la BOM o captura el material).
// - Cuando ya está en campo: "Era la causa" / "No era la causa · devolver".
// Todo pasa por la cola (src/offline/prestamoQueue.js): funciona sin conexión.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Modal,
  FlatList,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import { useAuth } from "../../context/AuthContext";
import {
  LOAN_UI,
  sinCeros,
  fetchPrestamosAviso,
  fetchCategoriasMantto,
  fetchMaterialesBom,
  mensajeSap,
} from "../../services/prestamosSupervisor";
import {
  ESTADO_PRE,
  ACTIVOS_PRE,
  TEXTO_PRE,
  TEXTO_ACCION,
  usePrestamosCola,
  encolarAccionPrestamo,
  procesarPrestamos,
  reenviarAccionPrestamo,
  reintentarVerificacionPrestamo,
  descartarAccionPrestamo,
} from "../../offline/prestamoQueue";

const C = {
  card: "#FFFFFF",
  border: "#E4E9F0",
  title: "#0B1F3B",
  text: "#52616B",
  muted: "#8A96A3",
  accent: "#0A6ED1",
  accentSoft: "#EAF3FC",
  purple: "#6D28D9",
  purpleSoft: "#F3E8FF",
  green: "#2E7D32",
  greenSoft: "#E8F5E9",
  amber: "#B26A00",
  amberSoft: "#FDF4E3",
  red: "#C62828",
  redSoft: "#FDECEC",
  gray: "#6B7280",
  graySoft: "#F1F3F5",
};

const ESTILO_COLA = {
  PENDIENTE: { color: C.gray, bg: C.graySoft, icon: "cloud-upload-outline" },
  ENVIANDO: { color: C.accent, bg: C.accentSoft, icon: "sync-outline" },
  CONFIRMANDO: { color: C.accent, bg: C.accentSoft, icon: "search-outline" },
  HECHO: { color: C.green, bg: C.greenSoft, icon: "checkmark-circle" },
  ERROR: { color: C.red, bg: C.redSoft, icon: "close-circle" },
  SIN_CONFIRMAR: { color: C.amber, bg: C.amberSoft, icon: "help-circle" },
};

/* ---------- Estado de una acción en la cola ---------- */
function EstadoCola({ item }) {
  const est = ESTILO_COLA[item.estado] || ESTILO_COLA.PENDIENTE;
  const reenviar = () =>
    Alert.alert(
      "Reenviar",
      item.estado === ESTADO_PRE.SIN_CONFIRMAR
        ? "No se pudo confirmar si SAP lo registró. Revísalo en SAP antes de reenviar para no duplicar."
        : "Se enviará de nuevo a SAP.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Reenviar",
          style: "destructive",
          onPress: async () => {
            await reenviarAccionPrestamo(item.id);
            procesarPrestamos();
          },
        },
      ]
    );
  const descartar = () =>
    Alert.alert("Descartar", "Se quita de la cola. No se hace nada en SAP.", [
      { text: "Cancelar", style: "cancel" },
      { text: "Descartar", style: "destructive", onPress: () => descartarAccionPrestamo(item.id) },
    ]);

  return (
    <View>
      <View style={[st.cola, { backgroundColor: est.bg }]}>
        {[ESTADO_PRE.ENVIANDO, ESTADO_PRE.CONFIRMANDO].includes(item.estado) ? (
          <ActivityIndicator size="small" color={est.color} />
        ) : (
          <Ionicons name={est.icon} size={16} color={est.color} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={[st.colaTitle, { color: est.color }]}>
            {TEXTO_ACCION[item.accion]} · {TEXTO_PRE[item.estado]}
            {item.estado === ESTADO_PRE.HECHO && item.documento ? ` · ${item.documento}` : ""}
          </Text>
          {!!item.error && (
            <Text style={[st.colaDetail, { color: est.color }]} numberOfLines={4}>
              {item.error}
            </Text>
          )}
        </View>
      </View>
      {[ESTADO_PRE.ERROR, ESTADO_PRE.SIN_CONFIRMAR].includes(item.estado) && (
        <View style={st.actions}>
          {item.estado === ESTADO_PRE.SIN_CONFIRMAR && (
            <TouchableOpacity
              style={st.actionBtn}
              onPress={async () => {
                await reintentarVerificacionPrestamo(item.id);
                procesarPrestamos();
              }}
            >
              <Text style={st.actionText}>Verificar otra vez</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={st.actionBtn} onPress={reenviar}>
            <Text style={st.actionText}>Reenviar</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[st.actionBtn, { borderColor: C.red }]} onPress={descartar}>
            <Text style={[st.actionText, { color: C.red }]}>Descartar</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

/* ---------- Un préstamo con su recorrido ---------- */
function TarjetaPrestamo({ p, accionEnCola, onDecidir }) {
  const ui = LOAN_UI[p.loanstatus] || LOAN_UI.SOLICITADO;
  const [abierto, setAbierto] = useState(p.loanstatus !== "DEVUELTO");
  const puedeDecidir = !accionEnCola && p.loanstatus === "EN_PRESTAMO";
  const reintentarDevolucion = !accionEnCola && p.loanstatus === "POR_DEVOLVER";

  return (
    <View style={st.loan}>
      <TouchableOpacity activeOpacity={0.8} onPress={() => setAbierto((x) => !x)}>
        <View style={st.loanTop}>
          <View style={{ flex: 1 }}>
            <Text style={st.loanTitle} numberOfLines={2}>
              {p.maktx || p.matnr}
            </Text>
            <Text style={st.loanSub}>
              {p.matnr} · {p.qty} {p.uom} · Préstamo {p.loandoc}
            </Text>
          </View>
          <Ionicons name={abierto ? "chevron-up" : "chevron-down"} size={18} color={C.muted} />
        </View>
        <View style={[st.pill, { backgroundColor: ui.bg }]}>
          <Ionicons name={ui.icon} size={13} color={ui.color} />
          <Text style={[st.pillText, { color: ui.color }]}>{p.loanstatustext || ui.texto}</Text>
        </View>
      </TouchableOpacity>

      {abierto && (
        <View style={st.steps}>
          {p.steps.map((s) => {
            const ok = s.status === "DONE";
            return (
              <View key={s.seq} style={st.step}>
                <Ionicons
                  name={ok ? "checkmark-circle" : "ellipse-outline"}
                  size={16}
                  color={ok ? C.green : C.muted}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[st.stepText, !ok && { color: C.muted }]}>{s.texto}</Text>
                  <Text style={st.stepSub}>
                    {s.statustext}
                    {s.docno ? ` · ${s.doctype} ${s.docno}` : ""}
                    {s.fecha ? ` · ${s.fecha}` : ""}
                  </Text>
                  {!!s.usuario && <Text style={st.stepSub}>{s.usuario}</Text>}
                </View>
              </View>
            );
          })}
        </View>
      )}

      {!!accionEnCola && <EstadoCola item={accionEnCola} />}

      {puedeDecidir && (
        <View>
          <Text style={st.ask}>¿La refacción era la causa de la falla?</Text>
          <View style={st.decision}>
            <TouchableOpacity style={[st.decBtn, { backgroundColor: C.green }]} onPress={() => onDecidir(p, "ERA_CAUSA")}>
              <Ionicons name="checkmark-circle-outline" size={17} color="#fff" />
              <Text style={st.decText}>Sí · se queda</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[st.decBtn, { backgroundColor: C.amber }]} onPress={() => onDecidir(p, "NO_ERA_CAUSA")}>
              <Ionicons name="return-up-back-outline" size={17} color="#fff" />
              <Text style={st.decText}>No · devolver</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {reintentarDevolucion && (
        <TouchableOpacity style={[st.secondaryBtn, { marginTop: 10 }]} onPress={() => onDecidir(p, "NO_ERA_CAUSA")}>
          <Ionicons name="refresh" size={16} color={C.accent} />
          <Text style={st.secondaryText}>Crear el retiro de devolución</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

/* ---------- Modal: elegir la refacción ---------- */
function ModalSolicitar({ visible, onClose, onConfirmar }) {
  const [paso, setPaso] = useState("categoria"); // categoria | material | cantidad
  const [categorias, setCategorias] = useState([]);
  const [materiales, setMateriales] = useState([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState("");
  const [buscar, setBuscar] = useState("");
  const [categoria, setCategoria] = useState(null);
  const [material, setMaterial] = useState(null);
  const [manual, setManual] = useState("");
  const [cantidad, setCantidad] = useState("1");

  useEffect(() => {
    if (!visible) return;
    setPaso("categoria");
    setBuscar("");
    setMaterial(null);
    setManual("");
    setCantidad("1");
    setError("");
    setCargando(true);
    fetchCategoriasMantto()
      .then(setCategorias)
      .catch((e) => setError(mensajeSap(e)))
      .finally(() => setCargando(false));
  }, [visible]);

  const elegirCategoria = async (cat) => {
    setCategoria(cat);
    setPaso("material");
    setBuscar("");
    setError("");
    setCargando(true);
    try {
      setMateriales(await fetchMaterialesBom(cat.zeinr));
    } catch (e) {
      setMateriales([]);
      setError(mensajeSap(e));
    } finally {
      setCargando(false);
    }
  };

  const filtrar = (arr, campos) => {
    const q = buscar.trim().toLowerCase();
    if (!q) return arr;
    return arr.filter((x) => campos.some((c) => String(x[c] || "").toLowerCase().includes(q)));
  };

  const confirmar = () => {
    const q = parseFloat(String(cantidad).replace(",", "."));
    if (Number.isNaN(q) || q <= 0) {
      Alert.alert("Cantidad", "Indica una cantidad mayor a cero.");
      return;
    }
    onConfirmar({ matnr: material.matnr, descripcion: material.descripcion, qty: q });
  };

  const titulo =
    paso === "categoria" ? "¿Qué tipo de refacción?" : paso === "material" ? categoria?.zeinr : "Cantidad a pedir";

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={st.modalBg} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={st.modal}>
          <View style={st.modalHead}>
            {paso !== "categoria" ? (
              <TouchableOpacity onPress={() => setPaso(paso === "cantidad" ? "material" : "categoria")} hitSlop={10}>
                <Ionicons name="chevron-back" size={22} color={C.title} />
              </TouchableOpacity>
            ) : (
              <View style={{ width: 22 }} />
            )}
            <Text style={st.modalTitle} numberOfLines={1}>
              {titulo}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color={C.title} />
            </TouchableOpacity>
          </View>

          {paso !== "cantidad" && (
            <TextInput
              style={st.search}
              placeholder={paso === "categoria" ? "Buscar categoría" : "Buscar material o descripción"}
              placeholderTextColor={C.muted}
              value={buscar}
              onChangeText={setBuscar}
            />
          )}

          {!!error && <Text style={st.error}>{error}</Text>}
          {cargando && <ActivityIndicator style={{ marginVertical: 16 }} color={C.accent} />}

          {paso === "categoria" && !cargando && (
            <>
              <FlatList
                data={filtrar(categorias, ["zeinr"])}
                keyExtractor={(x) => x.zeinr}
                style={{ maxHeight: 360 }}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => (
                  <TouchableOpacity style={st.row} onPress={() => elegirCategoria(item)}>
                    <Ionicons name="pricetags-outline" size={16} color={C.accent} />
                    <Text style={st.rowText}>{item.zeinr}</Text>
                    <Ionicons name="chevron-forward" size={16} color={C.muted} />
                  </TouchableOpacity>
                )}
                ListEmptyComponent={<Text style={st.empty}>Sin categorías.</Text>}
              />
              <Text style={st.manualLabel}>¿Ya sabes el número de material?</Text>
              <View style={st.manualRow}>
                <TextInput
                  style={[st.search, { flex: 1, marginBottom: 0 }]}
                  placeholder="Ej. 203-5001226"
                  placeholderTextColor={C.muted}
                  autoCapitalize="characters"
                  value={manual}
                  onChangeText={setManual}
                />
                <TouchableOpacity
                  style={[st.manualBtn, !manual.trim() && { opacity: 0.5 }]}
                  disabled={!manual.trim()}
                  onPress={() => {
                    setMaterial({ matnr: manual.trim().toUpperCase(), descripcion: "" });
                    setPaso("cantidad");
                  }}
                >
                  <Text style={st.manualBtnText}>Usar</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {paso === "material" && !cargando && (
            <FlatList
              data={filtrar(materiales, ["matnr", "descripcion"])}
              keyExtractor={(x) => x.matnr}
              style={{ maxHeight: 420 }}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={st.row}
                  onPress={() => {
                    setMaterial(item);
                    setPaso("cantidad");
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={st.rowText}>{item.descripcion || item.matnr}</Text>
                    <Text style={st.rowSub}>{item.matnr}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={C.muted} />
                </TouchableOpacity>
              )}
              ListEmptyComponent={<Text style={st.empty}>Sin materiales en esta categoría.</Text>}
            />
          )}

          {paso === "cantidad" && material && (
            <View>
              <View style={st.selBox}>
                <Text style={st.selTitle}>{material.descripcion || material.matnr}</Text>
                <Text style={st.rowSub}>{material.matnr}</Text>
              </View>
              <Text style={st.manualLabel}>Cantidad</Text>
              <TextInput
                style={[st.search, { fontSize: 18, fontWeight: "800", textAlign: "center" }]}
                keyboardType="decimal-pad"
                value={cantidad}
                onChangeText={setCantidad}
              />
              <Text style={st.hint}>
                Se crea la solicitud de préstamo en SAP. Almacén la surte o, si no hay stock, el MRP la abastece. Si no hay
                conexión, se guarda y se envía sola después.
              </Text>
              <TouchableOpacity style={st.primaryBtn} onPress={confirmar}>
                <Ionicons name="paper-plane-outline" size={18} color="#fff" />
                <Text style={st.primaryText}>Pedir en préstamo</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/* ---------- Sección completa ---------- */
export default function PrestamoSeccion({ aviso }) {
  const { user } = useAuth();
  const avisoN = sinCeros(aviso);
  const nombre = String(
    user?.name || user?.nombre || user?.displayName || user?.given_name || user?.email || user?.correo || ""
  ).trim();

  const cola = usePrestamosCola();
  const [prestamos, setPrestamos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [modal, setModal] = useState(false);

  const cargar = useCallback(
    async (force = false) => {
      if (!avisoN) return;
      setCargando(true);
      try {
        setPrestamos(await fetchPrestamosAviso(avisoN, { force }));
      } catch (e) {
        console.log("[PRESTAMOS] error", e?.message);
      } finally {
        setCargando(false);
      }
    },
    [avisoN]
  );

  useEffect(() => {
    cargar();
  }, [cargar]);

  useFocusEffect(
    useCallback(() => {
      if (globalThis.__PRESTAMO_HECHO__) {
        globalThis.__PRESTAMO_HECHO__ = false;
        cargar(true);
      }
    }, [cargar])
  );

  const colaAviso = useMemo(() => Object.values(cola).filter((c) => c.aviso === avisoN), [cola, avisoN]);

  // Cuando una acción de este aviso queda registrada, se vuelve a leer de SAP
  const nHechas = colaAviso.filter((c) => c.estado === ESTADO_PRE.HECHO).length;
  useEffect(() => {
    if (nHechas) cargar(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nHechas]);

  // Solicitudes de préstamo que aún no aparecen en SAP
  const solicitudesEnCola = colaAviso.filter(
    (c) => c.accion === "PRESTAMO" && (c.estado !== ESTADO_PRE.HECHO || !prestamos.some((p) => p.loandoc === c.documento))
  );
  const accionDe = (p) =>
    colaAviso.find(
      (c) =>
        c.loandoc === p.loandoc &&
        c.accion !== "PRESTAMO" &&
        (c.estado !== ESTADO_PRE.HECHO || ["EN_PRESTAMO", "POR_DEVOLVER"].includes(p.loanstatus))
    );

  const pedir = async ({ matnr, descripcion, qty }) => {
    setModal(false);
    const r = await encolarAccionPrestamo({
      accion: "PRESTAMO",
      aviso: avisoN,
      matnr,
      descripcion,
      qty,
      usuario: nombre,
      loandocsAntes: prestamos.map((p) => p.loandoc),
    });
    if (!r.ok && r.item?.estado !== "SIN_USUARIO") {
      Alert.alert("Ya en proceso", "Ya hay una solicitud de préstamo de ese material para este aviso.");
      return;
    }
    procesarPrestamos();
  };

  const decidir = (p, accion) => {
    const si = accion === "ERA_CAUSA";
    Alert.alert(
      si ? "La refacción era la causa" : "La refacción no era la causa",
      si
        ? "La pieza se queda instalada. Después continúa con la orden y la cotización."
        : "Se registrará la devolución y se creará el retiro para que la pieza regrese al almacén.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Confirmar",
          onPress: async () => {
            await encolarAccionPrestamo({
              accion,
              aviso: avisoN,
              matnr: p.matnr,
              descripcion: p.maktx,
              loandoc: p.loandoc,
              loanitem: p.loanitem,
              usuario: nombre,
            });
            procesarPrestamos();
          },
        },
      ]
    );
  };

  return (
    <View style={st.card}>
      <View style={st.head}>
        <View style={st.headIcon}>
          <Ionicons name="flask-outline" size={18} color={C.purple} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.title}>Préstamo de refacción</Text>
          <Text style={st.subtitle}>Pide la pieza a almacén para probar si es la causa antes de cotizar.</Text>
        </View>
        <TouchableOpacity onPress={() => cargar(true)} hitSlop={10}>
          {cargando ? <ActivityIndicator size="small" color={C.accent} /> : <Ionicons name="refresh" size={18} color={C.accent} />}
        </TouchableOpacity>
      </View>

      {solicitudesEnCola.map((c) => (
        <View key={c.id} style={st.loan}>
          <Text style={st.loanTitle}>{c.descripcion || c.matnr}</Text>
          <Text style={st.loanSub}>
            {c.matnr} · {c.qty}
          </Text>
          <EstadoCola item={c} />
        </View>
      ))}

      {prestamos.map((p) => (
        <TarjetaPrestamo key={p.key} p={p} accionEnCola={accionDe(p)} onDecidir={decidir} />
      ))}

      {!cargando && !prestamos.length && !solicitudesEnCola.length && (
        <Text style={st.empty}>Este aviso no tiene préstamos.</Text>
      )}

      <TouchableOpacity style={st.secondaryBtn} onPress={() => setModal(true)}>
        <Ionicons name="add-circle-outline" size={18} color={C.accent} />
        <Text style={st.secondaryText}>Pedir refacción en préstamo</Text>
      </TouchableOpacity>

      <ModalSolicitar visible={modal} onClose={() => setModal(false)} onConfirmar={pedir} />
    </View>
  );
}

const st = StyleSheet.create({
  card: {
    backgroundColor: C.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.border,
    padding: 14,
    marginBottom: 12,
  },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginBottom: 8 },
  headIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: C.purpleSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 15, fontWeight: "800", color: C.title },
  subtitle: { fontSize: 12, color: C.text, marginTop: 2 },
  loan: { borderWidth: 1, borderColor: C.border, borderRadius: 12, padding: 12, marginTop: 10 },
  loanTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  loanTitle: { fontSize: 14, fontWeight: "800", color: C.title },
  loanSub: { fontSize: 12, color: C.text, marginTop: 2 },
  pill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 8,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  pillText: { fontSize: 12, fontWeight: "800" },
  steps: { marginTop: 10, gap: 8 },
  step: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  stepText: { fontSize: 13, fontWeight: "700", color: C.title },
  stepSub: { fontSize: 11, color: C.text, marginTop: 1 },
  ask: { marginTop: 12, fontSize: 13, fontWeight: "800", color: C.title },
  decision: { flexDirection: "row", gap: 8, marginTop: 8 },
  decBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 42,
    borderRadius: 10,
  },
  decText: { color: "#fff", fontWeight: "800", fontSize: 13 },
  cola: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10, padding: 8, borderRadius: 10 },
  colaTitle: { fontSize: 12, fontWeight: "800" },
  colaDetail: { fontSize: 12, marginTop: 2 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  actionBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: C.accent },
  actionText: { color: C.accent, fontWeight: "700" },
  empty: { fontSize: 13, color: C.text, marginTop: 6 },
  secondaryBtn: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: C.accent,
    backgroundColor: C.accentSoft,
  },
  secondaryText: { color: C.accent, fontWeight: "800" },
  modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "flex-end" },
  modal: {
    backgroundColor: C.card,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    paddingBottom: 32,
    maxHeight: "85%",
  },
  modalHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  modalTitle: { flex: 1, textAlign: "center", fontSize: 16, fontWeight: "800", color: C.title, marginHorizontal: 8 },
  search: {
    height: 42,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 14,
    color: C.title,
    backgroundColor: "#FAFBFC",
    marginBottom: 10,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  rowText: { flex: 1, fontSize: 14, color: C.title, fontWeight: "600" },
  rowSub: { fontSize: 12, color: C.text, marginTop: 2 },
  error: { color: C.red, fontSize: 12, marginBottom: 8 },
  manualLabel: { marginTop: 14, marginBottom: 6, fontSize: 13, fontWeight: "800", color: C.title },
  manualRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  manualBtn: { height: 42, paddingHorizontal: 16, borderRadius: 10, backgroundColor: C.accent, justifyContent: "center" },
  manualBtnText: { color: "#fff", fontWeight: "800" },
  selBox: { padding: 12, borderRadius: 12, backgroundColor: C.accentSoft },
  selTitle: { fontSize: 14, fontWeight: "800", color: C.title },
  hint: { fontSize: 12, color: C.text, marginBottom: 12 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 48,
    borderRadius: 12,
    backgroundColor: C.accent,
  },
  primaryText: { color: "#fff", fontSize: 15, fontWeight: "800" },
});
