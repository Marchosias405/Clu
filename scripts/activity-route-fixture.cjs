/* global __dirname */
// Run the same topic builder in both the isolated and local Realtime transports.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const file = path.resolve(__dirname, '../src/lib/activityRoute.ts');
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const route = {};
vm.runInNewContext(code, { exports: route, TextDecoder, require(name) {
  if (name === 'base64-js') return require(name);
  throw Error('Unexpected routing import: ' + name);
} }, { filename: file });
module.exports = route;
