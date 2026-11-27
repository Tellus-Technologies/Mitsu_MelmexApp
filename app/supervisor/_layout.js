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

// Cola de recepciones de material: se envía sola (red, app activa y latido de 30 s)
function RecepcionQueueAgent() {
  const { user } = useAuth();
  const correo = String(user?.email || user?.correo || "").trim().toLowerCase();
  useEffect(() => {
    if (!correo) return;
    Promise.resolve(usarUsuarioRecepcion(correo)).then(() => iniciarAutoProcesoRecepcion());
    Promise.resolve(usarUsuarioPrestamo(correo)).then(() => iniciarAutoProcesoPrestamo());
    // Mecánicos, categorías, BOM y consumibles listos desde que entra al módulo
    precargarCatalogosSupervisor({ correo }).catch(() => {});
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
