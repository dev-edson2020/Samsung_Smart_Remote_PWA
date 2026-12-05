const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = readFileSync(process.env.APP_JS || './app.js', 'utf8');
assert.match(source, /\ninit\(\);\s*$/);

function setup({wakeResult = 'sent', initialPower = 'on', savedTokens = new Map(), local = new Map()} = {}) {
  const nodes = new Map(), timers = new Map(), sockets = [];
  let timerId = 0, now = 0, wakes = 0;
  const powerRequests = [];

  function node(id) {
    if (!nodes.has(id)) {
      const attrs = new Map(), classes = new Set(), events = new Map();
      nodes.set(id, {
        dataset: {}, value: '192.168.1.4', open: false,
        classList: { add: (...xs) => xs.forEach(x => classes.add(x)),
          remove: (...xs) => xs.forEach(x => classes.delete(x)),
          contains: x => classes.has(x),
          toggle: (x, on) => on ? classes.add(x) : classes.delete(x) },
        getAttribute: x => attrs.get(x), setAttribute: (x, v) => attrs.set(x,v),
        addEventListener: (x, fn) => events.set(x, fn), click: () => events.get('click')(),
        fire: (x, event) => events.get(x)?.(event),
        blur() {}, close() { this.open = false; }
      });
    }
    return nodes.get(id);
  }

  class Socket {
    static OPEN = 1;
    static CLOSING = 2;
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.events = new Map(); sockets.push(this); }
    addEventListener(type, fn) { this.events.set(type, fn); }
    emit(type, event = {}) { this.events.get(type)?.(event); }
    open() { this.readyState = 1; this.emit('open'); }
    close() { if (this.readyState >= 2) return; this.readyState = 3; this.emit('close'); }
    send(message) { this.sent.push(JSON.parse(message)); }
    pair(token = '789') { this.emit('message', {data: JSON.stringify({event: 'ms.channel.connect', data: {token}})}); }
  }

  const powerControl = node('testPowerButton');
  powerControl.dataset.key = 'KEY_POWER';
  const ctx = vm.createContext({
    document: { getElementById: node, querySelectorAll: selector => selector === '.digital-btn' ? [powerControl] : [], visibilityState: 'visible' },
    navigator: {onLine: true}, WebSocket: Socket, URL, URLSearchParams, btoa, console,
    localStorage: {getItem: k => local.get(k), setItem: (k,v) => local.set(k,v), removeItem: k => local.delete(k)},
    setTimeout(fn, delay) { timers.set(++timerId, { fn, at: now + delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); }, clearInterval(id) { timers.delete(id); }
  });
  ctx.window = ctx;
  ctx.matchMedia = () => ({ matches: false });
  ctx.isSecureContext = true;
  ctx.SamsungRemoteNative = { setTvIp() {}, rememberTv() {}, wakeTv() { wakes++; return Array.isArray(wakeResult) ? (wakeResult[wakes - 1] ?? 'sent') : wakeResult; },
    getTvToken: ip => savedTokens.get(ip) ?? '',
    saveTvToken: (ip, token) => savedTokens.set(ip, token),
    clearTvToken: ip => savedTokens.delete(ip),
    requestTvPowerState(ip, id) {
      powerRequests.push({ip, id});
      if (initialPower) ctx.receiveTvPowerState(id, initialPower);
    }
  };
  vm.runInContext(source.replace(/\ninit\(\);\s*$/, '') + '\nrestoreWakeReport(); setupDigitalRemote();', ctx);
  const button = node('mobileSettings'), panel = node('connectionColumn');
  const advance = ms => {
    const end = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([,t]) => t.at <= end).sort((a,b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); now = next[1].at; next[1].fn();
    }
    now = end;
  };

  return { button, panel, powerControl, advance, node, sockets, get wakes() { return wakes; },
    reportPower: (state, id = powerRequests.at(-1)?.id) => ctx.receiveTvPowerState(id, state),
    powerRequests,
    opened: () => panel.classList.contains('connection-open'),
    status: () => node('statusText').textContent,
    confirm: () => panel.classList.contains('connection-confirming'),
    connect: () => ctx.connectToTv(),
    power: () => ctx.sendKey('KEY_POWER'),
    back: () => ctx.dismissConnectionUi(),
    paired(token = '789') { ctx.connectToTv(); const s = sockets.at(-1); s.open(); s.pair(token); return s; }
  };
}
test('manual connection shows Conectando, then closes the setup at exactly one second', () => {
  const t = setup();
  t.button.click();
  t.connect();
  assert.equal(t.status(), 'Conectando');
  const s = t.sockets[0]; s.open(); s.pair();
  assert.equal(t.status(), 'Conectado à TV');
  assert.ok(t.confirm());
  assert.equal(t.node('tvIp').readOnly, true);
  t.advance(999);
  assert.ok(t.opened());
  t.advance(1);
  assert.equal(t.opened(), false);
  assert.equal(t.button.getAttribute('aria-expanded'), 'false');
});
test('Conectar only disappears after TV confirmation and returns when the TV disconnects', () => {
  const t = setup();
  t.button.click();
  t.connect();
  const action = t.node('connectCta');
  assert.equal(action.hidden, false);
  const s = t.sockets[0]; s.open();
  assert.equal(action.hidden, false);
  s.pair(); s.pair();
  assert.equal(action.hidden, true);
  t.advance(1000);
  t.button.click();
  assert.equal(t.opened(), false);
  s.close();
  assert.equal(action.hidden, false);
});
test('disconnected configuration does not time out; Android back consumes it once', () => {
  const t = setup();
  t.button.click();
  t.advance(6000);
  assert.ok(t.opened());
  assert.equal(t.back(), true);
  assert.equal(t.opened(), false);
  assert.equal(t.back(), false);
});
test('Android back cancels timed connection feedback without leaving a stale timer', () => {
  const t = setup();
  t.button.click(); const s = t.paired();
  assert.equal(t.back(), true);
  assert.equal(t.opened(), false);
  t.advance(500); s.close(); t.button.click();
  t.advance(500);
  assert.ok(t.opened());
});
test('Power sends a single off command, shows Desligando, then wakes and reconnects without opening settings', () => {
  const t = setup({initialPower: null});
  const s = t.paired();
  t.button.click();
  t.power();
  assert.equal(t.status(), 'Desligando');
  assert.equal(t.opened(), false);
  t.button.click();
  assert.equal(t.opened(), false);
  assert.deepEqual(s.sent.filter(x => x.method === 'ms.remote.control').map(x => x.params.DataOfCmd), ['KEY_POWER']);
  s.close();
  assert.equal(t.status(), 'TV em espera');
  assert.equal(t.node('connectCta').hidden, true);
  t.button.click();
  assert.equal(t.opened(), false);
  t.power();
  assert.equal(t.wakes, 1);
  assert.equal(t.status(), 'Ligando a TV');
  assert.equal(t.opened(), false);
  t.advance(699);
  assert.equal(t.sockets.length, 1);
  t.advance(1);
  const reopened = t.sockets.at(-1);
  assert.match(reopened.url, /[?&]token=789/);
  reopened.open(); reopened.pair(); t.reportPower('on');
  t.advance(1499);
  assert.equal(t.status(), 'Confirmando que a TV ligou');
  t.advance(1); t.reportPower('on');
  assert.equal(t.status(), 'Conectado à TV');
  assert.equal(t.opened(), false);
});
test('failed wake keeps the existing notification and does not schedule a reconnect', () => {
  const t = setup({wakeResult: 'missing_mac'});
  t.button.click();
  t.power();
  assert.equal(t.status(), 'Não foi possível enviar o sinal');
  assert.equal(t.opened(), false);
  t.advance(30000);
  assert.equal(t.sockets.length, 0);
});
test('Power keeps retrying past the former 30 second cutoff and reconnects once the TV wakes', () => {
  const t = setup();
  const original = t.paired();
  t.power(); original.close(); t.power();
  t.advance(45000);
  assert.match(t.status(), /Aguardando a TV ligar/);
  assert.equal(t.node('connectCta').hidden, true);
  assert.equal(t.opened(), false);
  assert.equal(t.wakes, 4);
  while (t.sockets.at(-1).readyState >= 2) t.advance(1000);
  const late = t.sockets.at(-1);
  assert.match(late.url, /[?&]token=789/);
  late.open(); t.advance(12000); late.pair(); t.advance(3000);
  assert.equal(t.status(), 'Conectado à TV');
  t.advance(120000);
  assert.equal(t.status(), 'Conectado à TV');
});

