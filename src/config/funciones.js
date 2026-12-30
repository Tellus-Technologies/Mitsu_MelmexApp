// src/config/funciones.js
// Interruptores de funcionalidades. Los valores vienen de app.config.js según el
// ambiente del build (qas / prd). Apagar una funcionalidad NO borra su código:
// oculta sus menús y botones, bloquea sus pantallas y detiene sus procesos en
// segundo plano (precargas, colas). Para prenderla basta cambiarla en app.config.js.
import Constants from "expo-constants";

const DESDE_CONFIG = Constants.expoConfig?.extra?.FUNCIONES || {};

// Si el build no trae la sección (builds viejos), todo queda prendido como antes.
const valor = (k) => (typeof DESDE_CONFIG[k] === "boolean" ? DESDE_CONFIG[k] : true);

export const FUNCIONES = Object.freeze({
  // Avisos de avería: técnico (crear aviso, lista) y supervisor (lista y detalle)
  avisos: valor("avisos"),
  // Crear orden de reparación desde un aviso (supervisor)
  crearOrdenDesdeAviso: valor("crearOrdenDesdeAviso"),
  // Componentes de reparación en órdenes correctivas (consumo con movimiento Z61)
  componentesReparacion: valor("componentesReparacion"),
  // Recepción de material (supervisor)
  recepciones: valor("recepciones"),
  // Préstamos de material (supervisor)
  prestamos: valor("prestamos"),
});

export const funcionActiva = (k) => FUNCIONES[k] !== false;
