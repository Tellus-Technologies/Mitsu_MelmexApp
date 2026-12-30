// Consultas a los dos catalogos OData, con el mismo cliente autenticado de EmployeeSet.
import api, { API_URL } from "../../services/api";
import { resolverModulosSAP, normalizarCodigoSAP } from "./sapModuleRules";

const CODIGOS_LOCALES = ["Z001", "Z002"];
const debug = (evento, detalle) => {
  if (__DEV__) console.log("[PERMISOS]" + evento, detalle);
};

// Servidor de la API según el ambiente del build (app.config.js), igual que api.js
const SAP_BASE = API_URL;
const ODATA = "/api/odata/ZHMC_ATTENDANCE_MONITORING_SRV";

// Nunca seguimos una URL absoluta de __next de SAP: puede referir a un host interno.
// Solo se reutilizan los parametros de paginacion contra el BTP ya configurado.
function parametrosDeSiguiente(next) {
  const texto = String(next ?? "");
  const pos = texto.indexOf("?");
  if (pos < 0) throw new Error("Paginacion OData sin parametros");
  const query = texto.slice(pos + 1);
  const params = { $format: "json" };
  for (const parte of query.split("&")) {
    if (!parte) continue;
    const indice = parte.indexOf("=");
    const clave = decodeURIComponent((indice < 0 ? parte : parte.slice(0, indice)).replace(/\+/g, " "));
    const valor = decodeURIComponent((indice < 0 ? "" : parte.slice(indice + 1)).replace(/\+/g, " "));
    if (clave) params[clave] = valor;
  }
  return params;
}

async function leerColeccionSAP(nombre) {
  const inicio = Date.now();
  debug("[ODATA][INICIO]", { servicio: nombre });
  const registros = [];
  let params = { $format: "json" };
  const paginas = new Set();
  for (let pagina = 0; pagina < 30; pagina++) {
    const clave = JSON.stringify(params);
    if (paginas.has(clave)) throw new Error("Paginacion SAP repetida en " + nombre);
    paginas.add(clave);
    const respuesta = await api.get(ODATA + "/" + nombre, {
      baseURL: SAP_BASE,
      params,
      timeout: 45000,
    });
    const data = respuesta?.data?.d;
    if (!data || !Array.isArray(data.results)) {
      debug("[ODATA][FORMATO INVALIDO]", { servicio: nombre, httpStatus: respuesta?.status });
      throw new Error("SAP devolvio un formato invalido para " + nombre);
    }
    registros.push(...data.results);
    if (registros.length > 10000) throw new Error("Catalogo SAP demasiado grande");
    const siguiente = data.__next;
    debug("[ODATA][PAGINA]", {
      servicio: nombre, pagina: pagina + 1, httpStatus: respuesta?.status,
      registrosPagina: data.results.length, registrosAcumulados: registros.length,
      tieneSiguientePagina: !!siguiente,
    });
    if (!siguiente) {
      debug("[ODATA][FINAL]", { servicio: nombre, totalRegistros: registros.length, tiempoMs: Date.now() - inicio });
      return registros;
    }
    params = parametrosDeSiguiente(siguiente);
  }
  throw new Error("Exceso de paginas en catalogo SAP " + nombre);
}

export async function consultarModulosAutorizadosSAP(empleado) {
  const area = normalizarCodigoSAP(empleado?.personalArea);
  const puesto = normalizarCodigoSAP(empleado?.positionCode);
  debug("[SAP][INICIO]", { area, puesto, status: empleado?.status, perfilConfirmado: empleado?.numeroConfirmadoEnSAP === true });
  // Si el perfil no contiene area o puesto, no hacer peticiones innecesarias.
  if (!area || !puesto) {
    debug("[SAP][PERFIL INCOMPLETO]", { tieneArea: !!area, tienePuesto: !!puesto });
    return [];
  }
  try {
    const [catalogo, asignaciones] = await Promise.all([
      leerColeccionSAP("CatalogAppSet"),
      leerColeccionSAP("CatalogAppTableSet"),
    ]);
    const autorizados = resolverModulosSAP(empleado, catalogo, asignaciones, CODIGOS_LOCALES);
    if (__DEV__) {
      const coincidencias = asignaciones.filter(x =>
        normalizarCodigoSAP(x?.Area) === area && normalizarCodigoSAP(x?.Puesto) === puesto);
      debug("[SAP][RESULTADO]", {
        area, puesto, totalCatalogo: catalogo.length, totalAsignaciones: asignaciones.length,
        totalCoincidencias: coincidencias.length, autorizados,
      });
      if (!autorizados.length) console.warn("[PERMISOS][SAP][SIN MODULOS]", { area, puesto });
    }
    return autorizados;
  } catch (error) {
    if (__DEV__) console.warn("[PERMISOS][ODATA][ERROR]", {
      httpStatus: error?.response?.status, code: error?.code,
    });
    throw error;
  }
}
