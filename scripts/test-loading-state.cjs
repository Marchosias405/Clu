/* global __dirname */
// Test real loading components at their native animation/navigation boundaries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
function componentSource(name) {
  return ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/components', name + '.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
}
const source = componentSource('LoadingState');
const mascotSource = componentSource('CluRaccoonTransition');
const tabSource = componentSource('TabRaccoon');
const phaseSource = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/useVisibleAnimationPhase.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const element = (type, props) => ({ type, props });
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children);
function harness(component = 'LoadingSkeleton', props = { variant: 'courses', label: 'Loading courses' }, options = {}) {
  const slots = [], effects = [], loops = [], configs = [], values = [], listeners = new Map(), navListeners = new Map();
  let cursor = 0, dirty = true, tree, allowed = options.allowed ?? true, focused = options.focused ?? true;
  const same = (a, b) => a?.length === b?.length && a.every((v, i) => Object.is(v, b[i]));
  function listen(map, name, fn) { if (!map.has(name)) map.set(name, new Set()); map.get(name).add(fn); return () => map.get(name).delete(fn); }
  const navigation = options.outsideNavigator ? undefined : {
    isFocused: () => focused, addListener: (name, fn) => listen(navListeners, name, fn),
  };
  const React = {
    useContext: () => navigation,
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useState(initial) { const i = cursor++; slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, value => { if (value !== slots[i].value) { slots[i].value = value; dirty = true; } }]; },
    useEffect(fn, deps) { const i = cursor++; slots[i] ??= {}; const slot = slots[i];
      if (!same(slot.deps, deps)) effects.push(() => { slot.cleanup?.(); slot.deps = deps; slot.cleanup = fn(); }); },
  };
  class Value {
    constructor(initial) { this.initial = initial; this.value = initial; this.stops = 0; values.push(this); }
    stopAnimation() { this.stops++; }
    setValue(value) { this.value = value; }
    interpolate(config) { return { value: this, config }; }
  }
  const appState = { currentState: 'appState' in options ? options.appState : 'active', addEventListener(name, fn) { return { remove: listen(listeners, name, fn) }; } };
  const modules = {
    react: React, 'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    '@expo/vector-icons': { Ionicons: 'Icon' }, '@react-navigation/native': { NavigationContext: 'NavigationContext' },
    '../assets/images/clu-raccoon.png': 'raccoon-image',
    'expo-image': { Image: 'ExpoImage' },
    '@/lib/motionPreference': { useMotionAllowed: () => allowed },
    'react-native': { AppState: appState, Platform: { OS: options.platform ?? 'android' }, useWindowDimensions: () => ({ width: options.width ?? 390, height: 844 }), Easing: { linear: 'linear' }, StyleSheet: { create: value => value }, Image: 'Image', Text: 'Text', View: 'View',
      Animated: { Value, View: 'AnimatedView', Image: 'AnimatedImage', timing(value, config) { configs.push(config); return { value, config }; },
        loop(animation) { const loop = { animation, started: false, stopped: false, start() { this.started = true; }, stop() { this.stopped = true; } }; loops.push(loop); return loop; },
      },
    },
  };
  function evaluate(code) {
    const exports = {};
    vm.runInNewContext(code, { exports, require(name) {
      if (name.startsWith('../assets/images/tab-raccoons/') && name.endsWith('.webp')) return name;
      assert.ok(name in modules, name); return modules[name];
    } });
    return exports;
  }
  modules['@/components/CluRaccoonTransition'] = evaluate(mascotSource);
  modules['@/lib/useVisibleAnimationPhase'] = evaluate(phaseSource);
  const exports = component === 'TabRaccoon' ? evaluate(tabSource) : evaluate(source);
  function expand(node) {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type(node.props));
    return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  }
  function render() {
    let rounds = 0;
    do { assert.ok(++rounds < 10, 'render settles'); dirty = false; cursor = 0; tree = expand(exports[component](props));
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  render();
  return { tree: () => tree, nodes: () => nodes(tree), values, loops, configs,
    activeLoops: () => loops.filter(loop => loop.started && !loop.stopped).length,
    reduce(reduced) { allowed = !reduced; render(); },
    state(next) { appState.currentState = next; listeners.get('change')?.forEach(fn => fn(next)); render(); },
    nativeEvent(name) { listeners.get(name)?.forEach(fn => fn()); render(); },
    focus(next) { focused = next; navListeners.get(next ? 'focus' : 'blur')?.forEach(fn => fn()); render(); },
    update(next) { props = { ...props, ...next }; render(); },
    close() { slots.forEach(slot => slot?.cleanup?.()); },
    listeners: () => [...listeners.values(), ...navListeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}
test('a skeleton group uses one native nonblocking loop, regardless of row count', () => {
  const h = harness('LoadingSkeleton', { variant: 'courses', label: 'Loading courses', rows: 5 });
  assert.equal(h.activeLoops(), 1); assert.equal(h.configs.length, 1);
  assert.equal(h.configs[0].useNativeDriver, true); assert.equal(h.configs[0].isInteraction, false);
  assert.equal(h.configs[0].duration, 1800);
  h.update({ rows: 2 }); assert.equal(h.activeLoops(), 1); assert.equal(h.loops.length, 1);
  h.close(); assert.equal(h.activeLoops(), 0); assert.equal(h.listeners(), 0);
});
test('each tab keeps its decorative pose when the route loses focus or motion is reduced', () => {
  for (const scene of ['home', 'courses', 'requests', 'messages', 'profile']) {
    const h = harness('TabRaccoon', { scene });
    const pose = () => h.nodes().find(n => n.type === 'ExpoImage').props.source;
    const asset = part => `../assets/images/tab-raccoons/${scene}-${part}.webp`;
    assert.equal(pose(), asset('loop'));
    assert.equal(h.tree().props['aria-hidden'], true);
    assert.equal(h.tree().props.pointerEvents, 'none');
    assert.equal(h.tree().props.style.position, 'absolute');
    assert.ok(h.tree().props.style.opacity > 0 && h.tree().props.style.opacity < 0.25);
    assert.ok(h.tree().props.style.width > 0 && h.tree().props.style.width <= 390);
    assert.equal(h.configs.length, 0, 'no JS or native transform loop is needed');
    h.focus(false); assert.equal(pose(), asset('rest'));
    h.focus(true); assert.equal(pose(), asset('loop'));
    h.state('background'); assert.equal(pose(), asset('rest'));
    h.state('active'); assert.equal(pose(), asset('loop'));
    h.nativeEvent('blur'); assert.equal(pose(), asset('rest'));
    h.nativeEvent('focus'); assert.equal(pose(), asset('loop'));
    h.reduce(true); assert.equal(pose(), asset('rest'));
    h.focus(false); h.focus(true); assert.equal(pose(), asset('rest'));
    h.close(); assert.equal(h.listeners(), 0);
  }
});
test('web and Android display one joined illustration at the responsive canvas size', () => {
  for (const scene of ['home', 'courses', 'requests', 'messages', 'profile']) {
    for (const [platform, width] of [['android', 390], ['web', 320], ['web', 1440]]) {
      const h = harness('TabRaccoon', { scene }, { width, platform, allowed: false });
      const images = h.nodes().filter(n => n.type === 'ExpoImage');
      assert.equal(images.length, 1);
      const size = h.tree().props.style.width;
      assert.equal(images[0].props.style.width, size);
      assert.equal(images[0].props.style.height, size);
      assert.equal(images[0].props.source, images[0].props.placeholder);
      const read = () => fs.readFileSync(path.resolve(__dirname, '../src/components', h.nodes().find(n => n.type === 'ExpoImage').props.source));
      assert.equal(read().includes('ANIM'), false, 'reduced motion uses an actual still');
      h.reduce(false);
      assert.ok(read().includes('ANMF'), 'visible tab ships with encoded animation frames');
      h.close();
    }
  }
});
test('Reduce Motion, hidden screens, background and Android notification shade pause loading loops', () => {
  const h = harness();
  h.reduce(true); assert.equal(h.activeLoops(), 0); assert.equal(h.values[0].value, 0.5);
  h.reduce(false); assert.equal(h.activeLoops(), 1);
  h.focus(false); assert.equal(h.activeLoops(), 0);
  h.state('background'); h.focus(true); assert.equal(h.activeLoops(), 0);
  h.state('active'); assert.equal(h.activeLoops(), 1);
  h.nativeEvent('blur'); assert.equal(h.activeLoops(), 0);
  h.nativeEvent('focus'); assert.equal(h.activeLoops(), 1);
  h.state('inactive'); assert.equal(h.activeLoops(), 0);
  h.close(); assert.equal(h.listeners(), 0);
});
test('unknown app state and reduced motion start static; startup buffers work outside a navigator', () => {
  const h = harness('LoadingState', { title: 'Opening Clu', fullScreen: true }, { outsideNavigator: true, appState: null });
  assert.equal(h.activeLoops(), 0); assert.equal(h.values[0].value, 0.5);
  h.state('active'); assert.equal(h.activeLoops(), 1);
  h.reduce(true); assert.equal(h.activeLoops(), 0); assert.match(text(h.tree()), /Opening Clu/); h.close();
  const staticLoader = harness('LoadingNotice', { label: 'Refreshing courses' }, { allowed: false });
  assert.equal(staticLoader.activeLoops(), 0); assert.equal(staticLoader.values[0].value, 0.5); staticLoader.close();
});
test('the raccoon stays visible with reduced motion and shares the existing loading loop', () => {
  for (const [component, props] of [
    ['LoadingState', { title: 'Opening Clu' }],
    ['LoadingSkeleton', { variant: 'reviews', label: 'Loading reviews' }],
  ]) {
    const h = harness(component, props, { allowed: false });
    const image = () => h.nodes().find(node => node.props.source === 'raccoon-image');
    assert.equal(image().props.accessible, false);
    assert.equal(h.activeLoops(), 0);
    assert.ok(h.nodes().some(n => n.props['aria-hidden'] && n.props.pointerEvents === 'none'));
    h.reduce(false);
    assert.equal(h.activeLoops(), 1);
    const style = Object.assign({}, ...image().props.style);
    const motions = style.transform.flatMap(Object.values);
    assert.ok(motions.length > 0);
    for (const motion of motions) {
      assert.equal(motion.value, h.loops[0].animation.value);
      assert.ok(new Set(motion.config.outputRange).size > 1, 'visible change of pose');
    }
    h.reduce(true);
    assert.equal(h.activeLoops(), 0);
    assert.ok(image());
    assert.equal(text(h.tree()), props.title || props.label);
    h.close();
    assert.equal(h.listeners(), 0);
  }
});
test('each variant exposes one honest loading status, no fake controls, data or percentage', () => {
  for (const variant of ['courses', 'requests', 'people', 'inbox', 'conversation', 'profile', 'reviews', 'points', 'interests', 'details']) {
    const h = harness('LoadingSkeleton', { variant, label: 'Loading fixture' });
    const statuses = h.nodes().filter(node => node.props.accessibilityRole === 'progressbar');
    assert.equal(statuses.length, 1, variant); assert.equal(statuses[0].props.accessibilityLabel, 'Loading fixture');
    assert.equal(statuses[0].props.accessibilityState.busy, true); assert.equal(statuses[0].props.accessibilityValue, undefined);
    assert.equal(statuses[0].props.pointerEvents, 'none'); assert.equal(text(h.tree()), 'Loading fixture');
    assert.ok(!h.nodes().some(node => node.props.onPress || node.props.onChangeText || node.type === 'TextInput'));
    assert.ok(h.nodes().some(node => node.props.importantForAccessibility === 'no-hide-descendants'));
    h.close();
  }
});
test('placeholder row count is bounded and loading does not create timers or defer children', () => {
  const one = harness('LoadingSkeleton', { variant: 'people', label: 'Loading', rows: 1 });
  const huge = harness('LoadingSkeleton', { variant: 'people', label: 'Loading', rows: 999 });
  const five = harness('LoadingSkeleton', { variant: 'people', label: 'Loading', rows: 5 });
  assert.equal(huge.nodes().length, five.nodes().length); assert.ok(one.nodes().length < five.nodes().length);
  for (const h of [one, huge, five]) h.close();
});
test('waiting text stays visible through motion changes and each component cleans up on repeated mounts', () => {
  for (const [component, props] of [['LoadingState', { title: 'Checking access', detail: 'This may take a moment.' }], ['LoadingNotice', { label: 'Saving changes' }]]) {
    for (let i = 0; i < 3; i++) {
      const h = harness(component, props), before = text(h.tree()); h.reduce(true);
      assert.equal(text(h.tree()), before); assert.equal(h.tree().props.accessibilityState.busy, true);
      assert.equal(h.tree().props.accessibilityValue, undefined); h.close(); assert.equal(h.activeLoops(), 0); assert.equal(h.listeners(), 0);
    }
  }
});
