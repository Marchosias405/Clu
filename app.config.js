const fs = require('node:fs');
const { checkPublicConfig, checkGoogleServicesFile } = require('./scripts/public-client-config.cjs');
const { playPackage, checkPlayBuild, productionOrigin } = require('./scripts/release/play-config.cjs');

module.exports = ({ config }) => {
  checkPublicConfig(process.env);
  const profile = process.env.EAS_BUILD_PROFILE;
  const environment = process.env.EXPO_PUBLIC_APP_ENV;
  if (profile && environment && (profile === 'production') !== (environment === 'production')) {
    throw new Error('Production and non-production build settings cannot be mixed.');
  }
  const production = profile === 'production' || environment === 'production';
  // Firebase Hosting serves one entry point for concrete student, request and chat links.
  if (process.env.CLU_WEB_PRODUCTION === '1' && (process.env.CLU_WEB_PILOT === '1' ||
    environment !== 'production' || process.env.EXPO_PUBLIC_SUPABASE_URL !== productionOrigin ||
    !process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim())) {
    throw new Error('The public web app requires Clu Production only.');
  }
  const androidPackage = production ? playPackage : config.android?.package;
  // Local config resolution and the offline bundle fixtures have no EAS file variables.
  if (production && process.env.EAS_BUILD === 'true' && process.env.EAS_BUILD_PLATFORM === 'android') {
    checkPlayBuild(process.env);
  }
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON ||
    (!production && fs.existsSync('./google-services.json') ? './google-services.json' : undefined);
  checkGoogleServicesFile(googleServicesFile, androidPackage);
  if (process.env.EAS_BUILD_PLATFORM === 'android' && process.env.EAS_BUILD_PROFILE === 'preview' && !googleServicesFile) {
    throw new Error('Add the Preview Firebase Android client file before building the push-enabled APK.');
  }
  return {
    ...config,
    // Expo Hosting uses the server route manifest to match concrete student,
    // request and conversation URLs to their dynamic route templates.
    web: process.env.CLU_WEB_PILOT === '1'
      ? { ...config.web, output: 'server' }
      : process.env.CLU_WEB_PRODUCTION === '1' ? { ...config.web, output: 'single' } : config.web,
    android: {
      ...config.android,
      package: androidPackage,
      ...(production && {
        // Overlay windows are useful to the dev client, but Clu never draws over other apps.
        blockedPermissions: [...new Set([...(config.android?.blockedPermissions ?? []), 'android.permission.SYSTEM_ALERT_WINDOW'])],
      }),
      ...(googleServicesFile && { googleServicesFile }),
    },
  };
};
