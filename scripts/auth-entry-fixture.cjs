/* global __dirname */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const filename = path.resolve(__dirname, '../src/demo/mode.ts');
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Each screen harness is a fresh app. Read the real gate on every render.
module.exports = function authEntry() {
  const mode = {};
  vm.compileFunction(code, ['exports'], { filename })(mode);
  return { DemoButton: 'DemoButton', useAuthEntry: () => ({
    busy: mode.entryBusy(), enter: mode.enterWhenIdle,
  }) };
};