test('an explicit wake retries even if the previously paired TV did not issue a token', () => {
  const t = setup();
  const original = t.paired('');
  t.power(); original.close(); t.power();
  t.advance(2500);
  const first = t.sockets.at(-1);
  first.close();
  t.advance(1500);
  assert.notEqual(t.sockets.at(-1), first);
  t.sockets.at(-1).open();
  assert.equal(t.status(), 'Aguardando autorização');
  t.advance(12000);
  t.sockets.at(-1).pair();
  t.advance(3000);
  assert.equal(t.status(), 'Conectado à TV');
});

test('an unanswered wake has a clear, non-final message and allows manual reconnection', () => {
  const t = setup({initialPower: null});
  const original = t.paired();
  t.power(); original.close(); t.power();
  t.advance(119999);
  assert.match(t.status(), /Aguardando a TV ligar/);
  t.advance(1);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  assert.equal(t.node('connectCta').hidden, false);
  assert.equal(t.opened(), false);
  t.advance(30000);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  t.connect();
  assert.equal(t.status(), 'Conectando');
  t.sockets.at(-1).open();
  t.sockets.at(-1).pair();
  assert.equal(t.status(), 'Conectado à TV');
});

test('TV permission instruction appears only while pairing without a saved token', () => {
  const t = setup();
  t.connect();
  t.sockets[0].open();
  assert.equal(t.status(), 'Aguardando autorização');
  assert.equal(t.node('statusDetail').textContent, 'Se a TV pedir acesso, selecione Permitir.');
  t.sockets[0].pair();
  t.sockets[0].close();
  t.advance(2000);
  t.sockets[1].open();
  assert.equal(t.status(), 'Conectando à TV');
  assert.doesNotMatch(t.node('statusDetail').textContent, /Permitir/);
});

