// src/components/teclado/BarraTeclado.js
// Barra ⌃ ⌄ Listo SOLO mientras el teclado está abierto (al escribir en un campo).
// En el resto de las pantallas no se muestra nada.
import React, { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { KeyboardToolbar } from "react-native-keyboard-controller";

export default function BarraTeclado() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const evMostrar = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const evOcultar = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const a = Keyboard.addListener(evMostrar, (e) => {
      // Teclado físico (simulador/teclado bluetooth): altura casi 0 -> no se muestra la barra
      const alto = e?.endCoordinates?.height ?? 0;
      setVisible(alto > 80);
    });
    const b = Keyboard.addListener(evOcultar, () => setVisible(false));
    return () => {
      a.remove();
      b.remove();
    };
  }, []);

  if (!visible) return null;
  return <KeyboardToolbar doneText="Listo" />;
}
