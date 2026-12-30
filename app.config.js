// app.config.js
// Configuración por ambiente. Toma app.json como base y cambia lo que es distinto
// entre QAS y producción. El ambiente se elige con el perfil del build:
//   eas build --profile qas   → APP_ENV=qas
//   eas build --profile prd   → APP_ENV=prd
// Sin APP_ENV (por ejemplo "npx expo start") se usa QAS.

const AMBIENTES = {
  qas: {
    nombre: "Melmex App QAS",
    icono: "./assets/icon_mitsu_qas.png",
    androidPackage: "com.melmex.qas",
    iosBundle: "com.melmex.qas",
    apiHost: "my-node-api-qas-01.cfapps.us10-001.hana.ondemand.com",
    // En QAS todo prendido para seguir probando
    funciones: {
      avisos: true,
      crearOrdenDesdeAviso: true,
      componentesReparacion: true,
      recepciones: true,
      prestamos: true,
    },
  },
  prd: {
    nombre: "Melmex App",
    icono: "./assets/icon_mitsu_prod.png",
    androidPackage: "com.guadalub130.mitsu_frontend",
    // iOS de producción pendiente (cuenta de Apple de Tellus). Mientras tanto, solo Android.
    iosBundle: "com.guadalub130.mitsu_frontend",
    apiHost: "my-node-api-pro-01.cfapps.us10-001.hana.ondemand.com",
    // Producción: avisos y todo su flujo apagados hasta que SAP PRD los tenga
    funciones: {
      avisos: false,
      crearOrdenDesdeAviso: false,
      componentesReparacion: false,
      recepciones: false,
      prestamos: false,
    },
  },
};

module.exports = ({ config }) => {
  const ambiente = String(process.env.APP_ENV || "qas").trim().toLowerCase();
  const amb = AMBIENTES[ambiente];
  if (!amb) {
    throw new Error(`APP_ENV="${ambiente}" no es válido. Usa "qas" o "prd".`);
  }

  // Plugin del certificado de BTP con el dominio de la API de este ambiente
  const plugins = (config.plugins || []).map((p) =>
    p === "./plugins/withBtpG5Trust" || (Array.isArray(p) && p[0] === "./plugins/withBtpG5Trust")
      ? ["./plugins/withBtpG5Trust", { dominio: amb.apiHost }]
      : p,
  );

  return {
    ...config,
    name: amb.nombre,
    icon: amb.icono,
    ios: {
      ...config.ios,
      bundleIdentifier: amb.iosBundle,
    },
    android: {
      ...config.android,
      package: amb.androidPackage,
      adaptiveIcon: {
        ...(config.android?.adaptiveIcon || {}),
        foregroundImage: amb.icono,
      },
    },
    plugins,
    extra: {
      ...config.extra,
      AMBIENTE: ambiente,
      API_BASE_URL_PROD: `https://${amb.apiHost}`,
      FUNCIONES: amb.funciones,
    },
  };
};