test('a standby handshake cannot cancel Wake-on-LAN or report connected before power is on', () => {
  const t = setup({initialPower: null});
  const original = t.paired();
  t.power(); original.close(); t.power();
  t.advance(2500);
  const standby = t.sockets.at(-1);
  standby.open(); standby.pair();
  t.reportPower('standby');
  assert.equal(t.status(), 'Aguardando a TV ligar');
  assert.match(t.node('statusDetail').textContent, /ainda está em espera/);
  assert.equal(t.node('connectCta').hidden, true);
  t.advance(3000);
  assert.equal(t.wakes, 2);
  assert.equal(t.powerRequests.length, 2);
  t.reportPower('standby');
  assert.deepEqual(standby.sent.filter(x => x.method === 'ms.remote.control')
    .map(x => x.params.DataOfCmd), ['KEY_POWERON']);
  t.advance(3000);
  t.reportPower('on');
  assert.equal(t.status(), 'Confirmando que a TV ligou');
  t.advance(3000);
  t.reportPower('on');
  assert.equal(t.status(), 'Conectado à TV');
  t.advance(120000);
  assert.equal(t.wakes, 4);
});

test('missing and late power replies cannot report that the TV woke', () => {
  const t = setup({initialPower: null});
  const original = t.paired();
  t.power(); original.close(); t.power(); t.advance(2500);
  const standby = t.sockets.at(-1);
  standby.open(); standby.pair();
  const first = t.powerRequests.at(-1).id;
  t.advance(8500);
  assert.equal(t.status(), 'Aguardando a TV ligar');
  assert.equal(standby.sent.filter(x => x.method === 'ms.remote.control').length, 0);
  t.reportPower('on', first);
  assert.equal(t.status(), 'Aguardando a TV ligar');
  t.advance(109000);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  t.reportPower('on');
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  assert.equal(t.node('connectCta').hidden, false);
});


