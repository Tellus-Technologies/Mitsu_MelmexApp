// src/components/teclado/ScrollConTeclado.js
// ScrollView que se recorre solo para que el campo donde se escribe quede ARRIBA del
// teclado (react-native-keyboard-controller). Mismas props que ScrollView.
// Los ScrollView horizontales se quedan como ScrollView normal.
import React, { forwardRef } from "react";
import { ScrollView as RNScrollView } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";

const ScrollConTeclado = forwardRef(function ScrollConTeclado(
  { horizontal, keyboardShouldPersistTaps, bottomOffset = 32, ...props },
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
      {...props}
    />
  );
});

export default ScrollConTeclado;
