// src/components/teclado/ScrollConTeclado.js
// ScrollView que se recorre solo para que el campo donde se escribe quede ARRIBA del
// teclado (react-native-keyboard-controller). Mismas props que ScrollView.
// Los ScrollView horizontales se quedan como ScrollView normal.
import React, { forwardRef } from "react";
import { Platform, ScrollView as RNScrollView } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";

const ScrollConTeclado = forwardRef(function ScrollConTeclado(
  {
    horizontal,
    keyboardShouldPersistTaps,
    keyboardDismissMode,
    bottomOffset = 32,
    ...props
  },
  ref,
) {
  if (horizontal) {
    return (
      <RNScrollView
        ref={ref}
        horizontal
        keyboardShouldPersistTaps={keyboardShouldPersistTaps ?? "handled"}
        {...props}
      />
    );
  }
  return (
    <KeyboardAwareScrollView
      ref={ref}
      bottomOffset={bottomOffset}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps ?? "handled"}
      // Sin barra "Listo": el teclado se baja al deslizar la pantalla o al
      // tocar fuera del campo.
      keyboardDismissMode={
        keyboardDismissMode ?? (Platform.OS === "ios" ? "interactive" : "on-drag")
      }
      {...props}
    />
  );
});

export default ScrollConTeclado;
