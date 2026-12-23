// src/offline/OfflineProvider.js
import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";

import { initDb, outboxReplaceRequestUrl, outboxResetSending } from "./db";
import { logStorageDiagnostics } from "./storageDiagnostics";
import { limpiarAlmacenamiento, conRescateDeEspacio, revisarEspacioDisponible } from "./limpiezaAlmacenamiento";
import { registrar as registrarBitacora, PASO } from "./bitacora";
import { evaluarDispositivo, revisarCierreInesperado, nombreActividad } from "./perfilDispositivo";
import { protegerPendientesAlIniciar } from "./respaldoPendientes";
import { Alert, AppState } from "react-native";
import * as Application from "expo-application";
import { Platform } from "react-native";
import { subscribeOnline } from "./net";
import { runOutboxSync } from "./syncEngine";
import { processSapQueue, getSapQueue } from "./sapQueue";
import { outboxResumen } from "./db";
import { crearLatido, despertarLatido } from "./latido";
import api from "../services/api";
import {
  syncReprogramacionesOutboxCache,
  hayReprogramacionesPendientes,
} from "../services/reprogramacionesSupervisor";

const OfflineContext = createContext(null);

export function OfflineProvider({ children, ensureValidToken }) {
  const [dbReady, setDbReady] = useState(false);
  const [online, setOnline] = useState(true);
  const [lastSync, setLastSync] = useState(null);
  const [syncing, setSyncing] = useState(false);

  const syncLockRef = useRef(false);

  useEffect(() => {
    let mounted = true;

    (async () => {
      try {
        // Perfil del teléfono primero: define el ritmo de descargas/envíos
        try {
          await evaluarDispositivo();
        } catch {}

        await conRescateDeEspacio(() => initDb(), "initDb");

        // Si la app se cerró a media transmisión, lo que quedó "enviando" vuelve a
        // "pendiente" (antes se quedaba en el limbo y nunca se reenviaba)
        try {
          await outboxResetSending();
        } catch {}

        // Respaldo de lo pendiente (y registro si la app se actualizó) antes de tocar colas
        try {
          await protegerPendientesAlIniciar();
        } catch {}

        // ¿La app se cerró de golpe a medio proceso la vez pasada? (falta de memoria, batería…)
        revisarCierreInesperado().then((act) => {
          if (!act) return;
          Alert.alert(
            "La app se cerró inesperadamente",
            `La última vez la app se cerró durante ${nombreActividad(act.accion)}.\n\n` +
              "Tu información quedó guardada en el teléfono. Revisa \"PDFs Pendientes\" en Pendientes de firma " +
              "y la sección \"Envíos a SAP\" en Diagnóstico. Antes de continuar, cierra otras apps abiertas.",
          );
        });

        await outboxReplaceRequestUrl(
          "/api/aviso-averia/sap",
          "/api/aviso-averia/create"
        );

        // ===========================================
        // DIAGNÓSTICO TEMPORAL DE ALMACENAMIENTO
        // NO BORRA NI MODIFICA INFORMACIÓN
        // ===========================================
        try {
          await logStorageDiagnostics();
        } catch (storageError) {
          console.log(
            "[STORAGE][DIAG] Error ejecutando diagnóstico:",
            storageError?.message || storageError
          );
        }

        registrarBitacora({
          accion: "APP",
          paso: PASO.INFO,
          mensaje: "App iniciada",
          extra: {
            version: Application.nativeApplicationVersion,
            build: Application.nativeBuildVersion,
            so: `${Platform.OS} ${Platform.Version}`,
          },
        });

        // Limpieza automática de caché vieja (máx. 1 vez al día, no bloquea el arranque)
        limpiarAlmacenamiento().then(() => revisarEspacioDisponible());

        if (mounted) setDbReady(true);
      } catch (e) {
        console.log("[OFFLINE] initDb error:", e?.message || e);
        if (mounted) setDbReady(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  const syncAll = useCallback(async () => {
    if (!dbReady) return { ok: false, reason: "db_not_ready" };
    if (syncLockRef.current) return { ok: false, reason: "already_syncing" };

    syncLockRef.current = true;
    setSyncing(true);

    try {
      // 1) ✅ Sync del outbox SQLite (tu backend)
      const r1 = await runOutboxSync(api, { limit: 30 });

      // 2) ✅ Sync de SAP queue (evidencias/pdf/status)
      const r2 = await processSapQueue({
        ensureValidToken,
        apiInstance: api,
      });

      // 3) Reprogramaciones del supervisor guardadas sin internet (antes nadie las enviaba)
      try {
        await syncReprogramacionesOutboxCache();
      } catch (eRep) {
        console.log("[OFFLINE] Reprogramaciones pendientes:", eRep?.message || eRep);
      }

      const ok = !!(r1?.ok !== false && r2?.ok !== false);
      if (ok) setLastSync(Date.now());

      return { ok, outbox: r1, sap: r2 };
    } catch (e) {
      console.log("[OFFLINE] syncAll error:", e?.message || e);
      return { ok: false, error: e?.message || String(e) };
    } finally {
      syncLockRef.current = false;
      setSyncing(false);
      despertarLatido("sap");
    }
  }, [dbReady, ensureValidToken]);

  // Latido inteligente de la cola de SAP y el outbox: reintenta cada 2 min SÓLO
  // mientras haya envíos pendientes; se apaga solo cuando todo pasó. Al volver
  // a la app también se revisa (si SAP estaba caído o la señal era débil).
  useEffect(() => {
    if (!dbReady) return undefined;

    const latido = crearLatido({
      nombre: "sap",
      ms: 2 * 60 * 1000,
      hayPendientes: async () => {
        const cola = await getSapQueue().catch(() => []);
        const pendientesSap = (cola || []).some((i) => i && i.syncState !== "blocked");
        if (pendientesSap) return true;
        if (await hayReprogramacionesPendientes()) return true;
        const otros = await outboxResumen().catch(() => []);
        return (otros || []).some((r) => r.status !== "error" || Number(r.attempts || 0) < 20);
      },
      procesar: () => syncAll(),
    });
    latido.despertar();

    const sub = AppState.addEventListener("change", (estado) => {
      if (estado === "active") syncAll().catch(() => {});
    });

    return () => {
      latido.apagar();
      sub?.remove?.();
    };
  }, [dbReady, syncAll]);

  useEffect(() => {
    const unsub = subscribeOnline(async (isOn) => {
      setOnline(isOn);

      // ✅ Cuando vuelve a online y ya hay DB, intenta sincronizar todo
      if (isOn && dbReady) {
        await syncAll();
      }
    });

    return () => unsub && unsub();
  }, [dbReady, syncAll]);

  const value = useMemo(
    () => ({
      dbReady,
      online,
      lastSync,
      syncing,
      syncNow: syncAll, // ✅ por si lo quieres disparar manual
    }),
    [dbReady, online, lastSync, syncing, syncAll]
  );

  return (
    <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>
  );
}

export function useOffline() {
  return useContext(OfflineContext);
}
