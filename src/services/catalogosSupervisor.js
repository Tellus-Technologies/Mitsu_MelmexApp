// src/services/catalogosSupervisor.js
// Catálogos que usa el supervisor al crear orden y al pedir préstamos.
// Todos quedan en la caché SQLite (src/offline/frescura.js) y se precargan
// al entrar a la lista de averías, para que "Crear orden" abra sin esperas.
import api from "./api";
import { ajustesDispositivo } from "../offline/perfilDispositivo";
import { cacheFresco, TTL } from "../offline/frescura";
import { isOnline } from "../offline/net";

export const INTRM_BOM = "MX06GR478NL3-10P"; // BOM de referencia (igual que hoy en crearOrden)
export const WERKS_DEF = "TLP1";

// Categorías de consumibles de almacén (antes vivían dentro de crearOrden.js)
export const MATERIAL_CATEGORIES = [
  "GRASAS",
  "DIELECTRIC",
  "ACEITE",
  "TRAPO",
  "ESTOPA",
  "BANDAMOTOR",
  "CADENTRACC",
  "FUSIBLE",
  "DEMARESCAL",
  "PEINES",
  "TORNILLESP",
  "BOBINAFREN",
  "CONTACTOR",
  "MICROSWTCH",
  "BUJESESCAL",
  "BOTONPAROS",
];

const s = (v) => String(v ?? "").trim();
const rows = (res) => res?.data?.d?.results ?? res?.data?.value ?? [];
const uniqBy = (arr, key) => {
  const m = new Map();
  arr.forEach((x) => {
    if (x[key] && !m.has(x[key])) m.set(x[key], x);
  });
  return [...m.values()];
};

/** Categorías de mantenimiento (para buscar en la BOM). 24 h. */
export const fetchCategoriasMantto = ({ force = false } = {}) =>
  cacheFresco(
    "catalogo:categoriaMantto:v2",
    TTL.CATALOGO,
    async () => {
      const r = await api.get("/api/odata/ZSD_CATALOGOS_SRV/CategoriaManttoSet", {
        params: { $format: "json" },
      });
      return uniqBy(
        rows(r).map((x) => {
          const desc = s(x?.Descripcion ?? x?.DESCRIPCION);
          const id = s(x?.Id ?? x?.ID);
          // Ambos formatos: el de crearOrden (Id/Zeinr/Texto) y el de préstamos (id/zeinr)
          return { Id: id, Zeinr: desc, Texto: desc, id, zeinr: desc };
        }),
        "Zeinr"
      );
    },
    { force }
  );

/** Materiales de la BOM por categoría. 24 h. */
export const fetchMaterialesBom = (zeinr, werks = WERKS_DEF, { force = false } = {}) => {
  const cat = s(zeinr);
  const centro = s(werks) || WERKS_DEF;
  if (!cat) return Promise.resolve([]);
  return cacheFresco(
    `bom:v2:${INTRM_BOM}:${cat}:${centro}`,
    TTL.CATALOGO,
    async () => {
      const filter = `Intrm eq '${INTRM_BOM}' and Zeinr eq '${cat}' and Werks eq '${centro}'`;
      const r = await api.get("/api/odata/ZCS_GET_BOM_MATERIAL_SRV/BomItemsSet", {
        params: { $filter: filter, $format: "json" },
      });
      return uniqBy(
        rows(r).map((x) => {
          const matnr = s(x?.Idnrk ?? x?.IDNRK);
          const desc = s(x?.Ojtxp ?? x?.OJTXP);
          return { Idnrk: matnr, Ojtxp: desc, matnr, descripcion: desc };
        }),
        "Idnrk"
      );
    },
    { force }
  );
};

/** Consumibles de almacén por categoría (MaterialesCoberturaSet). 24 h. */
export const fetchMaterialesCobertura = (agr2, agr1 = "BASICO", { force = false } = {}) => {
  const cat = s(agr2);
  if (!cat) return Promise.resolve([]);
  return cacheFresco(
    `cobertura:v1:${agr1}:${cat}`,
    TTL.CATALOGO,
    async () => {
      const r = await api.get("/api/odata/ZSD_CATALOGOS_SRV/MaterialesCoberturaSet", {
        params: { $filter: `Agrupador1 eq '${agr1}' and Agrupador2 eq '${cat}'`, $format: "json" },
      });
      return uniqBy(
        rows(r).map((m) => ({
          Id: m?.Id,
          Material: s(m?.Material),
          Descripcion: s(m?.Descripcion),
        })),
        "Material"
      );
    },
    { force }
  );
};

/** Mecánicos a cargo del supervisor (EmployeSupervisorSet). 24 h. */
export const fetchMecanicosSupervisor = (correo, { force = false } = {}) => {
  const mail = s(correo).toLowerCase();
  if (!mail) return Promise.resolve([]);
  return cacheFresco(
    `mecanicos:v1:${mail}`,
    TTL.CATALOGO,
    async () => {
      const r = await api.get("/api/odata/ZSD_CATALOGOS_SRV/EmployeSupervisorSet", {
        params: { $filter: `Email eq '${mail}'`, $format: "json" },
      });
      return rows(r);
    },
    { force }
  );
};

/* ---------- Precarga en segundo plano ---------- */
const concurrencia = () => ajustesDispositivo().concurrencia; // según el teléfono
let enCurso = null;

async function enParalelo(items, fn) {
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const it = items[i++];
      try {
        await fn(it);
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: concurrencia() }, worker));
}

/**
 * Deja listos en el teléfono: categorías, BOM de cada categoría, consumibles
 * y mecánicos del supervisor. Lo que ya está fresco no se vuelve a pedir.
 */
export function precargarCatalogosSupervisor({ correo, werks = WERKS_DEF } = {}) {
  if (enCurso) return enCurso;
  enCurso = (async () => {
    try {
      if (!(await isOnline())) return;
      const t0 = Date.now();
      const [cats] = await Promise.all([
        fetchCategoriasMantto().catch(() => []),
        fetchMecanicosSupervisor(correo).catch(() => []),
      ]);
      await enParalelo(cats || [], (c) => fetchMaterialesBom(c.Zeinr, werks));
      await enParalelo(MATERIAL_CATEGORIES, (cat) => fetchMaterialesCobertura(cat));
      console.log(
        `[CATALOGOS] listos: ${cats?.length || 0} categorías BOM + ${MATERIAL_CATEGORIES.length} de consumibles en ${Date.now() - t0} ms`
      );
    } finally {
      enCurso = null;
    }
  })();
  return enCurso;
}
