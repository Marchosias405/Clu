/* global __dirname */
// Run the production subscription in isolated and local Realtime tests.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const file = path.resolve(__dirname, '../src/lib/activitySignals.ts');
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
module.exports = (RealtimeClient, env) => {
  const signals = {};
  vm.runInNewContext(code, { exports: signals, require(name) {
    if (name === '@supabase/supabase-js') return { RealtimeClient };
    if (name === './env') return { env };
    throw Error('Unexpected activity import: ' + name);
  } }, { filename: file });
  return signals;
};
