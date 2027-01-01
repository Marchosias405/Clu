const fs = require('node:fs');

// Google Play's permanent Android ID. The existing app.json ID belongs to Preview.
const playPackage = 'com.marchosias405.clu';
const productionOrigin = 'https://ncinkovzwdwkxphkohzl.supabase.co';

function checkPlayBuild(env) {
  if (env.EXPO_PUBLIC_APP_ENV !== 'production' ||
      env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') !== productionOrigin ||
      !(env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.EXPO_PUBLIC_SUPABASE_ANON_KEY)) {
    throw new Error('Google Play requires Clu Production and its public Supabase configuration.');
  }
  if (!env.GOOGLE_SERVICES_JSON || !fs.existsSync(env.GOOGLE_SERVICES_JSON)) {
    throw new Error('Add the Production Firebase Android client file before building for Google Play.');
  }
}

module.exports = { playPackage, checkPlayBuild, productionOrigin };
