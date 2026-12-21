// src/utils/tipoOrden.js
// Tipo de trabajo según la clase de orden de SAP, para mostrarlo de forma visual
// en las listas de órdenes (mecánico y supervisor). Agrega aquí nuevas clases.

export const TIPOS_ORDEN = {
  reparacion: { key: "reparacion", label: "Correctivo", icon: "construct", color: "#C2410C", bg: "#FFF1E7", border: "#F6C7A6" },
  preventivo: { key: "preventivo", label: "Preventivo", icon: "shield-checkmark", color: "#0A6ED1", bg: "#EAF3FC", border: "#B9D9F5" },
  otro: { key: "otro", label: "Otro", icon: "document-text", color: "#475467", bg: "#F2F4F7", border: "#D0D5DD" },
};

// Clase de orden → tipo
const CLASE_A_TIPO = {
  SM01: "preventivo",
  SM02: "preventivo",
  SM04: "reparacion", // reparación mayor
  SM05: "reparacion", // reparación menor
};

/** Clase de la orden venga como venga (lista, caché offline o detalle) */
export function claseDeOrden(o) {
  return String(
    o?.order_type || o?.OrderType || o?.Ordertype || o?.Auart || o?.auart ||
    o?._raw?.OrderType || o?._raw?.Ordertype || o?._raw?.Auart || ""
  ).trim().toUpperCase();
}

/** Si no vino la clase sino un texto ("Mantto preventivo", "Reparación menor"…) */
function tipoPorTexto(txt) {
  const t = String(txt || "").toUpperCase();
  if (!t) return null;
  if (t.includes("PREVENT")) return "preventivo";
  if (t.includes("CORRECT") || t.includes("REPARA") || t.includes("AVER")) return "reparacion";
  return null;
}

/** Regresa { key, label, icon, color, bg, border, clase } para una clase de orden (SM02, SM05…) */
export function tipoDeOrden(clase) {
  const c = String(clase || "").trim().toUpperCase();
  const key = CLASE_A_TIPO[c] || tipoPorTexto(c);
  if (!key && c) console.log("[TIPO ORDEN] Clase sin tipo definido:", c);
  const t = TIPOS_ORDEN[key] || TIPOS_ORDEN.otro;
  return { ...t, clase: CLASE_A_TIPO[c] ? c : (c.length <= 4 ? c : "") };
}