test('authorization rejection cannot terminate a Power wake or flood permission requests', () => {
  const t = setup({initialPower: null});
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(2500);
  const reject = socket => socket.emit('message', {data: JSON.stringify({event: 'ms.channel.unauthorized'})});
  const first = t.sockets.at(-1);
  first.open(); reject(first);
  assert.equal(t.status(), 'Aguardando a TV ligar');
  assert.equal(t.node('connectCta').hidden, true);
  t.advance(1500);
  const second = t.sockets.at(-1);
  assert.notEqual(first, second);
  assert.doesNotMatch(second.url, /[?&]token=/);
  second.open(); reject(second);
  t.advance(10000);
  assert.equal(t.sockets.at(-1), second);
  assert.equal(t.wakes, 4);
  assert.equal(t.status(), 'Aguardando a TV ligar');
  t.advance(106000);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  assert.match(t.node('lastWakeReportText').textContent, /autorização foi recusada/);
});

test('a failed later send cannot discard an in-progress attempt after an earlier send', () => {
  const t = setup({wakeResult: ['sent', 'error', 'sent']});
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(3500);
  assert.equal(t.wakes, 2);
  assert.equal(t.status(), 'Aguardando a TV ligar');
  const channel = t.sockets.at(-1);
  channel.open(); channel.pair(); t.advance(3000);
  assert.equal(t.status(), 'Conectado à TV');
});

test('one transient on report followed by standby cannot complete the Power attempt', () => {
  const t = setup({initialPower: null});
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(2500);
  const channel = t.sockets.at(-1);
  channel.open(); channel.pair(); t.reportPower('on');
  assert.equal(t.status(), 'Confirmando que a TV ligou');
  t.advance(3000); t.reportPower('standby');
  assert.equal(t.status(), 'Aguardando a TV ligar');
  assert.equal(t.node('connectCta').hidden, true);
});


test('the paired client token survives an Android app restart even with empty web storage', () => {
  const ip = '192.168.1.4';
  const savedTokens = new Map();
  const first = setup({savedTokens});
  first.connect();
  const channel = first.sockets[0]; channel.open();
  channel.emit('message', {data: JSON.stringify({
    event: 'ms.channel.connect',
    data: {id: 'current-client', clients: [
      {id: 'host', isHost: true, attributes: {token: 'never-use-host'}},
      {id: 'different-client', attributes: {token: 'never-use-other-client'}},
      {id: 'current-client', isHost: false, attributes: {token: 'paired-token'}}
    ]}
  })});
  assert.equal(first.status(), 'Conectado à TV');
  assert.equal(savedTokens.get(ip), 'paired-token');
  const afterUpdate = setup({savedTokens});
  afterUpdate.connect();
  assert.equal(new URL(afterUpdate.sockets[0].url).searchParams.get('token'), 'paired-token');
  afterUpdate.sockets[0].open();
  assert.equal(afterUpdate.status(), 'Conectando à TV');
});

