// src/components/conFuncion.js
// Envuelve una pantalla: si su funcionalidad está apagada (src/config/funciones.js)
// muestra "No disponible" en lugar de la pantalla. Cubre la entrada por enlace
// directo o por una notificación, aunque el menú ya no muestre la opción.
import React from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { funcionActiva } from "../config/funciones";

function NoDisponible() {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "#F4F6F9" }}>
      <Ionicons name="lock-closed-outline" size={44} color="#63718B" />
      <Text style={{ marginTop: 12, fontSize: 18, fontWeight: "800", color: "#0B1F3B" }}>
        No disponible
      </Text>
      <Text style={{ marginTop: 6, textAlign: "center", color: "#63718B", fontWeight: "600" }}>
        Esta función todavía no está habilitada.
      </Text>
      <TouchableOpacity
        onPress={() => (router.canGoBack() ? router.back() : router.replace("/inicio"))}
        style={{ marginTop: 18, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: "#0A6ED1" }}
      >
        <Text style={{ color: "#fff", fontWeight: "800" }}>Regresar</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function conFuncion(clave, Pantalla) {
  function PantallaConFuncion(props) {
    if (!funcionActiva(clave)) return <NoDisponible />;
    return <Pantalla {...props} />;
  }
  PantallaConFuncion.displayName = `conFuncion(${clave})`;
  return PantallaConFuncion;
}
