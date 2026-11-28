// src/components/dispositivo/AvisoDispositivo.js
// Aviso en el inicio cuando el teléfono tiene poca RAM, poco espacio o Android antiguo.
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ajustesDispositivo, avisoDispositivo, evaluarDispositivo } from "../../offline/perfilDispositivo";

export default function AvisoDispositivo({ style }) {
  const [aviso, setAviso] = useState(() => avisoDispositivo(ajustesDispositivo()));

  useEffect(() => {
    let vivo = true;
    // Re-evalúa al mostrar el inicio (el espacio libre cambia con el uso)
    evaluarDispositivo()
      .then((p) => vivo && setAviso(avisoDispositivo(p)))
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, []);

  if (!aviso) return null;
  const color = aviso.critico ? "#B42318" : "#B45309";
  const fondo = aviso.critico ? "#FEF3F2" : "#FFFAEB";

  return (
    <View style={[s.box, { backgroundColor: fondo, borderColor: color }, style]}>
      <Ionicons name={aviso.critico ? "alert-circle-outline" : "warning-outline"} size={20} color={color} />
      <View style={{ flex: 1 }}>
        <Text style={[s.titulo, { color }]}>{aviso.titulo}</Text>
        <Text style={s.texto}>{aviso.texto}</Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  box: {
    flexDirection: "row",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginHorizontal: 16,
    marginTop: 12,
  },
  titulo: { fontWeight: "700", fontSize: 14, marginBottom: 2 },
  texto: { fontSize: 13, color: "#344054", lineHeight: 18 },
});
