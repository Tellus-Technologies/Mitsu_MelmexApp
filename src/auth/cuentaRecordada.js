// src/auth/cuentaRecordada.js
// "Cuenta recordada" del último usuario que inició sesión en este teléfono.
// Permite volver a entrar SIN internet después de cerrar sesión (o si la app la cerró),
// confirmando con Face ID / huella / código del teléfono cuando el equipo lo permite.
//
// - Se guarda en el almacén seguro del teléfono (Keychain / Keystore), no en AsyncStorage.
// - Vale 30 días desde la última vez que el usuario se validó EN LÍNEA con Microsoft.
// - Con internet, el refresh token permite entrar sin volver a pasar por Microsoft
//   (si Microsoft lo rechaza, se pide el login normal).
// - "Usar otra cuenta" la borra.
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const K_PERFIL = "mitsu_cuenta_recordada_perfil_v1";
const K_TOKEN = "mitsu_cuenta_recordada_rt_v1";
const DIAS = 30;

async function puedeUsarBiometria() {
  try {
    return (await SecureStore.isAvailableAsync()) && SecureStore.canUseBiometricAuthentication();
  } catch {
    return false;
  }
}

// En iOS el token queda protegido con Face ID / código (solo pregunta al LEER, al entrar).
// En Android no se usa, porque Android pide la huella también al GUARDAR (en cada renovación).
async function opcionesToken() {
  return Platform.OS === "ios" && (await puedeUsarBiometria())
    ? {
        requireAuthentication: true,
        authenticationPrompt: "Confirma que eres tú para entrar a Melmex App",
      }
    : {};
}

/** Guarda / actualiza la cuenta tras un login o refresh EN LÍNEA exitoso */
export async function recordarCuenta({ user, refreshToken }) {
  try {
    if (!(await SecureStore.isAvailableAsync()) || !user) return;
    const { photo, ...sinFoto } = user || {};
    const perfil = {
      user: sinFoto,
      nombre: String(user?.nombre || user?.name || user?.displayName || "").trim(),
      correo: String(user?.email || user?.correo || user?.mail || "").trim().toLowerCase(),
      validoHasta: Date.now() + DIAS * 24 * 3600 * 1000,
      guardadoEn: Date.now(),
    };
    await SecureStore.setItemAsync(K_PERFIL, JSON.stringify(perfil));
    if (refreshToken) {
      try {
        await SecureStore.setItemAsync(K_TOKEN, refreshToken, await opcionesToken());
      } catch {
        await SecureStore.setItemAsync(K_TOKEN, refreshToken); // equipo sin biometría utilizable
      }
    }
  } catch (e) {
    console.log("[CUENTA] No se pudo recordar la cuenta:", e?.message || e);
  }
}

/** Datos visibles (nombre / correo / vigencia) para la pantalla de login. Sin pedir biometría. */
export async function cuentaRecordadaPublica() {
  try {
    const raw = await SecureStore.getItemAsync(K_PERFIL);
    if (!raw) return null;
    const p = JSON.parse(raw);
    return {
      nombre: p?.nombre || "",
      correo: p?.correo || "",
      vigente: Number(p?.validoHasta || 0) > Date.now(),
      validoHasta: Number(p?.validoHasta || 0),
    };
  } catch {
    return null;
  }
}

/**
 * Lee la cuenta completa (pide Face ID / huella / código si se guardó protegida).
 * Devuelve { user, refreshToken, validoHasta } o lanza error si el usuario cancela.
 */
export async function leerCuentaRecordada() {
  const raw = await SecureStore.getItemAsync(K_PERFIL);
  if (!raw) return null;
  const p = JSON.parse(raw);
  let refreshToken = null;
  try {
    refreshToken = await SecureStore.getItemAsync(K_TOKEN, await opcionesToken());
  } catch (e) {
    // Si cancela la verificación, no se entra
    if (/cancel|auth|biometr/i.test(String(e?.message || e))) throw new Error("Verificación cancelada.");
    refreshToken = null;
  }
  return { user: p?.user || null, refreshToken, validoHasta: Number(p?.validoHasta || 0) };
}

export async function olvidarCuenta() {
  try {
    await SecureStore.deleteItemAsync(K_PERFIL);
    await SecureStore.deleteItemAsync(K_TOKEN);
  } catch {}
}