test('missing or foreign client token data must not replace the current authorization', () => {
  const ip = '192.168.1.4';
  const savedTokens = new Map([[ip, 'existing-token']]);
  const t = setup({savedTokens});
  t.connect();
  const channel = t.sockets[0]; channel.open();
  for (const data of [
    {id: 'current-client', clients: [{id: 'other-client', attributes: {token: 'wrong-token'}}]},
    {id: 'current-client', clients: [{id: 'current-client', isHost: true, attributes: {token: 'host-token'}}]},
    {id: 'current-client', token: {}, clients: [{id: 'current-client', attributes: {token: false}}]}
  ]) {
    channel.emit('message', {data: JSON.stringify({event: 'ms.channel.connect', data})});
    assert.equal(savedTokens.get(ip), 'existing-token');
  }
});


test('a touch shows Power feedback before opening the native wake flow', () => {
  const t = setup();
  t.powerControl.fire('pointerdown', {pointerType: 'touch', button: 0, pointerId: 1, preventDefault() {}});
  assert.equal(t.powerControl.classList.contains('power-pressed'), true);
  t.powerControl.fire('pointerup', {});
  t.powerControl.fire('click', {detail: 1});
  t.advance(89);
  assert.equal(t.wakes, 0);
  t.advance(1);
  assert.equal(t.wakes, 1);
  t.advance(160);
  assert.equal(t.powerControl.classList.contains('power-pressed'), false);
});

test('the mobile status is concise without losing the full connection detail', () => {
  const t = setup();
  const old = t.paired();
  assert.equal(t.node('connectionLabel').textContent, 'CONECTADO');
  assert.equal(t.node('connectionBadge').title, 'Conectado à TV');
  t.power(); old.close();
  assert.equal(t.node('connectionLabel').textContent, 'EM ESPERA');
  t.power(); t.advance(700);
  assert.equal(t.node('connectionLabel').textContent, 'LIGANDO TV');
  assert.equal(t.status(), 'Aguardando a TV ligar');
});


test('Connect is hidden only while standby is intentional and returns when Power fails', () => {
  const t = setup({wakeResult: 'missing_mac'});
  const active = t.paired();
  t.power();
  assert.equal(t.node('connectCta').hidden, true);
  t.advance(4500); // Same outcome even when the TV has not closed the WebSocket.
  assert.equal(t.status(), 'TV em espera');
  assert.equal(t.node('connectCta').hidden, true);
  assert.equal(active.readyState, 1);
  active.close(); // Deep standby: the TV closes the authorized connection.
  t.power();
  assert.equal(t.status(), 'Não foi possível enviar o sinal');
  assert.equal(t.node('connectCta').hidden, false);
  t.button.click();
  assert.equal(t.opened(), true);
});


test('the last Power failure remains visible after a new connection status and app restart', () => {
  const local = new Map();
  const t = setup({initialPower: null, local});
  assert.equal(t.node('lastWakeReport').hidden, true);
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(120000);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  const report = t.node('lastWakeReportText').textContent;
  assert.equal(t.node('lastWakeReport').hidden, false);
  assert.match(report, /Sinal de rede: 4\/4 envios/);
  t.connect();
  assert.equal(t.node('statusDetail').textContent, 'Aguardando a resposta da televisão...');
  assert.equal(t.node('lastWakeReportText').textContent, report);
  const afterRestart = setup({local});
  assert.equal(afterRestart.node('lastWakeReport').hidden, false);
  assert.equal(afterRestart.node('lastWakeReportText').textContent, report);
});


test('warm standby keeps the authorized session without opening another pairing socket', () => {
  const t = setup({initialPower:null});
  const session = t.paired();
  t.power(); t.advance(4500);
  assert.equal(t.status(), 'TV em espera');
  assert.equal(t.node('connectCta').hidden, true);
  session.pair();
  assert.equal(t.status(), 'TV em espera');
  t.power(); t.reportPower('standby');
  const keys = session.sent.filter(m => m.method === 'ms.remote.control').map(m => m.params.DataOfCmd);
  assert.deepEqual(keys, ['KEY_POWER', 'KEY_POWERON']);
  t.advance(3000); t.reportPower('on'); t.advance(1500); t.reportPower('on');
  assert.equal(t.status(), 'Conectado à TV');
  t.advance(15000);
  assert.equal(t.sockets.length, 1);
});

