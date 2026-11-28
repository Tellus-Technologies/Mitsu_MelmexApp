// src/offline/archivosLocales.js
// Rutas de archivos guardados por la app (PDFs, fotos de la cola) que sobreviven a
// actualizaciones. En iOS la carpeta de la app puede cambiar de ruta al actualizar
// (file:///…/Application/<ID-NUEVO>/Documents/…). Si una ruta guardada ya no existe,
// se "re-ubica" en la carpeta Documents actual antes de darla por perdida.
import * as FileSystem from "expo-file-system/legacy";

/** Ruta relativa a Documents (lo que va después de "/Documents/") o null */
export function rutaRelativa(uri) {
  const u = String(uri || "");
  const i = u.indexOf("/Documents/");
  if (i >= 0) return u.slice(i + "/Documents/".length);
  const base = FileSystem.documentDirectory || "";
  return base && u.startsWith(base) ? u.slice(base.length) : null;
}

/**
 * Devuelve una URI que SÍ existe para el archivo, o null si de verdad no está.
 * 1) la ruta tal cual; 2) la misma ruta relativa dentro del Documents actual;
 * 3) (Expo Go) quitando el prefijo ExponentExperienceData/<proyecto>/.
 */
export async function resolverUriLocal(uri) {
  const u = String(uri || "");
  if (!u) return null;
  try {
    if ((await FileSystem.getInfoAsync(u)).exists) return u;
  } catch {}
  const base = FileSystem.documentDirectory;
  const rel = rutaRelativa(u);
  if (!base || !rel) return null;
  const candidatos = [`${base}${rel}`];
  const m = rel.match(/^ExponentExperienceData\/[^/]+\/[^/]+\/(.+)$/);
  if (m) candidatos.push(`${base}${m[1]}`);
  for (const c of candidatos) {
    try {
      if ((await FileSystem.getInfoAsync(c)).exists) return c;
    } catch {}
  }
  return null;
}
