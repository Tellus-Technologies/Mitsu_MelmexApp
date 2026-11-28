// src/offline/ordenSeleccionada.js
// Recuerda (en memoria) la orden que el técnico tocó en la lista, para que el detalle
// pueda mostrar al menos el encabezado si se pierde la señal mientras carga.
const memoria = new Map();
const sinCeros = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

export function recordarOrdenSeleccionada(item) {
  const id = sinCeros(item?.Orderid ?? item?.OrderId);
  if (id) memoria.set(id, { ...item });
}

export function ordenRecordada(id) {
  return memoria.get(sinCeros(id)) || null;
}
