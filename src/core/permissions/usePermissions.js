// Acceso a módulos: catálogo de módulos SAP (Z001 Mantenimiento, Z002 RRHH) + código de puesto SAP.
import {useMemo} from "react";
import {useAuth} from "../../context/AuthContext";
import {useSapEmployee} from "../../context/SapEmployeeContext";
import {useSapModuleAccess} from "./SapModuleAccessContext";
import {resolveAccess} from "./resolveAccess";
import {getUserPermissions,getMantenimientoRoute} from "./rolePermissions";
export function usePermissions(){
  const {user,loading:authLoading}=useAuth();
  const {employee,loading:sapLoading}=useSapEmployee();
  const {moduleCodes,loading:moduleLoading,error:moduleError,refresh:refreshModules}=useSapModuleAccess();
  return useMemo(()=>{
    const loading=authLoading || (Boolean(user)&&(sapLoading||moduleLoading));
    const ready=!loading&&!!user&&!!employee&&!moduleError;
    const mantenimientoRoute=ready?getMantenimientoRoute(user,employee,moduleCodes):null;
    // Diagnóstico (solo desarrollo): qué trae SAP y a qué vista manda la app
    if(__DEV__&&!loading&&user){
      console.log("[PERMISOS]",JSON.stringify({
        sesion:user?.email||user?.correo||user?.mail||null,
        empleadoSap:employee?.personalNumber||null,
        correoSap:employee?.email||null,
        position:employee?.position||null,
        positionCode:employee?.positionCode||null,
        status:employee?.status||null,
        modulos:moduleCodes||[],
        moduleError:moduleError?String(moduleError?.message||moduleError):null,
        ruta:mantenimientoRoute,
      }));
    }
    return {...resolveAccess(ready?getUserPermissions(user,employee,moduleCodes):[]),loading,isAuthenticated:!authLoading&&!!user,mantenimientoRoute,moduleCodes,moduleError,refreshModules};
  },[user,employee,authLoading,sapLoading,moduleLoading,moduleCodes,moduleError,refreshModules]);
}
