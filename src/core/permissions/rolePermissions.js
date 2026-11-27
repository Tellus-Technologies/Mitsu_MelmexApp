import {PERMISSIONS} from "./catalog";
export const PUESTOS_MANTENIMIENTO={SUPERVISOR:"50000933",TECNICO:"50001003",MECANICO:"50001007"};
export function puestoSap(employee){return String(employee?.position || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase();}
export function codigoPuestoSap(employee){return String(employee?.positionCode ?? "").trim();}
export function getUserPermissions(user,employee,moduleCodes=[]){
  if(!user || employee?.numeroConfirmadoEnSAP!==true || String(employee?.status ?? "").trim()!=="3")return [];
  const p=[], codes=new Set(moduleCodes), puesto=codigoPuestoSap(employee);
  if(codes.has("Z002"))p.push(PERMISSIONS.RRHH.ACCEDER);
  if(codes.has("Z001")){
    if(puesto===PUESTOS_MANTENIMIENTO.SUPERVISOR)p.push(PERMISSIONS.MANTENIMIENTO.ACCEDER,PERMISSIONS.MANTENIMIENTO.SUPERVISOR_ACCEDER);
    else if([PUESTOS_MANTENIMIENTO.TECNICO,PUESTOS_MANTENIMIENTO.MECANICO].includes(puesto))p.push(PERMISSIONS.MANTENIMIENTO.ACCEDER,PERMISSIONS.MANTENIMIENTO.TECNICO_ACCEDER);
  }
  return p;
}
export function getMantenimientoRoute(user,employee,moduleCodes=[]){
  const p=getUserPermissions(user,employee,moduleCodes);
  if(p.includes(PERMISSIONS.MANTENIMIENTO.SUPERVISOR_ACCEDER))return "/supervisor";
  if(p.includes(PERMISSIONS.MANTENIMIENTO.TECNICO_ACCEDER))return "/tecnico";
  return null;
}