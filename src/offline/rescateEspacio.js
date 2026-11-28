// src/offline/rescateEspacio.js
// Escrituras protegidas contra "almacenamiento lleno" (SQLITE_FULL / disk full).
// Si una escritura falla por falta de espacio:
//   1) modo ahorro: borra lo que ya no se necesita (órdenes finalizadas, PDFs enviados
//      viejos, borradores de órdenes inactivas, caché vieja…) y reintenta;
//   2) si aún falla, rescate: borra también copias que se pueden volver a bajar de SAP
//      (detalles de órdenes, catálogos) y reintenta.
// Nunca se borran: colas pendientes, PDFs de firma sin enviar, sesión ni borradores
// de órdenes activas. Así el trabajo capturado sin internet no se pierde.
//
// Módulo sin dependencias de las colas (evita importaciones circulares): la limpieza
// se carga solo cuando hace falta.

export function esAlmacenamientoLleno(error) {
  const code = String(error?.code ?? error?.nativeErrorCode ?? "").toLowerCase();
  const msg = String(error?.message || error || "").toLowerCase();
  return (
    code === "13" ||
    code.includes("sqlite_full") ||
    msg.includes("sqlite_full") ||
    msg.includes("database or disk is full") ||
    msg.includes("disk is full") ||
    msg.includes("code 13") ||
    msg.includes("no space left")
  );
}

export async function conRescateDeEspacio(fn, etiqueta = "") {
  try {
    return await fn();
  } catch (e) {
    if (!esAlmacenamientoLleno(e)) throw e;
    const limpieza = require("./limpiezaAlmacenamiento");
    console.log("[STORAGE][RESCATE] Lleno en", etiqueta || "escritura", "→ modo ahorro");
    try {
      await limpieza.modoAhorro(`lleno:${etiqueta}`);
      return await fn();
    } catch (e2) {
      if (!esAlmacenamientoLleno(e2)) throw e2;
      console.log("[STORAGE][RESCATE] Sigue lleno en", etiqueta || "escritura", "→ rescate completo");
      await limpieza.liberarEspacioEmergencia();
      return fn();
    }
  }
}
