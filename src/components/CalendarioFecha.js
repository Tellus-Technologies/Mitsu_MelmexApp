// src/components/CalendarioFecha.js
// Calendario de un solo día que SIEMPRE se cierra:
// - Al tocar un día se cierra solo (en iPhone el calendario "inline" no lo hacía).
// - En iPhone hay botón "Listo": iOS no avisa si se toca el día que ya estaba elegido.
// - Ignora el aviso vacío que manda al cerrarse (la fecha 31/12/1969).
import React from "react";
import { Platform, Text, TouchableOpacity, View } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";

const fechaValida = (d) =>
  d instanceof Date && !Number.isNaN(d.getTime()) && d.getFullYear() >= 2000 ? d : null;

export default function CalendarioFecha({
  visible,
  value,
  onSelect,
  onClose,
  minimumDate,
  maximumDate,
}) {
  if (!visible) return null;
  const ios = Platform.OS === "ios";

  const onChange = (e, date) => {
    // Al elegir (o cancelar en Android) el calendario se cierra
    onClose?.();
    if (e?.type && e.type !== "set") return;
    const f = fechaValida(date);
    if (f) onSelect?.(f);
  };

  return (
    <View>
      <DateTimePicker
        value={fechaValida(value) || new Date()}
        mode="date"
        locale="es-MX"
        display={ios ? "inline" : "default"}
        minimumDate={fechaValida(minimumDate) || undefined}
        maximumDate={fechaValida(maximumDate) || undefined}
        onChange={onChange}
      />
      {ios && (
        <TouchableOpacity
          onPress={() => onClose?.()}
          activeOpacity={0.85}
          style={{
            alignSelf: "center",
            paddingHorizontal: 28,
            paddingVertical: 8,
            marginBottom: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "#D0D5DD",
            backgroundColor: "#F2F4F7",
          }}
        >
          <Text style={{ fontWeight: "600", color: "#1D2939" }}>Listo</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}
