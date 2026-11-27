// Se habilita Mantenimiento por SAP Position; nunca por azure_roles.
import { useMemo } from "react";
import { useAuth } from "../../context/AuthContext";
import { useSapEmployee } from "../../context/SapEmployeeContext";
import { resolveAccess } from "./resolveAccess";
import { getUserPermissions, getMantenimientoRoute } from "./rolePermissions";

export function usePermissions() {
  const { user, loading: authLoading } = useAuth();
  const { employee, loading: sapLoading } = useSapEmployee();
  return useMemo(() => {
    const loading = authLoading || (Boolean(user) && sapLoading);
    const access = resolveAccess(loading ? [] : getUserPermissions(user, employee));
    if (__DEV__ && !loading && user) {
      console.log("[PERMISOS]", JSON.stringify({
        sesion: user?.email || user?.correo || user?.mail || null,
        empleadoSap: employee?.personalNumber || null,
        correoSap: employee?.email || null,
        position: employee?.position || null,
        status: employee?.status || null,
        ruta: getMantenimientoRoute(user, employee),
      }));
    }
    return { ...access, loading, isAuthenticated: !authLoading && Boolean(user),
      mantenimientoRoute: !loading ? getMantenimientoRoute(user, employee) : null };
  }, [user, employee, authLoading, sapLoading]);
}