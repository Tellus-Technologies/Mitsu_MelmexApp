// Componentes planeados de una orden de reparación (SM05).
// El supervisor ya definió qué piezas lleva la orden: aquí el mecánico solo
// confirma cuáles usó (y cuánto). Lo marcado se consume junto con los
// consumibles al notificar. Si necesitó algo extra, usa "Agregar consumible".
// Offline: usa la misma caché de componentes por operación que el detalle.
import React, { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import NetInfo from "@react-native-community/netinfo";
import {
  cargarComponentes,
  componentesFrescos,
  fetchComponentes,
} from "../../../../../src/offline/componentesTecnicoCache";

const txt = (v) => String(v ?? "").trim();

function claveComponente(c, activity, idx) {
  return `${activity}-${txt(c?.ResItem || c?.Item || c?.ReservItem) || idx}-${txt(c?.Material)}`;
}

function aRenglon(c, activity, idx) {
  const planeada = txt(c?.RequirementQuantity ?? c?.Quantity ?? "");
  return {
    key: claveComponente(c, activity, idx),
    Activity: activity,
    Material: txt(c?.Material),
    Descripcion: txt(c?.MatlDesc || c?.ShortText || c?.Material) || "Sin descripción",
    Planeada: planeada,
    Cantidad: planeada,
    Unidad: txt(c?.RequirementQuantityUnit || c?.BaseUnit || c?.Unit || c?.RequirementQuantityUnitIso),
    usado: true, // es el plan del supervisor: por defecto se consume
  };
}

async function componentesDeOperacion(orderId, activity, online, actividades = []) {
  if (online && !(await componentesFrescos(orderId, activity))) {
    try {
      // La primera operación trae los materiales de toda la orden; las demás ya salen guardadas
      return await fetchComponentes(orderId, activity, actividades);
    } catch {}
  }
  return cargarComponentes(orderId, activity);
}

export default function ComponentesReparacion({ orderId, operaciones, value, onChange, FIORI }) {
  const [rows, setRows] = useState(Array.isArray(value) ? value : []);
  const [cargando, setCargando] = useState(true);
  const valorInicial = useRef(Array.isArray(value) ? value : []);

  const actividades = Array.from(
    new Set(
      (Array.isArray(operaciones) ? operaciones : [])
        .map((op) => txt(op?.activity || op?.Activity))
        .filter(Boolean),
    ),
  );
  const firmaActividades = actividades.join(",");

  useEffect(() => {
    let vivo = true;
    (async () => {
      if (!orderId || !actividades.length) {
        setCargando(false);
        return;
      }
      setCargando(true);
      const net = await NetInfo.fetch().catch(() => null);
      const online = !!(net?.isConnected && net?.isInternetReachable !== false);

      const nuevos = [];
      for (const act of actividades) {
        const lista = await componentesDeOperacion(orderId, act, online, actividades);
        (Array.isArray(lista) ? lista : []).forEach((c, idx) => {
          const r = aRenglon(c, act, idx);
          if (r.Material) nuevos.push(r); // sin material (texto libre) no se puede consumir
        });
      }

      // Respeta lo que el mecánico ya había marcado (pendiente de firma / reapertura)
      const previos = new Map(valorInicial.current.map((r) => [r.key, r]));
      const combinados = nuevos.map((r) =>
        previos.has(r.key)
          ? { ...r, usado: !!previos.get(r.key).usado, Cantidad: txt(previos.get(r.key).Cantidad) }
          : r,
      );
      if (!vivo) return;
      setRows(combinados);
      onChange?.(combinados);
      setCargando(false);
    })();
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, firmaActividades]);

  const actualizar = (key, cambios) => {
    setRows((prev) => {
      const next = prev.map((r) => (r.key === key ? { ...r, ...cambios } : r));
      onChange?.(next);
      return next;
    });
  };

  const usados = rows.filter((r) => r.usado).length;
  const c = FIORI || {};

  return (
    <View style={[s.card, { borderColor: c.border || "#D0D5DD" }]}>
      <View style={s.head}>
        <Ionicons name="construct-outline" size={18} color="#C2410C" />
        <Text style={s.titulo}>Componentes de la reparación</Text>
        {!cargando && rows.length > 0 ? (
          <Text style={s.contador}>
            {usados}/{rows.length} usados
          </Text>
        ) : null}
      </View>
      <Text style={[s.ayuda, { color: c.textMuted || "#667085" }]}>
        Piezas planeadas por el supervisor. Desmarca las que no usaste o ajusta la cantidad.
        Si necesitaste algo más, agrégalo abajo en consumibles.
      </Text>

      {cargando ? (
        <View style={s.centro}>
          <ActivityIndicator />
          <Text style={[s.ayuda, { marginTop: 6 }]}>Cargando componentes…</Text>
        </View>
      ) : rows.length === 0 ? (
        <Text style={[s.ayuda, { fontStyle: "italic" }]}>
          Esta orden no trae componentes planeados (o no están guardados en el teléfono).
        </Text>
      ) : (
        rows.map((r) => (
          <View key={r.key} style={[s.renglon, !r.usado && { opacity: 0.55 }]}>
            <TouchableOpacity
              onPress={() => actualizar(r.key, { usado: !r.usado })}
              hitSlop={8}
              style={s.check}
            >
              <Ionicons
                name={r.usado ? "checkbox" : "square-outline"}
                size={24}
                color={r.usado ? "#16A34A" : "#98A2B3"}
              />
            </TouchableOpacity>

            <View style={{ flex: 1 }}>
              <Text style={s.desc} numberOfLines={2}>
                {r.Descripcion}
              </Text>
              <Text style={s.sub}>
                {r.Material} · Planeado: {r.Planeada || "—"} {r.Unidad}
              </Text>
            </View>

            <View style={s.cantWrap}>
              <TextInput
                value={r.Cantidad}
                editable={r.usado}
                keyboardType="decimal-pad"
                onChangeText={(t) => actualizar(r.key, { Cantidad: t.replace(",", ".") })}
                style={[s.cant, !r.usado && { backgroundColor: "#F2F4F7" }]}
              />
              <Text style={s.unidad}>{r.Unidad}</Text>
            </View>
          </View>
        ))
      )}
    </View>
  );
}

/** Componentes marcados como usados, en el formato de consumibles (Material/Cantidad/Unidad) */
export function componentesComoConsumibles(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r?.usado && Number(r?.Cantidad) > 0 && txt(r?.Material) && txt(r?.Unidad))
    .map((r) => ({
      Material: txt(r.Material),
      Descripcion: txt(r.Descripcion),
      Cantidad: txt(r.Cantidad),
      Unidad: txt(r.Unidad),
      Origen: "COMPONENTE",
    }));
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 12, backgroundColor: "#FFF7ED" },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  titulo: { fontSize: 15, fontWeight: "800", color: "#9A3412", flex: 1 },
  contador: { fontSize: 12, fontWeight: "800", color: "#16A34A" },
  ayuda: { fontSize: 12, marginTop: 4, color: "#667085" },
  centro: { alignItems: "center", paddingVertical: 12 },
  renglon: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: "#FED7AA",
    marginTop: 8,
  },
  check: { paddingRight: 2 },
  desc: { fontSize: 13.5, fontWeight: "700", color: "#101828" },
  sub: { fontSize: 12, color: "#667085", marginTop: 2 },
  cantWrap: { alignItems: "center", width: 74 },
  cant: {
    width: 70,
    borderWidth: 1,
    borderColor: "#D0D5DD",
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 6,
    textAlign: "center",
    fontWeight: "800",
    backgroundColor: "#fff",
  },
  unidad: { fontSize: 11, color: "#667085", marginTop: 2 },
});
