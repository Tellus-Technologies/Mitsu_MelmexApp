// src/hooks/useBorradorFormulario.js
// Borrador automático para formularios de mantenimiento.
//
// - Cada cambio se guarda en el teléfono (SQLite) ~0.7 s después de escribir.
// - Al volver a abrir el formulario de esa orden, se recupera tal cual
//   (aunque la app se haya cerrado, reiniciado o se haya ido la señal).
// - Se guarda bajo el prefijo "borrador:" que la limpieza de almacenamiento
//   nunca borra.
// - `limpiar()` se llama cuando el formulario ya terminó su ciclo.
//
// Uso con un solo estado:
//   const { listo, guardadoEn, limpiar } = useBorradorFormulario({
//     tipo: "mantto_cables", orderId, valores: form, aplicar: (v) => setForm((s) => ({ ...s, ...v })),
//   });
//
// Uso con varios useState:
//   valores: { mx, razonSocial, ... }, aplicar: (v) => { if (v.mx !== undefined) setMx(v.mx); ... }
import { useCallback, useEffect, useRef, useState } from "react";
import { cacheGet, cacheSet } from "../offline/db";

export const claveBorrador = (tipo, orderId) =>
  `borrador:${String(tipo || "form")}:${String(orderId || "").trim()}`;

export async function leerBorrador(tipo, orderId) {
  try {
    const r = await cacheGet(claveBorrador(tipo, orderId));
    return r?.value || null;
  } catch {
    return null;
  }
}

export async function borrarBorrador(tipo, orderId) {
  try {
    await cacheSet(claveBorrador(tipo, orderId), null);
  } catch {}
}

export function useBorradorFormulario({
  tipo,
  orderId,
  valores,
  aplicar,
  habilitado = true,
  esperaMs = 700,
}) {
  const [listo, setListo] = useState(false); // ya se intentó restaurar
  const [restaurado, setRestaurado] = useState(false); // había algo guardado
  const [guardadoEn, setGuardadoEn] = useState(null);
  const timer = useRef(null);
  const aplicarRef = useRef(aplicar);
  aplicarRef.current = aplicar;

  const oid = String(orderId || "").trim();
  const valido = habilitado && !!oid && oid !== "[orderid]";

  // 1) Restaurar al abrir
  useEffect(() => {
    let vivo = true;
    setListo(false);
    if (!valido) return undefined;

    (async () => {
      const b = await leerBorrador(tipo, oid);
      if (!vivo) return;
      if (b?.valores && typeof b.valores === "object") {
        try {
          aplicarRef.current?.(b.valores);
          setRestaurado(true);
          setGuardadoEn(b.guardadoEn || null);
          console.log(`[BORRADOR] Recuperado ${tipo} de la orden ${oid}`);
        } catch (e) {
          console.log("[BORRADOR] No se pudo aplicar:", e?.message || e);
        }
      }
      setListo(true);
    })();

    return () => {
      vivo = false;
    };
  }, [tipo, oid, valido]);

  // 2) Autoguardado (sólo después de restaurar, para no pisar lo guardado)
  const serial = (() => {
    try {
      return JSON.stringify(valores ?? null);
    } catch {
      return "";
    }
  })();

  useEffect(() => {
    if (!valido || !listo) return undefined;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const ahora = Date.now();
      cacheSet(claveBorrador(tipo, oid), { valores: JSON.parse(serial || "null"), guardadoEn: ahora })
        .then(() => setGuardadoEn(ahora))
        .catch((e) => console.log("[BORRADOR] No se pudo guardar:", e?.message || e));
    }, esperaMs);
    return () => timer.current && clearTimeout(timer.current);
  }, [serial, listo, valido, tipo, oid, esperaMs]);

  const limpiar = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    await borrarBorrador(tipo, oid);
    setGuardadoEn(null);
    setRestaurado(false);
  }, [tipo, oid]);

  return { listo, restaurado, guardadoEn, limpiar };
}

/**
 * Autoguardado para formularios que YA tenían su borrador manual en AsyncStorage
 * (botón "Guardar borrador"). Escribe en la misma llave, así que su propio
 * loadDraft lo recupera. `listo` evita pisar el borrador antes de cargarlo.
 */
export function useAutoguardadoAsyncStorage(llave, valor, listo, esperaMs = 800) {
  const serial = (() => {
    try {
      return JSON.stringify(valor ?? null);
    } catch {
      return "";
    }
  })();

  useEffect(() => {
    if (!listo || !llave || !serial || serial === "null") return undefined;
    const t = setTimeout(() => {
      // eslint-disable-next-line global-require
      const AsyncStorage = require("@react-native-async-storage/async-storage").default;
      AsyncStorage.setItem(llave, serial).catch((e) =>
        console.log("[BORRADOR] Autoguardado falló:", e?.message || e),
      );
    }, esperaMs);
    return () => clearTimeout(t);
  }, [llave, serial, listo, esperaMs]);
}
