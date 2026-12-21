// src/offline/latido.js
// "Latido inteligente" para las colas de envío.
//
// Antes: cada cola revisaba cada 30 s, todo el día, aunque no hubiera nada.
// Ahora:
//  - Sólo late mientras haya algo pendiente; cuando todo se envió, se apaga solo.
//  - Se despierta al guardar algo nuevo, al volver la señal o al abrir la app.
//  - Con la app en segundo plano o sin señal no gasta nada (el evento de red
//    o de "app activa" lo vuelve a despertar).
import { AppState } from "react-native";
import NetInfo from "@react-native-community/netinfo";

const latidos = new Map(); // nombre -> latido

async function hayRed() {
  try {
    const st = await NetInfo.fetch();
    return !!st?.isConnected && st?.isInternetReachable !== false;
  } catch {
    return false;
  }
}

export function crearLatido({ nombre, ms = 30000, hayPendientes, procesar, alProgramar }) {
  let timer = null;
  let revisando = false;

  const apagar = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    alProgramar?.(0);
  };

  const despertar = async () => {
    if (revisando) return;
    revisando = true;
    try {
      if (timer) clearTimeout(timer);
      timer = null;

      if (AppState.currentState && AppState.currentState !== "active") return apagar();

      let hay = false;
      try {
        hay = await hayPendientes();
      } catch {}
      if (!hay) {
        if (__DEV__) console.log(`[LATIDO] ${nombre}: sin pendientes, apagado`);
        return apagar();
      }

      alProgramar?.(Date.now() + ms);
      timer = setTimeout(async () => {
        timer = null;
        if (await hayRed()) {
          try {
            await procesar();
          } catch {}
        }
        // procesar() normalmente vuelve a llamar despertar(); por si no, se revisa aquí
        if (!timer) despertar();
      }, ms);
    } finally {
      revisando = false;
    }
  };

  const latido = { despertar, apagar, activo: () => !!timer };
  latidos.set(nombre, latido);
  return latido;
}

/** Despierta un latido por nombre (p. ej. al encolar desde otro módulo) */
export function despertarLatido(nombre) {
  latidos.get(nombre)?.despertar();
}
