// Permisos de navegacion: modulos concedidos por SAP, no por azure_roles.
import { useEffect, useMemo } from "react";
import { useAuth } from "../../context/AuthContext";
import { useSapEmployee } from "../../context/SapEmployeeContext";
import { useSapModuleAccess } from "./SapModuleAccessContext";
import { resolveAccess } from "./resolveAccess";
import { getUserPermissions, getMantenimientoRoute } from "./rolePermissions";

export function usePermissions() {
  const { user, loading: authLoading } = useAuth();
  const { employee, loading: employeeLoading } = useSapEmployee();
  const { moduleCodes, loading: moduleLoading, error: moduleError, source: moduleSource, refresh: refreshModules } = useSapModuleAccess();
  const access = useMemo(() => {
    const loading = authLoading || (Boolean(user) && (employeeLoading || moduleLoading));
    const ready = !loading && Boolean(user) && Boolean(employee) && !moduleError;
    const access = resolveAccess(ready ? getUserPermissions(user, employee, moduleCodes) : []);
    return {
      ...access,
      loading,
      isAuthenticated: !authLoading && Boolean(user),
      mantenimientoRoute: ready ? getMantenimientoRoute(user, employee, moduleCodes) : null,
      moduleCodes,
      moduleError,
      moduleSource,
      refreshModules,
    };
  }, [user, employee, moduleCodes, authLoading, employeeLoading, moduleLoading, moduleError, moduleSource, refreshModules]);

  useEffect(() => {
    if (__DEV__) console.log("[PERMISOS][FINAL]", {
      authLoading, employeeLoading, moduleLoading,
      usuarioDisponible: !!user, empleadoDisponible: !!employee,
      perfilConfirmado: employee?.numeroConfirmadoEnSAP === true,
      area: employee?.personalArea, positionCode: employee?.positionCode,
      status: employee?.status, moduleCodes,
      permissions: access.permissions, mantenimientoRoute: access.mantenimientoRoute,
      moduleSource, moduleError: !!moduleError, loading: access.loading,
      isAuthenticated: access.isAuthenticated,
    });
  }, [access, authLoading, employeeLoading, moduleLoading, user, employee, moduleCodes, moduleSource, moduleError]);

  return access;
}
