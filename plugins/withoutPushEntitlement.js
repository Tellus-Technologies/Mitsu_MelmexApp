// plugins/withoutPushEntitlement.js
// La app solo usa notificaciones LOCALES (recordatorios de RRHH programados en el teléfono),
// no push remotas. expo-notifications agrega "aps-environment" (Push Notifications) y eso
// obliga a que el perfil de aprovisionamiento tenga Push habilitado; si no, el Archive falla.
// Este plugin quita esa capacidad. Si algún día se usan push remotas, quitar este plugin y
// habilitar Push Notifications en developer.apple.com para el App ID.
// IMPORTANTE: en app.json debe ir ANTES de "expo-notifications" (los mods corren en orden inverso).
const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = function withoutPushEntitlement(config) {
  return withEntitlementsPlist(config, (cfg) => {
    delete cfg.modResults["aps-environment"];
    return cfg;
  });
};
