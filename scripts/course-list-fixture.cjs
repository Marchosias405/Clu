/* global __dirname */
// Exercise the shared course list with a controllable clock and app lifecycle.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/courseList.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

module.exports = function courseListFixture(api, now = '2026-10-15T12:00:00Z') {
  const listeners = new Set(), timers = new Set(), clockListeners = new Set(), exports = {};
  const AppState = {
    addEventListener(_, fn) { listeners.add(fn); return { remove: () => listeners.delete(fn) }; },
  };
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === './serverClock') return {
        serverNow: () => new Date(now).getTime(),
        subscribeServerClock(fn) { clockListeners.add(fn); return () => clockListeners.delete(fn); },
      };
      if (name === 'react-native') return { AppState };
      if (name === '@/lib/courses') return api;
      throw new Error('Unexpected import ' + name);
    },
    setInterval(fn) { timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); },
  });
  return {
    exports,
    tick(date) { now = date; timers.forEach(fn => fn()); },
    resume(date) { now = date; listeners.forEach(fn => fn('active')); },
    calibrate(date) { now = date; clockListeners.forEach(fn => fn()); },
    subscriptions: () => listeners.size + timers.size + clockListeners.size,
  };
};

// Resolve the local boundary with the runtime's Vancouver rules. Older and newer
// time-zone databases disagree on the winter offset after 2026.
module.exports.vancouverMidnight = function vancouverMidnight(day) {
  const probe = Date.parse(day + 'T08:00:00Z');
  const hour = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver', hour: '2-digit', hourCycle: 'h23',
  }).format(probe);
  return probe - Number(hour) * 3_600_000;
};
