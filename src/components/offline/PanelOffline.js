// src/components/offline/PanelOffline.js
// Panel en "Órdenes asignadas": cuántas de las órdenes mostradas ya se pueden abrir sin
// internet, si la descarga sigue en curso y qué falta. Avisa también cuando el periodo
// elegido NO se guarda en el teléfono.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, AppState } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { estadoOrdenesOffline, precargaEnCurso } from "../../offline/estadoOffline";
import { subscribeBootstrapSync } from "../../offline/bootstrapSyncTecnico";
import { buildOfflineWindow } from "../../offline/ordenesTecnicoCache";

const fmt = (d) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;

export default function PanelOffline({ orderIds = [], enVentana = true, online = true, onDescargar, onEstado }) {
  const [estado, setEstado] = useState(null);
  const [activa, setActiva] = useState(precargaEnCurso());
  const idsKey = orderIds.join("|");
  const vivo = useRef(true);

  const revisar = useCallback(async () => {
    const e = await estadoOrdenesOffline(orderIds);
    if (!vivo.current) return;
    setEstado(e);
    setActiva(precargaEnCurso());
    onEstado?.(e);
  }, [idsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    vivo.current = true;
    revisar();
    // Mientras se descarga, se actualiza cada 3 s; si no, cada 20 s
    const t = setInterval(revisar, precargaEnCurso() ? 3000 : 20000);
    const unsub = subscribeBootstrapSync(() => revisar());
    const app = AppState.addEventListener("change", (s) => s === "active" && revisar());
    return () => {
      vivo.current = false;
      clearInterval(t);
      unsub?.();
      app?.remove?.();
    };
  }, [revisar, activa]);

  const w = buildOfflineWindow(new Date());
  const ventana = `${fmt(w.start)} al ${fmt(w.end)}`;

  if (!enVentana) {
    return (
      <View style={[s.box, s.info]}>
        <Ionicons name="cloud-offline-outline" size={18} color="#475467" />
        <Text style={s.texto}>
          Este periodo <Text style={s.b}>no se guarda en el teléfono</Text>: solo se puede abrir con internet.
          Para trabajar sin señal se guardan las órdenes del <Text style={s.b}>{ventana}</Text>.
          {estado?.completas ? ` Aun así, ${estado.completas} de estas órdenes sí están guardadas.` : ""}
        </Text>
      </View>
    );
  }

  if (!estado || !estado.total) return null;
  const listas = estado.completas;
  const pct = Math.round((listas / estado.total) * 100);
  const todo = listas === estado.total;
  const color = todo ? "#067647" : activa ? "#0A6ED1" : online ? "#B54708" : "#B42318";
  const fondo = todo ? "#ECFDF3" : activa ? "#EAF3FC" : online ? "#FFFAEB" : "#FEF3F2";

  return (
    <View style={[s.box, { backgroundColor: fondo, borderColor: color }]}>
      <Ionicons name={todo ? "cloud-done-outline" : activa ? "cloud-download-outline" : "alert-circle-outline"} size={20} color={color} />
      <View style={{ flex: 1 }}>
        <Text style={[s.titulo, { color }]}>
          {todo
            ? "Todo listo para trabajar sin internet"
            : activa
              ? `Descargando para usar sin internet… ${listas} de ${estado.total}`
              : `Disponibles sin internet: ${listas} de ${estado.total}`}
        </Text>
        <View style={s.barra}>
          <View style={[s.relleno, { width: `${pct}%`, backgroundColor: color }]} />
        </View>
        <Text style={s.texto}>
          {estado.conMateriales ? `Materiales guardados en ${estado.conMateriales} orden(es). ` : ""}
          {!todo && !online ? "Las órdenes sin la nube verde no se podrán abrir hasta tener señal." : ""}
          {!todo && online && !activa ? "Faltan detalles por descargar." : ""}
          {todo ? `Órdenes del ${ventana}.` : ""}
        </Text>
      </View>
      {!todo && online && !activa && onDescargar ? (
        <TouchableOpacity style={[s.btn, { borderColor: color }]} onPress={onDescargar}>
          <Text style={[s.btnTxt, { color }]}>Descargar</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  box: { flexDirection: "row", gap: 10, alignItems: "flex-start", borderWidth: 1, borderRadius: 12, padding: 12, marginHorizontal: 12, marginTop: 8 },
  info: { backgroundColor: "#F2F4F7", borderColor: "#D0D5DD" },
  titulo: { fontWeight: "700", fontSize: 14 },
  texto: { fontSize: 12.5, color: "#475467", marginTop: 4, lineHeight: 17 },
  b: { fontWeight: "700", color: "#344054" },
  barra: { height: 6, backgroundColor: "#E4E7EC", borderRadius: 3, marginTop: 6, overflow: "hidden" },
  relleno: { height: 6, borderRadius: 3 },
  btn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, alignSelf: "center" },
  btnTxt: { fontWeight: "700", fontSize: 12.5 },
});
