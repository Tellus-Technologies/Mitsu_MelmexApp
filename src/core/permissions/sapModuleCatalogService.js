import api from "../../services/api";
const BASE = "https://my-node-api-qas-01.cfapps.us10-001.hana.ondemand.com";
const ODATA = "/api/odata/ZHMC_ATTENDANCE_MONITORING_SRV/";
const str = x => String(x ?? "").trim();
async function leer(nombre) {
  const rows = [], seen = new Set();
  let params = { $format: "json" };
  for (let i = 0; i < 30; i++) {
    const key = JSON.stringify(params);
    if (seen.has(key)) throw Error("Paginacion repetida: " + nombre);
    seen.add(key);
    const {data} = await api.get(ODATA + nombre, {baseURL: BASE, params, timeout: 45000});
    if (!Array.isArray(data?.d?.results)) throw Error("Formato SAP invalido: " + nombre);
    rows.push(...data.d.results);
    if (!data.d.__next) return rows;
    const next = String(data.d.__next);
    const index = next.indexOf("?");
    if (index < 0) throw Error("Paginacion SAP invalida");
    params = { $format: "json" };
    for (const part of next.slice(index + 1).split("&")) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const decode = x => decodeURIComponent(x.replace(/\+/g, " "));
      params[decode(part.slice(0, eq))] = decode(part.slice(eq + 1));
    }
  }
  throw Error("Limite de paginas SAP");
}
export async function consultarModulosAutorizadosSAP(employee) {
  const area = str(employee?.personalArea), puesto = str(employee?.positionCode);
  if (!area || !puesto) return [];
  const [catalogo, asignaciones] = await Promise.all([leer("CatalogAppSet"), leer("CatalogAppTableSet")]);
  const disponibles = new Set(catalogo.map(x => str(x.Modulo_App)));
  return [...new Set(asignaciones.filter(x => str(x.Area) === area && str(x.Puesto) === puesto)
    .map(x => str(x.Modulo)).filter(x => disponibles.has(x) && ["Z001", "Z002"].includes(x)))];
}