const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = readFileSync(process.env.APP_JS || './app.js', 'utf8');
assert.ok(/\ninit\(\);\s*$/.test(source));
function setup() {
  const nodes = new Map(), timers = new Map();
  let timerId = 0;
  function node(id) {
    if (!nodes.has(id)) {
      const attrs = new Map(), classes = new Set(), events = new Map();
      nodes.set(id, {
        dataset: {}, open: false,
        classList: { add: x => classes.add(x), remove: x => classes.delete(x),
          contains: x => classes.has(x), toggle: (x, on) => on ? classes.add(x) : classes.delete(x) },
        getAttribute: x => attrs.get(x), setAttribute: (x, v) => attrs.set(x,v),
        addEventListener: (x, fn) => events.set(x, fn), click: () => events.get('click')(),
        blur() {}, close() { this.open = false; }
      });
    }
    return nodes.get(id);
  }
  const ctx = vm.createContext({
    document: { getElementById: node, querySelectorAll: () => [] },
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(source.replace(/\ninit\(\);\s*$/, '') + '\nsetupDigitalRemote();', ctx);
  const button = node('mobileSettings'), panel = node('connectionColumn');
  const connect = () => vm.runInContext('connected = true; setStatus("connected", "Conectado", "Pronto");', ctx);
  return { button, panel, connect, node, advance() { for (const [id, entry] of timers) {
    if (entry.delay <= 1600) { timers.delete(id); entry.fn(); }
  } } };
}
test('status opened immediately after connection stays open past feedback timeout and closes on second tap', () => {
  const { button, panel, connect, advance } = setup();
  connect();
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  advance();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.ok(panel.classList.contains('connection-open'));
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.ok(!panel.classList.contains('connection-open'));
});
test('successful initial connection closes setup without waiting', () => {
  const { button, panel, connect, node } = setup();
  node('firstConnectionDialog').open = true;
  button.click();
  connect();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.ok(!panel.classList.contains('connection-open'));
  assert.equal(node('firstConnectionDialog').open, false);
});
test('a duplicate success notification does not close the open status panel', () => {
  const { button, connect, advance } = setup();
  connect();
  button.click();
  connect();
  advance();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
});
