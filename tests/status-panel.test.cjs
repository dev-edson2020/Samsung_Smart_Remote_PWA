const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = readFileSync(process.env.APP_JS || './app.js', 'utf8');
assert.match(source, /\ninit\(\);\s*$/);

function setup({wakeResult = 'sent', initialPower = 'on', savedTokens = new Map(), local = new Map(), nativeIp = '', wifi = 'home'} = {}) {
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
    getTvWifiNetwork: () => wifi,
    getSavedTvIp: () => nativeIp,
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
    setVisible: visible => { ctx.document.visibilityState = visible ? 'visible' : 'hidden'; },
    resumeNative: () => ctx.resumeTvConnection?.(),
    restoreIp: () => { node('tvIp').value = ctx.savedTvIp(); },
    wifiChange: next => { wifi = next; ctx.tvWifiNetworkChanged?.(); },
    netOffline: () => { ctx.navigator.onLine = false; ctx.handleConnectionOffline?.(); },
    launch: name => ctx.launchApp(name),
    power: () => ctx.sendKey('KEY_POWER'),
    volumeUp: () => ctx.sendKey('KEY_VOLUP'),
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
  const t = setup();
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
  reopened.open(); reopened.pair();
  t.advance(1499);
  assert.equal(t.status(), 'Confirmando que a TV ligou');
  t.advance(1);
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
  assert.equal(t.node('connectCta').hidden, false);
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
  const t = setup();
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


test('declining permission does not start a second pairing request, and wake packets continue', () => {
  const t = setup();
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(2500);
  const first = t.sockets.at(-1);
  first.open();
  first.emit('message', {data: JSON.stringify({event: 'ms.channel.unauthorized'})});
  assert.equal(t.status(), 'Aguardando a TV ligar');
  assert.equal(t.node('connectCta').hidden, false);
  t.advance(11500);
  assert.equal(t.sockets.at(-1), first);
  assert.equal(t.wakes, 4);
  t.advance(106000);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  assert.match(t.node('lastWakeReportText').textContent, /autorização foi recusada/);
  t.connect();
  assert.notEqual(t.sockets.at(-1), first);
  t.sockets.at(-1).open();
  t.sockets.at(-1).pair('new-approved-token');
  assert.equal(t.status(), 'Conectado à TV');
});

test('the auxiliary channel reuses the approved TV token and a refusal leaves the remote usable', async () => {
  const t = setup();
  const remote = t.paired('approved-token');
  const launch = t.launch('NETFLIX');
  const auxiliary = t.sockets.at(-1);
  assert.notEqual(auxiliary, remote);
  assert.equal(new URL(auxiliary.url).searchParams.get('token'), 'approved-token');
  auxiliary.open();
  auxiliary.emit('message', {data: JSON.stringify({event: 'ms.channel.unauthorized'})});
  await launch;
  assert.equal(auxiliary.readyState, 3);
  assert.equal(remote.readyState, 1);
  assert.equal(t.status(), 'Conectado à TV');
  assert.ok(remote.sent.some(m => m.params?.event === 'ed.apps.launch'));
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
  const t = setup({local});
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
  const t = setup({wakeResult:['sent_both','sent_samsung','sent_standard','error']});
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
  assert.equal(t.powerRequests.length, 0);
  assert.equal(t.status(), 'Ligação da TV não confirmada');
  const report = t.node('lastWakeReportText').textContent;
  assert.match(report, /Sinal Samsung por Wi-Fi: 4\/4/);
  assert.match(report, /WebSocket aberto, sem confirmação de autorização/);
  assert.match(report, /Sem estado de energia informado/);
});

test('returning from Android recents keeps an authorized socket and the connected status', () => {
  const t = setup();
  const live = t.paired('stored');
  t.setVisible(false);
  t.advance(9000);
  t.setVisible(true);
  t.resumeNative();
  assert.equal(t.sockets.length, 1);
  assert.equal(live.readyState, 1);
  assert.equal(t.status(), 'Conectado à TV');
});

test('returning from Android recents recovers a dropped socket at once using the last permission', () => {
  const t = setup();
  const old = t.paired('stored');
  t.setVisible(false);
  old.close();
  t.advance(2500);
  assert.equal(t.sockets.length, 1);
  t.setVisible(true);
  t.resumeNative();
  t.resumeNative();
  assert.equal(t.sockets.length, 2);
  const fresh = t.sockets.at(-1);
  assert.equal(new URL(fresh.url).searchParams.get('token'), 'stored');
  fresh.open(); fresh.pair('stored');
  assert.equal(t.status(), 'Conectado à TV');
});

test('Android retains a working LAN socket even if the device reports no internet', () => {
  const t = setup();
  const live = t.paired('stored');
  t.netOffline();
  t.resumeNative();
  assert.equal(t.sockets.length, 1);
  assert.equal(live.readyState, 1);
  assert.equal(t.status(), 'Conectado à TV');
});

test('Android can retry the local TV even when the device reports no internet', () => {
  const t = setup();
  const live = t.paired('stored');
  t.netOffline();
  live.close();
  t.advance(2000);
  assert.equal(t.sockets.length, 2);
  assert.equal(new URL(t.sockets.at(-1).url).searchParams.get('token'), 'stored');
});

test('returning from Android recents does not wake a TV switched off by the app', () => {
  const t = setup();
  const old = t.paired('stored');
  t.power(); old.close();
  t.setVisible(true); t.resumeNative(); t.advance(5000);
  assert.equal(t.sockets.length, 1);
  assert.equal(t.wakes, 0);
});

test('mobile data alone pauses without opening a TV socket and home Wi-Fi reuses pairing', () => {
  const savedTokens = new Map([['192.168.1.4', 'stored']]);
  const t = setup({wifi: '', savedTokens});
  t.resumeNative();
  assert.equal(t.status(), 'TV não encontrada');
  assert.match(t.node('statusDetail').textContent, /mesmo Wi-Fi/);
  t.resumeNative();
  t.advance(180000);
  assert.equal(t.sockets.length, 0);
  t.wifiChange('home');
  assert.equal(t.sockets.length, 1);
  assert.equal(new URL(t.sockets[0].url).searchParams.get('token'), 'stored');
  assert.equal(t.wakes, 0);
  t.sockets[0].open(); t.sockets[0].pair();
  assert.equal(t.status(), 'Conectado à TV');
});

test('an unreachable Wi-Fi stops after one retry and only a new network or manual tap restarts it', () => {
  const t = setup({wifi: 'elsewhere', savedTokens: new Map([['192.168.1.4', 'stored']])});
  t.resumeNative();
  t.advance(12000);
  t.resumeNative();
  assert.equal(t.sockets.length, 1);
  t.advance(14000);
  assert.equal(t.sockets.length, 2);
  assert.equal(t.status(), 'TV não encontrada');
  t.wifiChange('elsewhere');
  t.advance(180000); t.resumeNative();
  assert.equal(t.sockets.length, 2);
  t.connect();
  assert.equal(t.sockets.length, 3);
  t.wifiChange('home');
  assert.equal(t.sockets[2].readyState, 3);
  assert.equal(t.sockets.length, 4);
  assert.equal(new URL(t.sockets[3].url).searchParams.get('token'), 'stored');
});

test('leaving a working Wi-Fi closes its socket once but does not forget authorization', () => {
  const t = setup();
  const current = t.paired('stored');
  t.wifiChange('');
  assert.equal(current.readyState, 3);
  assert.equal(t.status(), 'TV não encontrada');
  t.advance(45000);
  assert.equal(t.sockets.length, 1);
  t.setVisible(false);
  t.wifiChange('home-again');
  assert.equal(t.sockets.length, 1);
  t.setVisible(true); t.resumeNative(); t.resumeNative();
  assert.equal(t.sockets.length, 2);
  assert.equal(new URL(t.sockets[1].url).searchParams.get('token'), 'stored');
});

test('Wi-Fi changes do not reconnect a TV intentionally put in standby', () => {
  const t = setup();
  const current = t.paired('stored');
  t.power(); current.close();
  t.wifiChange('');
  t.wifiChange('other');
  t.wifiChange('home-again');
  t.advance(45000);
  assert.equal(t.sockets.length, 1);
  assert.equal(t.status(), 'TV em espera');
  assert.equal(t.wakes, 0);
});

test('an unpaired user can retry manually after Wi-Fi becomes available', () => {
  const t = setup({wifi: ''});
  t.connect();
  assert.equal(t.status(), 'TV não encontrada');
  assert.equal(t.sockets.length, 0);
  t.wifiChange('home');
  assert.equal(t.status(), 'Desconectado');
  assert.equal(t.sockets.length, 0);
  t.connect();
  assert.equal(t.sockets.length, 1);
});


test('cold start with missing web storage uses the saved Android IP and its paired token', () => {
  const ip = '192.168.1.19';
  const t = setup({nativeIp: ip, savedTokens: new Map([[ip, 'saved-token']])});
  t.restoreIp();
  t.resumeNative();
  assert.equal(t.sockets.length, 1);
  const url = new URL(t.sockets[0].url);
  assert.equal(url.hostname, ip);
  assert.equal(url.searchParams.get('token'), 'saved-token');
});

test('a later channel-connect event cannot replace the token agreed during the handshake', () => {
  const ip = '192.168.1.4';
  const savedTokens = new Map();
  const t = setup({savedTokens});
  const s = t.paired('original');
  s.pair('different-client-token');
  assert.equal(savedTokens.get(ip), 'original');
  const restarted = setup({savedTokens});
  restarted.resumeNative();
  assert.equal(new URL(restarted.sockets[0].url).searchParams.get('token'), 'original');
});

test('a shortcut on a TV that sent no reusable token cannot open another pairing prompt', async () => {
  const t = setup();
  const s = t.paired('');
  assert.match(t.node('statusDetail').textContent, /não enviou uma autorização reutilizável/);
  await t.launch('NETFLIX');
  assert.equal(t.sockets.length, 1);
  assert.ok(s.sent.some(m => m.params?.event === 'ed.apps.launch'));
});

test('fresh authenticated wake with no power state restores the remote and permits power off', () => {
  const t = setup({initialPower: 'unknown'});
  const old = t.paired();
  t.power(); old.close(); t.power(); t.advance(700);
  const fresh = t.sockets.at(-1);
  fresh.open(); fresh.pair();
  assert.equal(t.status(), 'Aguardando a TV ligar');
  t.advance(3000);
  assert.equal(t.status(), 'Conectado à TV');
  t.volumeUp(); t.power();
  assert.deepEqual(fresh.sent.filter(m => m.method === 'ms.remote.control').map(m => m.params.DataOfCmd),
    ['KEY_VOLUP', 'KEY_POWER']);
  t.advance(120000);
  assert.equal(t.status(), 'TV em espera');
});

test('volume uses only a fresh authorized channel and ends the stuck wake', () => {
  const t = setup({initialPower: null});
  const old = t.paired();
  t.power(); t.advance(4500); t.power();
  t.volumeUp();
  assert.equal(old.sent.filter(m => m.params?.DataOfCmd === 'KEY_VOLUP').length, 0);
  old.close(); t.advance(1500);
  const fresh = t.sockets.at(-1);
  fresh.open(); t.volumeUp(); t.power();
  assert.equal(fresh.sent.filter(m => m.method === 'ms.remote.control').length, 0);
  fresh.pair(); t.reportPower('standby');
  t.volumeUp();
  assert.equal(t.status(), 'Conectado à TV');
  t.advance(150000);
  assert.equal(t.status(), 'Conectado à TV');
  t.power();
  assert.deepEqual(fresh.sent.filter(m => m.method === 'ms.remote.control').map(m => m.params.DataOfCmd),
    ['KEY_POWERON', 'KEY_VOLUP', 'KEY_POWER']);
});

test('Connect now can replace a blocked wake handshake without forgetting pairing', () => {
  const t = setup({initialPower: null});
  const old = t.paired('saved'); t.power(); old.close(); t.power(); t.advance(700);
  const stalled = t.sockets.at(-1); stalled.open();
  t.advance(7300);
  assert.equal(t.node('connectCta').hidden, false);
  t.button.click();
  assert.equal(t.opened(), true);
  assert.equal(t.node('connectButton').disabled, false);
  t.connect();
  const fresh = t.sockets.at(-1);
  assert.notEqual(fresh, stalled);
  assert.equal(new URL(fresh.url).searchParams.get('token'), 'saved');
  fresh.open(); fresh.pair();
  t.advance(130000);
  assert.equal(t.status(), 'Conectado à TV');
  assert.equal(fresh.sent.filter(m => m.method === 'ms.remote.control').length, 0);
});

test('volume reconnects to the known TV after standby without sending Power or repeating the press', () => {
  const t = setup(); const old = t.paired('saved');
  t.power(); old.close();
  t.volumeUp(); t.volumeUp();
  const fresh = t.sockets.at(-1);
  assert.notEqual(fresh, old); assert.equal(t.wakes, 0);
  assert.equal(new URL(fresh.url).searchParams.get('token'), 'saved');
  fresh.open(); assert.equal(fresh.sent.length, 0);
  fresh.pair();
  assert.deepEqual(fresh.sent.filter(m => m.method === 'ms.remote.control').map(m => m.params.DataOfCmd), ['KEY_VOLUP']);
  assert.equal(t.status(), 'Conectado à TV');
});

test('a broken power status endpoint does not block a freshly authorized remote', () => {
  const t = setup({initialPower: 'unavailable'});
  const old = t.paired(); t.power(); old.close(); t.power(); t.advance(700);
  const remote = t.sockets.at(-1); remote.open(); remote.pair();
  t.advance(3000);
  assert.equal(t.status(), 'Conectado à TV');
});
