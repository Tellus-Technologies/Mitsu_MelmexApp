// plugins/withAsyncStorageSize.js
// Sube el límite de AsyncStorage en Android (por defecto 6 MB). Sin esto, con la precarga
// offline del técnico el teléfono llega al tope y aparece "database or disk is full".
// Se aplica en cada prebuild / build de EAS, así no se pierde aunque android/ se regenere.
const { withGradleProperties } = require("expo/config-plugins");

const KEY = "AsyncStorage_db_size_in_MB";

module.exports = function withAsyncStorageSize(config, { sizeMB = 50 } = {}) {
  return withGradleProperties(config, (cfg) => {
    cfg.modResults = cfg.modResults.filter((item) => !(item.type === "property" && item.key === KEY));
    cfg.modResults.push({ type: "property", key: KEY, value: String(sizeMB) });
    return cfg;
  });
};
