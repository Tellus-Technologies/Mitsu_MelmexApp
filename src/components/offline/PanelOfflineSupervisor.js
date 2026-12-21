// src/components/offline/PanelOfflineSupervisor.js
// Panel en "Avisos de avería" (supervisor): cuántos avisos ya se pueden abrir sin
// internet y si los catálogos (causas, mecánicos, BOM, consumibles) ya están en el
// teléfono. Mismo estilo que el panel de órdenes del mecánico; se colapsa cuando
// ya está todo listo.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, AppState } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { loadAveriaDetailCache } from "../../offline/averiasCache";
import { isOnline, subscribeOnline } from "../../offline/net";
import {
  LIMITE_PRECARGA_AVISOS,
  precargaAvisosEnCurso,
} from "../../services/avisoDetallePrefetch";
import {
  estadoCatalogosSupervisor,
  precargaCatalogosEnCurso,
} from "../../services/catalogosSupervisor";

const enCursoAhora = () => precargaAvisosEnCurso() || precargaCatalogosEnCurso();

async function estadoAvisos(ids) {
  // Solo cuentan los avisos que la precarga descarga (los más recientes de la lista)
  const lista = [...new Set(ids.map((x) => String(x || "").trim()).filter(Boolean))].slice(
    0,
    LIMITE_PRECARGA_AVISOS
  );
  let completos = 0;
  for (const id of lista) {
    try {
      const c = await loadAveriaDetailCache({ averiaid: id });
      if (c?.header) completos++;
    } catch {}
  }
  return { total: lista.length, completos };
}

export default function PanelOfflineSupervisor({ avisoIds = [], correo, onDescargar }) {
  const [estado, setEstado] = useState(null);
  const [activa, setActiva] = useState(enCursoAhora());
  const [online, setOnline] = useState(true);
  // null = automático (colapsado cuando ya está todo listo); true/false = lo que eligió el usuario
  const [abierto, setAbierto] = useState(null);
  const idsKey = avisoIds.join("|");
  const vivo = useRef(true);

  const revisar = useCallback(async () => {
    const [av, cat] = await Promise.all([
      estadoAvisos(avisoIds),
      estadoCatalogosSupervisor({ correo }),
    ]);
    if (!vivo.current) return;
    setEstado({ ...av, cat });
    setActiva(enCursoAhora());
  }, [idsKey, correo]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    vivo.current = true;
    isOnline().then((v) => vivo.current && setOnline(v)).catch(() => {});
    revisar();
    // Mientras se descarga, se actualiza cada 3 s; si no, cada 20 s
    const t = setInterval(revisar, enCursoAhora() ? 3000 : 20000);
    const unsubNet = subscribeOnline((v) => {
      setOnline(v);
      revisar();
    });
    const app = AppState.addEventListener("change", (st) => st === "active" && revisar());
    return () => {
      vivo.current = false;
      clearInterval(t);
      unsubNet?.();
      app?.remove?.();
    };
  }, [revisar, activa]);

  if (!estado || (!estado.total && !estado.cat?.total)) return null;

  const { total, completos, cat } = estado;
  const avisosOk = completos >= total;
  const catOk = cat.listos >= cat.total;
  const todo = avisosOk && catOk;
  const pasos = total + cat.total;
  const pct = pasos ? Math.round(((completos + cat.listos) / pasos) * 100) : 100;

  const color = todo ? "#067647" : activa ? "#0A6ED1" : online ? "#B54708" : "#B42318";
  const fondo = todo ? "#ECFDF3" : activa ? "#EAF3FC" : online ? "#FFFAEB" : "#FEF3F2";
  const icono = todo ? "cloud-done-outline" : activa ? "cloud-download-outline" : "alert-circle-outline";
  const expandido = abierto ?? !todo;

  if (!expandido) {
    return (
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => setAbierto(true)}
        style={[s.mini, { backgroundColor: fondo, borderColor: color }]}
      >
        <Ionicons name={icono} size={16} color={color} />
        <Text style={[s.miniTxt, { color }]} numberOfLines={1}>
          {todo ? "Listo sin internet" : activa ? `Descargando… ${pct}%` : `Sin internet: ${pct}%`}
        </Text>
        <Ionicons name="chevron-down" size={16} color={color} />
      </TouchableOpacity>
    );
  }

  return (
    <View style={[s.box, { backgroundColor: fondo, borderColor: color }]}>
      <Ionicons name={icono} size={20} color={color} />
      <View style={{ flex: 1 }}>
        <Text style={[s.titulo, { color }]}>
          {todo
            ? "Todo listo para trabajar sin internet"
            : activa
              ? `Descargando para usar sin internet… ${pct}%`
              : "Falta descargar para trabajar sin internet"}
        </Text>
        <View style={s.barra}>
          <View style={[s.relleno, { width: `${pct}%`, backgroundColor: color }]} />
        </View>
        <Text style={s.texto}>
          <Text style={s.b}>Avisos:</Text> {completos} de {total} guardados.{"  "}
          <Text style={s.b}>Catálogos:</Text>{" "}
          {catOk ? "causas, mecánicos, BOM y consumibles listos." : `faltan ${cat.faltan.join(", ")}.`}
          {!todo && !online ? " Lo que falta se descargará al tener señal." : ""}
        </Text>
      </View>
      {!todo && online && !activa && onDescargar ? (
        <TouchableOpacity style={[s.btn, { borderColor: color }]} onPress={onDescargar}>
          <Text style={[s.btnTxt, { color }]}>Descargar</Text>
        </TouchableOpacity>
      ) : null}
      <TouchableOpacity onPress={() => setAbierto(false)} hitSlop={10} style={{ alignSelf: "flex-start" }}>
        <Ionicons name="chevron-up" size={18} color={color} />
      </TouchableOpacity>
    </View>
  );
}

const s = StyleSheet.create({
  box: { flexDirection: "row", gap: 10, alignItems: "flex-start", borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 10 },
  titulo: { fontWeight: "700", fontSize: 14 },
  texto: { fontSize: 12.5, color: "#475467", marginTop: 4, lineHeight: 17 },
  b: { fontWeight: "700", color: "#344054" },
  barra: { height: 6, backgroundColor: "#E4E7EC", borderRadius: 3, marginTop: 6, overflow: "hidden" },
  relleno: { height: 6, borderRadius: 3 },
  btn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, alignSelf: "center" },
  btnTxt: { fontWeight: "700", fontSize: 12.5 },
  mini: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 8 },
  miniTxt: { fontWeight: "700", fontSize: 12.5, flexShrink: 1 },
});
