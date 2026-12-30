import React, { useEffect } from "react";
import { Stack } from "expo-router";

import AccessGate from "../../src/core/permissions/AccessGate";
import { PERMISSIONS } from "../../src/core/permissions/catalog";
import { useAuth } from "../../src/context/AuthContext";
import {
  usarUsuarioRecepcion,
  iniciarAutoProcesoRecepcion,
} from "../../src/offline/recepcionQueue";
import {
  usarUsuarioPrestamo,
  iniciarAutoProcesoPrestamo,
} from "../../src/offline/prestamoQueue";
import { precargarCatalogosSupervisor } from "../../src/services/catalogosSupervisor";
import { fetchEnviosEnTransito } from "../../src/services/recepcionesSupervisor";
import { isOnline } from "../../src/offline/net";
import { FUNCIONES } from "../../src/config/funciones";

// Cola de recepciones de material: se envía sola (red, app activa y latido de 30 s)
function RecepcionQueueAgent() {
  const { user } = useAuth();
  const correo = String(user?.email || user?.correo || "").trim().toLowerCase();
  useEffect(() => {
    if (!correo) return;
    // Cada cola/precarga solo corre si su funcionalidad está prendida (src/config/funciones.js)
    if (FUNCIONES.recepciones) {
      Promise.resolve(usarUsuarioRecepcion(correo)).then(() => iniciarAutoProcesoRecepcion());
    }
    if (FUNCIONES.prestamos) {
      Promise.resolve(usarUsuarioPrestamo(correo)).then(() => iniciarAutoProcesoPrestamo());
    }
    // Mecánicos (reprogramación) siempre; categorías, BOM, causas y consumibles solo si
    // se usan avisos / crear orden desde aviso / préstamos
    precargarCatalogosSupervisor({
      correo,
      soloMecanicos: !(FUNCIONES.avisos || FUNCIONES.crearOrdenDesdeAviso || FUNCIONES.prestamos),
    }).catch(() => {});
    // Envíos en tránsito guardados en el teléfono desde que entra al módulo, para poder
    // abrir "Recepción de material" y recepcionar aunque nunca la haya abierto con señal
    // (respeta la vigencia de 10 min: si ya está fresca no vuelve a consultar SAP)
    if (FUNCIONES.recepciones) {
      isOnline()
        .then((ok) => ok && fetchEnviosEnTransito(correo))
        .catch(() => {});
    }
  }, [correo]);
  return null;
}

export default function SupervisorLayout() {
  return (
    <AccessGate
      permission={PERMISSIONS.MANTENIMIENTO.SUPERVISOR_ACCEDER}
    >
      <RecepcionQueueAgent />
      <Stack screenOptions={{ headerShown: false }} />
    </AccessGate>
  );
}