test('a stale warm-standby socket gives way to a new session without dropping the saved token', () => {
  const t = setup({initialPower: null});
  const stale = t.paired();
  t.power(); t.advance(4500);
  t.power(); t.advance(12000);
  const fresh = t.sockets.at(-1);
  assert.notEqual(fresh, stale);
  assert.match(fresh.url, /[?&]token=789/);
  assert.equal(stale.readyState, 3);
  assert.equal(t.status(), 'Aguardando a TV ligar');
  fresh.open(); fresh.pair(); t.reportPower('on'); t.advance(1500); t.reportPower('on');
  assert.equal(t.status(), 'Conectado à TV');
});


test('wake keeps going when Samsung Wi-Fi reports sending and preserves per-route diagnostics', () => {
  const t = setup({initialPower: null, wakeResult:['sent_both','sent_samsung','sent_standard','error']});
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(120000);
  const report = t.node('lastWakeReportText').textContent;
  assert.match(report, /Sinal de rede: 3\/4 envios/);
  assert.match(report, /Sinal Samsung por Wi-Fi: 2\/4 envios/);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
});

for (const handoff of ['timeout', 'close']) {
  test(`standby on a fresh authenticated channel after ${handoff} gets its own explicit Power On`, () => {
    const t = setup({initialPower: null, wakeResult: 'sent_both'});
    const old = t.paired('saved');
    const keys = socket => socket.sent.filter(m => m.method === 'ms.remote.control').map(m => m.params.DataOfCmd);
    t.power(); t.advance(4500); t.power();
    t.reportPower('standby'); t.advance(3000); t.reportPower('standby');
    assert.deepEqual(keys(old), ['KEY_POWER', 'KEY_POWERON']);
    if (handoff === 'close') {
      old.close(); t.advance(1500);
    } else {
      t.advance(9000);
    }
    const fresh = t.sockets.at(-1);
    assert.notEqual(fresh, old);
    assert.equal(new URL(fresh.url).searchParams.get('token'), 'saved');
    fresh.open();
    assert.deepEqual(keys(fresh), []);
    fresh.pair('saved');
    t.reportPower('standby'); t.advance(3000); t.reportPower('standby');
    assert.deepEqual(keys(fresh), ['KEY_POWERON']);
    assert.equal(t.status(), 'Aguardando a TV ligar');
    t.advance(3000); t.reportPower('on'); t.advance(1500); t.reportPower('on');
    assert.equal(t.status(), 'Conectado à TV');
  });
}

test('Power touched during wake confirmation cannot turn the TV off when the preview ends', () => {
  const t = setup({initialPower: null});
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(700);
  const fresh = t.sockets.at(-1);
  fresh.open(); fresh.pair(); t.reportPower('on'); t.advance(1500);
  t.powerControl.fire('pointerdown', {pointerType: 'touch', preventDefault() {}});
  t.reportPower('on'); t.advance(90);
  assert.deepEqual(fresh.sent.filter(m => m.method === 'ms.remote.control'), []);
  assert.equal(t.status(), 'Conectado à TV');
});

test('Power touched while reconnecting cannot become an off command during touch feedback', () => {
  const t = setup();
  t.connect();
  const channel = t.sockets.at(-1);
  channel.open();
  t.powerControl.fire('pointerdown', {pointerType: 'touch', preventDefault() {}});
  channel.pair(); t.advance(90);
  assert.deepEqual(channel.sent.filter(m => m.method === 'ms.remote.control'), []);
  assert.equal(t.wakes, 1);
  assert.equal(t.status(), 'Ligando a TV');
});

