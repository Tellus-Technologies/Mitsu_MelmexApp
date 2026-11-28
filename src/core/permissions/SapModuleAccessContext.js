import React, {createContext, useContext, useEffect, useState, useCallback} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import {AppState} from "react-native";
import {useAuth} from "../../context/AuthContext";
import {useSapEmployee, correoAutenticadoRH} from "../../context/SapEmployeeContext";
import {consultarModulosAutorizadosSAP} from "./sapModuleCatalogService";
const Context = createContext(null);
const CACHE = "sap:module-access:qas:v1", MAX = 24*60*60*1000;
// Sin internet se aceptan los permisos guardados hasta 30 días (igual que la sesión local);
// con internet se revalidan cada 24 h.
const MAX_OFFLINE = 30*24*60*60*1000;
const initial = {key:"", revision:-1, loading:false, moduleCodes:[], error:"", verifiedAt:0};
const str = x => String(x ?? "").trim();
async function readCache(key, maxAge = MAX) {
  try {
    const d = JSON.parse(await AsyncStorage.getItem(CACHE) || "null");
    const age = Date.now() - Number(d?.verifiedAt);
    if (d?.key !== key || !Number.isFinite(age) || age < 0 || age >= maxAge || !Array.isArray(d?.moduleCodes) || d.moduleCodes.some(x => !["Z001","Z002"].includes(x))) return null;
    return d;
  } catch { return null; }
}
export function SapModuleAccessProvider({children}) {
  const {user, loading:authLoading} = useAuth();
  const {employee, loading:employeeLoading, origenPerfil} = useSapEmployee();
  const email = correoAutenticadoRH(user), area = str(employee?.personalArea), puesto = str(employee?.positionCode), nomina = str(employee?.personalNumber);
  const key = user && email && area && puesto && nomina && employee?.numeroConfirmadoEnSAP === true && str(employee?.email).toLowerCase() === email && str(employee?.status) === "3"
    ? JSON.stringify([email,nomina,area,puesto,str(user.id ?? user.oid ?? user.azure_oid)]) : "";
  const [state,setState] = useState(initial), [revision,setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n=>n+1),[]);
  useEffect(()=>{
    let previous = null;
    return NetInfo.addEventListener(red=>{
      const online = red.isConnected === true && red.isInternetReachable !== false;
      if(previous !== null && online !== previous) refresh();
      previous = online;
    });
  },[refresh]);
  useEffect(()=>{
    if (!state.verifiedAt) return;
    const remaining = Math.max(0, MAX - (Date.now()-state.verifiedAt));
    const timer = setTimeout(refresh, remaining);
    const sub = AppState.addEventListener("change", s=>{if(s === "active" && Date.now()-state.verifiedAt >= MAX) refresh();});
    return ()=>{clearTimeout(timer);sub.remove();};
  },[state.verifiedAt,refresh]);
  useEffect(()=>{
    let live = true;
    if(authLoading || employeeLoading) return ()=>{live=false;};
    if(!key){setState(initial);return ()=>{live=false;};}
    setState({...initial,key,revision,loading:true});
    const finish = (data,error="")=>{if(live) setState({key,revision,loading:false,moduleCodes:data?.moduleCodes ?? [],verifiedAt:data?.verifiedAt ?? 0,error});};
    (async()=>{
      try {
        const red = await NetInfo.fetch();
        if(red.isConnected === false || red.isInternetReachable === false){const d=await readCache(key, MAX_OFFLINE);finish(d,d?"":"Sin permisos SAP guardados vigentes.");return;}
        const moduleCodes=await consultarModulosAutorizadosSAP(employee);
        if(!live)return;
        const data={key,moduleCodes,verifiedAt:Date.now()};
        try {await AsyncStorage.setItem(CACHE,JSON.stringify(data));} catch {}
        finish(data);
        if(__DEV__) console.log("[SAP][MODULOS]",moduleCodes);
      } catch(e){
        if(!live)return;
        const network=!e?.response?.status && /network|timeout|ECONNABORTED|ENETUNREACH/i.test(`${e?.code} ${e?.message}`);
        if(!network){try{await AsyncStorage.removeItem(CACHE);}catch{}}
        const d=network?await readCache(key, MAX_OFFLINE):null;
        finish(d,d?"":"No fue posible validar los modulos en SAP.");
      }
    })();
    return ()=>{live=false;};
  },[key,authLoading,employeeLoading,origenPerfil,revision]);
  const current=!!key && state.key===key && state.revision===revision;
  const loading=authLoading || employeeLoading || (!!key && (!current || state.loading));
  return <Context.Provider value={{loading,moduleCodes:current&&!loading?state.moduleCodes:[],error:current?state.error:(!loading&&user&&!key?"Perfil SAP sin area, puesto o estatus activo.":""),refresh}}>{children}</Context.Provider>;
}
export function useSapModuleAccess(){const value=useContext(Context);if(!value)throw Error("Falta SapModuleAccessProvider");return value;}