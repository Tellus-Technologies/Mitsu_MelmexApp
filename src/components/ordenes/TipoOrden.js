// src/components/ordenes/TipoOrden.js
// Chip con el tipo de trabajo de la orden y filtro rápido Todas / Preventivo / Reparación.
import React, { useMemo } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TIPOS_ORDEN, tipoDeOrden } from "../../utils/tipoOrden";
import { FUNCIONES } from "../../config/funciones";

/** Chip "🔧 Reparación · SM05" / "🛡 Preventivo · SM02" */
export function ChipTipoOrden({ clase, compacto = false }) {
  const t = tipoDeOrden(clase);
  return (
    <View style={[s.chip, { backgroundColor: t.bg, borderColor: t.border }]}>
      <Ionicons name={`${t.icon}-outline`} size={13} color={t.color} />
      <Text style={[s.chipTxt, { color: t.color }]} numberOfLines={1}>
        {t.key === "otro" ? t.clase || "Orden" : t.label}
        {!compacto && t.key !== "otro" && t.clase ? <Text style={s.chipClase}> · {t.clase}</Text> : null}
      </Text>
    </View>
  );
}

/**
 * Filtro rápido con conteos. `ordenes` = lista sin filtrar por tipo, `getClase(o)` = clase de cada orden.
 * value: "todas" | "preventivo" | "reparacion"
 */
export function FiltroTipoOrden({ ordenes = [], getClase, value = "todas", onChange }) {
  const conteo = useMemo(() => {
    const c = { todas: ordenes.length, preventivo: 0, reparacion: 0 };
    ordenes.forEach((o) => {
      const k = tipoDeOrden(getClase?.(o)).key;
      if (c[k] !== undefined) c[k] += 1;
    });
    return c;
  }, [ordenes, getClase]);

  // "Correctivo" se oculta mientras los avisos (y su flujo de reparación) estén
  // apagados (src/config/funciones.js). Si de todos modos llega alguna orden
  // correctiva de SAP, el botón aparece para poder encontrarla.
  const mostrarCorrectivo = FUNCIONES.avisos || conteo.reparacion > 0;
  const opciones = [
    { key: "todas", label: "Todas", icon: null, color: "#344054" },
    { key: "preventivo", label: TIPOS_ORDEN.preventivo.label, icon: "shield-checkmark-outline", color: TIPOS_ORDEN.preventivo.color },
    ...(mostrarCorrectivo
      ? [{ key: "reparacion", label: TIPOS_ORDEN.reparacion.label, icon: "construct-outline", color: TIPOS_ORDEN.reparacion.color }]
      : []),
  ];

  return (
    <View style={s.filtro}>
      {opciones.map((o) => {
        const activo = value === o.key;
        return (
          <TouchableOpacity
            key={o.key}
            activeOpacity={0.85}
            onPress={() => onChange?.(o.key)}
            style={[s.opcion, activo && { backgroundColor: o.color, borderColor: o.color }]}
          >
            {o.icon ? <Ionicons name={o.icon} size={13} color={activo ? "#fff" : o.color} /> : null}
            <Text style={[s.opcionTxt, { color: activo ? "#fff" : o.color }]} numberOfLines={1}>
              {o.label}
            </Text>
            <View style={[s.conteo, { backgroundColor: activo ? "rgba(255,255,255,0.25)" : "#F2F4F7" }]}>
              <Text style={[s.conteoTxt, { color: activo ? "#fff" : "#344054" }]}>{conteo[o.key] || 0}</Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/** ¿La orden pasa el filtro de tipo? */
export const pasaFiltroTipo = (clase, filtro) => filtro === "todas" || tipoDeOrden(clase).key === filtro;

const s = StyleSheet.create({
  chip: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  chipTxt: { fontSize: 12, fontWeight: "800" },
  chipClase: { fontWeight: "600", opacity: 0.75 },
  filtro: { flexDirection: "row", gap: 6, marginHorizontal: 12, marginTop: 8, marginBottom: 2 },
  opcion: { flexGrow: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3, borderWidth: 1, borderColor: "#D0D5DD", backgroundColor: "#fff", borderRadius: 999, paddingVertical: 6, paddingHorizontal: 7 },
  opcionTxt: { fontSize: 12, fontWeight: "700" },
  conteo: { minWidth: 20, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1, alignItems: "center" },
  conteoTxt: { fontSize: 11.5, fontWeight: "800" },
});