test('a touch while turning off stays blocked even if standby starts during touch feedback', () => {
  const t = setup();
  const old = t.paired();
  t.power();
  t.powerControl.fire('pointerdown', {pointerType: 'touch', preventDefault() {}});
  old.close(); t.advance(90);
  assert.equal(t.wakes, 0);
  assert.equal(t.status(), 'TV em espera');
});

test('after prolonged standby, four native sends and an open WebSocket cannot confirm power', () => {
  const t = setup({initialPower: null, wakeResult: 'sent_both'});
  const old = t.paired('saved');
  t.power(); t.advance(4500); old.close(); t.advance(6 * 60 * 60 * 1000);
  assert.equal(t.sockets.length, 1);
  t.power(); t.advance(700);
  const fresh = t.sockets.at(-1);
  assert.equal(new URL(fresh.url).searchParams.get('token'), 'saved');
  fresh.open(); t.advance(120000);
  assert.equal(t.wakes, 4);
  assert.ok(t.powerRequests.length > 0);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  const report = t.node('lastWakeReportText').textContent;
  assert.match(report, /Sinal Samsung por Wi-Fi: 4\/4/);
  assert.match(report, /WebSocket aberto, sem confirmação de autorização/);
  assert.match(report, /Sem estado de energia informado/);
});

test('HTTP still reads standby after reuse expires while the new WebSocket awaits authorization', () => {
  const t = setup({initialPower: null, wakeResult: 'sent_both'});
  const old = t.paired('saved');
  t.power(); t.advance(4500); t.power();
  t.advance(12000);
  const fresh = t.sockets.at(-1);
  assert.notEqual(fresh, old);
  fresh.open();
  const before = t.powerRequests.length;
  t.advance(8000);
  assert.ok(t.powerRequests.length > before);
  t.reportPower('standby');
  assert.deepEqual(fresh.sent, []);
  t.advance(120000);
  const report = t.node('lastWakeReportText').textContent;
  assert.match(report, /Sinal Samsung por Wi-Fi: 4\/4/);
  assert.match(report, /Conexão anterior reutilizada/);
  assert.match(report, /WebSocket aberto, sem confirmação de autorização/);
  assert.match(report, /A TV informou modo de espera/);
  assert.doesNotMatch(report, /Comando de ligar enviado/);
});

test('two HTTP on reports can confirm power without granting control or requiring a WebSocket', () => {
  const t = setup({initialPower: 'on', wakeResult: 'sent_both'});
  const old = t.paired('saved');
  t.power(); old.close(); t.power();
  t.advance(120000);
  assert.ok(t.powerRequests.length >= 2);
  assert.equal(t.status(), 'TV informou ligada, controle indisponível');
  const report = t.node('lastWakeReportText').textContent;
  assert.match(report, /Nenhum novo WebSocket abriu/);
  assert.match(report, /duas leituras/);
  assert.ok(t.sockets.slice(1).every(s => s.sent.length === 0));
  assert.equal(t.node('connectCta').hidden, false);
});

test('an unknown HTTP result breaks on confirmation and standby requires an authorized channel for Power On', () => {
  const t = setup({initialPower: null});
  const old = t.paired();
  t.power(); old.close(); t.power();
  t.advance(700);
  const fresh = t.sockets.at(-1);
  fresh.open();
  assert.ok(t.powerRequests.length > 0);
  t.reportPower('standby');
  assert.deepEqual(fresh.sent, []);
  t.advance(3000); t.reportPower('on');
  t.advance(1500); t.reportPower('unknown');
  t.advance(3000); t.reportPower('on');
  fresh.pair();
  t.advance(1499);
  assert.notEqual(t.status(), 'Conectado à TV');
  assert.deepEqual(fresh.sent, []);
  t.advance(1); t.reportPower('standby');
  assert.deepEqual(fresh.sent.map(m => m.params.DataOfCmd), ['KEY_POWERON']);
  t.advance(3000); t.reportPower('on');
  t.advance(1500); t.reportPower('on');
  assert.equal(t.status(), 'Conectado à TV');
});
