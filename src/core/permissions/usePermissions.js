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
    return {...resolveAccess(ready?getUserPermissions(user,employee,moduleCodes):[]),loading,isAuthenticated:!authLoading&&!!user,mantenimientoRoute:ready?getMantenimientoRoute(user,employee,moduleCodes):null,moduleCodes,moduleError,refreshModules};
  },[user,employee,authLoading,sapLoading,moduleLoading,moduleCodes,moduleError,refreshModules]);
}