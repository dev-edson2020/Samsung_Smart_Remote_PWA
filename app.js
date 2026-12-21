const APP_NAME = "Samsung Smart Remote";
const DEFAULT_TV_IP = "192.168.1.4";
const CROP = { x: 256, y: 12, width: 512, height: 1525 };
// IDs atuais para TVs Samsung 2020+ e alternativas para firmwares anteriores.
const APP_IDS = {
  NETFLIX: ["3201907018807", "11101200001"],
  YOUTUBE: ["111299001912", "9Ur5IzDKqV.TizenYouTube"]
};

const $ = id => document.getElementById(id);
const ui = {
  ip: $("tvIp"), connect: $("connectButton"),
  badge: $("connectionBadge"), badgeLabel: $("connectionLabel"),
  state: $("connectionState"), status: $("statusText"), detail: $("statusDetail"),
  layer: $("hotspotLayer"), caption: $("remoteCaption"),
  install: $("installButton"), toast: $("toast"), installDialog: $("installDialog"),
  firstConnectionDialog: $("firstConnectionDialog"),
  continueConnectionButton: $("continueConnectionButton")
};

let socket = null, connected = false, connecting = false, denied = false;
let appControlSocket = null, appControlPromise = null, appControlConnected = false;
let installedApps = [];
let deferredInstallPrompt = null, toastTimer = null;
let holdTimeout = null, holdInterval = null;
let connectionTimeout = null, reconnectTimer = null, reconnectAttempts = 0;
let connectedFeedbackTimer = null;
let lastTvWifiNetwork = null;
let pausedTvReconnectIp = null;
const NATIVE_AUTO_RECONNECT_LIMIT = 1;
let connectionPanelTimer = null;
const CONNECTION_PANEL_TIMEOUT_MS = 1000;
let continueAfterCertificateGuide = false;
let powerActionPending = false;
let powerActionTimer = null;
let powerState = "idle"; // idle | turningOff | off | waking
let powerOffTimer = null;
let wakeRetryTimer = null;
let wakeManualTimer = null, wakeManualAvailable = false;
const WAKE_MANUAL_DELAY_MS = 8000;
let wakeAttempts = 0;
let wakeTrace = null;
let standbyLink = null, wakeReuseTimer = null;
let wakeProbeTarget = null, wakeProbeTimer = null, wakeProbeSeq = 0, wakeProbeRequest = 0;
const WAKE_RETRY_INTERVAL_MS = 3500;
const MAX_WAKE_ATTEMPTS = 4;
const WAKE_SEQUENCE_TIMEOUT_MS = 120000;
const WAKE_HANDSHAKE_TIMEOUT_MS = 25000;
const WAKE_REPORT_KEY = "samsung-smart-remote-last-wake-report";
const WAKE_FIRST_CONNECT_DELAY_MS = 700;
const WAKE_REUSE_GRACE_MS = 12000;
const WAKE_ON_CONFIRM_DELAY_MS = 1500;
const POWER_PRESS_PREVIEW_MS = 90;
const POWER_PRESS_EFFECT_MS = 250;
const powerPressTimers = new WeakMap();
const compactStatus = new Map([
  ["Conectado à TV", "Conectado"],
  ["Ligando a TV", "Ligando TV"],
  ["Aguardando a TV ligar", "Ligando TV"],
  ["Confirmando que a TV ligou", "Confirmando"],
  ["Ligação da TV não confirmada", "Sem confirmação"],
  ["Aguardando autorização", "Permissão na TV"],
  ["TV em espera", "Em espera"],
  ["Reconexão automática", "Reconectando"],
  ["Conexão interrompida", "Reconectando"],
  ["Conectando à sua TV", "Conectando"],
  ["Conectando à TV", "Conectando"],
  ["Primeiro acesso à TV", "Primeiro acesso"],
  ["Primeira conexão necessária", "Primeira conexão"],
  ["Não foi possível enviar o sinal", "Falha ao ligar"],
  ["Não foi possível conectar", "Falha na conexão"],
  ["Acesso à TV não liberado", "Acesso não liberado"],
  ["Confiança da TV pendente", "Acesso pendente"],
  ["Falha ao abrir aplicativo", "Falha ao abrir app"]
]);

function setPowerActionPending(durationMs, onTimeout = null) {
  powerActionPending = true;
  clearTimeout(powerActionTimer);
  powerActionTimer = setTimeout(() => {
    powerActionPending = false;
    powerActionTimer = null;
    if (typeof onTimeout === "function") onTimeout();
  }, durationMs);
}
function offerManualWakeConnection() {
  if (powerState !== "waking" || !window.SamsungRemoteNative) return;
  wakeManualAvailable = true;
  $("connectCta").hidden = false;
  ui.connect.disabled = false;
  ui.connect.textContent = "CONECTAR AGORA";
}
function clearPowerActionPending() {
  clearTimeout(wakeManualTimer);
  wakeManualTimer = null;
  wakeManualAvailable = false;
  powerActionPending = false;
  clearTimeout(powerActionTimer);
  powerActionTimer = null;
}
function clearWakeRetryTimer() {
  if (wakeRetryTimer !== null) {
    clearTimeout(wakeRetryTimer);
    wakeRetryTimer = null;
  }
  wakeAttempts = 0;
}
function clearPowerOffTimer() {
  if (powerOffTimer !== null) {
    clearTimeout(powerOffTimer);
    powerOffTimer = null;
  }
}
const RECONNECT_DELAYS_MS = [2000, 4000, 8000, 15000, 30000];
const WAKE_RECONNECT_DELAYS_MS = [1500, 2500, 3500, 5000];

function savedTvIp() {
  try {
    const webIp = localStorage.getItem("samsung-smart-remote-tv-ip");
    if (validIPv4(webIp)) return webIp;
  } catch {}
  try {
    const nativeIp = window.SamsungRemoteNative?.getSavedTvIp?.();
    if (validIPv4(nativeIp)) return nativeIp;
  } catch {}
  return DEFAULT_TV_IP;
}
function tokenKey(ip) { return `samsung-smart-remote-token:${ip}`; }
function hasSavedAuthorization(ip) {
  return Boolean(getToken(ip));
}
function normalizeTvToken(value) {
  if (typeof value !== "string" && !(Number.isSafeInteger(value) && value >= 0)) return "";
  const normalized = String(value).trim();
  return normalized.length <= 2048 ? normalized : "";
}
function tokenFromChannelConnect(data) {
  const explicit = normalizeTvToken(data?.token);
  if (explicit) return explicit;

  // Some Samsung firmware includes the token only in this connection's client record.
  if (typeof data?.id !== "string" || !data.id || !Array.isArray(data.clients)) return "";
  const ownClient = data.clients.find(client => client?.id === data.id && client.isHost !== true);
  return normalizeTvToken(ownClient?.attributes?.token);
}
function getToken(ip) {
  const nativeBridge = window.SamsungRemoteNative;
  if (nativeBridge && typeof nativeBridge.getTvToken === "function") {
    try {
      const nativeToken = normalizeTvToken(nativeBridge.getTvToken(ip));
      if (nativeToken) return nativeToken;
    } catch {}
  }
  try {
    return normalizeTvToken(localStorage.getItem(tokenKey(ip)));
  } catch {
    return "";
  }
}
function saveToken(ip, token) {
  const normalizedToken = normalizeTvToken(token);
  if (!normalizedToken) return;
  try { localStorage.setItem(tokenKey(ip), normalizedToken); } catch {}

  const nativeBridge = window.SamsungRemoteNative;
  if (nativeBridge && typeof nativeBridge.saveTvToken === "function") {
    try { nativeBridge.saveTvToken(ip, normalizedToken); } catch {}
  }
}
function clearToken(ip) {
  try { localStorage.removeItem(tokenKey(ip)); } catch {}
  const nativeBridge = window.SamsungRemoteNative;
  if (nativeBridge && typeof nativeBridge.clearTvToken === "function") {
    try { nativeBridge.clearTvToken(ip); } catch {}
  }
}
function certificateReadyKey(ip) { return `samsung-smart-remote-cert-ready:${ip}`; }
function certificatePendingKey(ip) { return `samsung-smart-remote-cert-pending:${ip}`; }
function isCertificateReady(ip) {
  if (getToken(ip)) return true;
  try {
    if (localStorage.getItem(certificateReadyKey(ip)) === "1") return true;
  } catch {}

  const nativeBridge = window.SamsungRemoteNative;
  if (nativeBridge && typeof nativeBridge.isTvCertificateTrusted === "function") {
    try { return nativeBridge.isTvCertificateTrusted(ip) === true; } catch {}
  }
  return false;
}
function isCertificatePending(ip) {
  try { return localStorage.getItem(certificatePendingKey(ip)) === "1"; } catch { return false; }
}
function setCertificatePending(ip) {
  try { localStorage.setItem(certificatePendingKey(ip), "1"); } catch {}
}
function clearCertificatePending(ip) {
  try { localStorage.removeItem(certificatePendingKey(ip)); } catch {}
}
function markCertificateReady(ip) {
  try { localStorage.setItem(certificateReadyKey(ip), "1"); } catch {}
  clearCertificatePending(ip);
}
function clearReconnectTimer() {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}
function canAutoReconnect(ip) {
  return validIPv4(ip) && isCertificateReady(ip) && hasSavedAuthorization(ip) && !denied;
}
function canRetryConnection(ip) {
  if (denied) return false;
  if (canAutoReconnect(ip)) return true;
  // Only retry without a token for a known TV after an explicit Android Power action.
  return powerState === "waking" && Boolean(window.SamsungRemoteNative)
    && validIPv4(ip) && isCertificateReady(ip) && !denied;
}
function tvWifiNetwork() {
  try {
    const wifi = window.SamsungRemoteNative?.getTvWifiNetwork?.();
    return typeof wifi === "string" ? wifi : null;
  } catch { return null; }
}
function pauseTvReconnect(ip) {
  clearReconnectTimer();
  if (pausedTvReconnectIp === ip) return;
  pausedTvReconnectIp = ip;
  ui.connect.disabled = false;
  ui.connect.textContent = "TENTAR AGORA";
  setStatus("disconnected", "TV não encontrada", tvWifiNetwork() === ""
    ? "Conecte o celular ao mesmo Wi-Fi da TV."
    : `Sem resposta no IP ${ip}. Toque em Conectar à TV para conferir o IP e tentar novamente.`);
}
function refreshTvWifiNetwork() {
  const wifi = tvWifiNetwork();
  if (wifi === null || wifi === lastTvWifiNetwork) return;
  const changed = lastTvWifiNetwork !== null;
  lastTvWifiNetwork = wifi;
  if (!changed || powerState !== "idle") return;

  const wasPaused = pausedTvReconnectIp !== null;
  pausedTvReconnectIp = null;
  reconnectAttempts = 0;
  clearReconnectTimer();
  if (socket && (connected || connecting)) {
    const previous = socket;
    socket = null;
    connected = false;
    connecting = false;
    clearTimeout(connectionTimeout);
    closeAppControlSocket();
    installedApps = [];
    try { previous.close(); } catch {}
    setStatus("disconnected", "Conexão interrompida", "A rede Wi-Fi mudou.");
  }
  const ip = ui.ip.value.trim();
  if (wifi === "" && canAutoReconnect(ip)) pauseTvReconnect(ip);
  if (wifi !== "" && wasPaused && !canAutoReconnect(ip)) {
    ui.connect.disabled = false;
    ui.connect.textContent = "CONECTAR";
    setStatus("disconnected", "Desconectado", "Toque em Conectar para configurar a TV.");
  }
}
function scheduleReconnect(ip, reason = "A TV não está disponível.") {
  if (!canRetryConnection(ip) || powerState === "off" || powerState === "turningOff") return;
  clearReconnectTimer();

  if (window.SamsungRemoteNative && powerState === "idle"
      && (reconnectAttempts >= NATIVE_AUTO_RECONNECT_LIMIT || tvWifiNetwork() === "")) {
    pauseTvReconnect(ip);
    return;
  }

  const delays = powerState === "waking" ? WAKE_RECONNECT_DELAYS_MS : RECONNECT_DELAYS_MS;
  const delay = delays[Math.min(reconnectAttempts, delays.length - 1)];
  reconnectAttempts = Math.min(reconnectAttempts + 1, delays.length - 1);
  const waking = powerState === "waking";
  setStatus(waking ? "connecting" : "disconnected",
    waking ? "Aguardando a TV ligar" : "Reconexão automática",
    waking
      ? "A televisão ainda está iniciando. Nova tentativa automática em instantes."
      : `${reason} Nova tentativa em ${Math.ceil(delay / 1000)} segundos.`);
  ui.connect.disabled = waking && !wakeManualAvailable;
  ui.connect.textContent = waking ? (wakeManualAvailable ? "CONECTAR AGORA" : "LIGANDO...") : "TENTAR AGORA";

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (document.visibilityState !== "visible") return;
    if (!window.SamsungRemoteNative && navigator.onLine === false) return;
    if (!connected && !connecting && canRetryConnection(ip) && powerState !== "off" && powerState !== "turningOff") {
      connectToTv({ automatic: true });
    }
  }, delay);
}
function tryAutoReconnect() {
  refreshTvWifiNetwork();
  const ip = ui.ip.value.trim();
  if (powerState === "off" || powerState === "turningOff") return;
  if (!canRetryConnection(ip) || connected || connecting) return;
  if (window.SamsungRemoteNative && powerState === "idle") {
    if (document.visibilityState !== "visible" || pausedTvReconnectIp === ip || reconnectTimer !== null) return;
    if (lastTvWifiNetwork === "") {
      pauseTvReconnect(ip);
      return;
    }
  }
  clearReconnectTimer();
  connectToTv({ automatic: true });
}
function showToast(message, duration = 3000) {
  ui.toast.textContent = message;
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), duration);
}
function isConnectionPanelOpen() {
  return $("connectionColumn").classList.contains("connection-open");
}
function scheduleConnectionPanelClose() {
  clearTimeout(connectionPanelTimer);
  connectionPanelTimer = setTimeout(closeConnectionPanel, CONNECTION_PANEL_TIMEOUT_MS);
}
function closeConnectionPanel() {
  clearTimeout(connectionPanelTimer);
  connectionPanelTimer = null;
  const column = $("connectionColumn");
  const settingsButton = $("mobileSettings");
  if (column) column.classList.remove("connection-open", "connection-confirming");
  if (settingsButton) {
    settingsButton.setAttribute("aria-expanded", "false");
  }
  ui.ip.blur();
}
window.dismissConnectionUi = function() {
  if (ui.firstConnectionDialog.open) {
    ui.firstConnectionDialog.close();
    closeConnectionPanel();
    return true;
  }
  if (!isConnectionPanelOpen()) return false;
  closeConnectionPanel();
  return true;
};

function setStatus(state, label, detail) {
  const wasConnected = ui.badge.dataset.state === "connected";
  clearTimeout(connectedFeedbackTimer);
  [ui.badge, ui.state, ui.detail].forEach(element => element.classList.remove("connection-feedback-hidden"));

  ui.badge.dataset.state = state;
  ui.state.dataset.state = state;
  ui.badgeLabel.textContent = (compactStatus.get(label) || label).toUpperCase();
  ui.badge.title = label;
  ui.status.textContent = label;
  ui.detail.textContent = detail;

  // Standby is intentional: Power wakes the paired TV without opening setup.
  $("connectCta").hidden = connected || state === "connected"
    || (powerState === "waking" && !wakeManualAvailable) || powerState === "turningOff" || powerState === "off";

  const connectionColumn = $("connectionColumn");
  if (connectionColumn) connectionColumn.classList.toggle("tv-connected", state === "connected");

  ui.ip.readOnly = state === "connected";
  if (state !== "connected" && wasConnected && connectionPanelTimer !== null) closeConnectionPanel();

  if (state === "connected") {
    ui.ip.blur();
    ui.connect.disabled = true;
    ui.connect.textContent = "CONECTADO";
    if (!wasConnected && isConnectionPanelOpen()) {
      connectionColumn.classList.add("connection-confirming");
      scheduleConnectionPanelClose();
    }
    if (ui.firstConnectionDialog.open) ui.firstConnectionDialog.close();
    connectedFeedbackTimer = setTimeout(() => {
      ui.detail.classList.add("connection-feedback-hidden");
    }, 1600);
  }
}
function validIPv4(value) {
  const p = value.split(".");
  return p.length === 4 && p.every(v => /^\d{1,3}$/.test(v) && Number(v) >= 0 && Number(v) <= 255);
}
function updateCertificateLink() {
  const ip = ui.ip.value.trim() || DEFAULT_TV_IP;
  const target = $("certificateTarget");
  if (target) target.textContent = `Acessar ${ip} (não seguro)`;
}
function showFirstConnectionGuide(ip) {
  ui.ip.value = ip;
  updateCertificateLink();

  const openStatus = $("guideOpenStatus");
  if (window.SamsungRemoteNative) {
    if (openStatus) {
      openStatus.textContent = "Confirme a confiança no Android, se solicitado.";
    }
  } else {
    let pageOpened = false;
    try {
      const certificateTab = window.open(`https://${ip}:8002/api/v2/`, "_blank");
      pageOpened = Boolean(certificateTab);
    } catch {}
    if (openStatus) {
      openStatus.textContent = pageOpened
        ? "A página da TV abriu em outra aba."
        : "Se a aba não abriu, permita pop-ups e tente de novo.";
    }
  }
  if (!ui.firstConnectionDialog.open) ui.firstConnectionDialog.showModal();
}
function continueConnectionAfterGuide() {
  ui.firstConnectionDialog.close();
  continueAfterCertificateGuide = true;
  connectToTv();
}

function clearWakePowerProbe() {
  clearTimeout(wakeReuseTimer);
  wakeReuseTimer = null;
  clearTimeout(wakeProbeTimer);
  wakeProbeTimer = null;
  wakeProbeTarget = null;
  wakeProbeRequest = 0;
}

function stillCheckingWake(target) {
  return powerState === "waking" && wakeProbeTarget === target && socket === target.socket
    && socket.readyState === WebSocket.OPEN;
}

function readWakePower(target) {
  if (!stillCheckingWake(target)) return;
  const request = ++wakeProbeSeq;
  wakeProbeRequest = request;
  wakeProbeTimer = setTimeout(() => window.receiveTvPowerState(request, "timeout"), 5000);
  try {
    window.SamsungRemoteNative.requestTvPowerState(target.ip, request);
  } catch {
    window.receiveTvPowerState(request, "timeout");
  }
}

window.receiveTvPowerState = (request, state) => {
  const target = wakeProbeTarget;
  if (!target || request !== wakeProbeRequest || !stillCheckingWake(target)) return;
  clearTimeout(wakeProbeTimer);
  wakeProbeRequest = 0;
  // A fresh, authorized channel is usable even when the TV's power API
  // cannot report its state. A missing callback is not equivalent evidence.
  target.unknownReplies = (state === "unknown" || state === "unavailable") ? (target.unknownReplies || 0) + 1 : 0;
  if (!target.reused && target.unknownReplies >= 2) {
    completeTvConnection(target.ip, target.socket);
    return;
  }
  if (state === "on") {
    if (wakeTrace) wakeTrace.sawOn = true;
    if (target.firstOn) {
      completeTvConnection(target.ip, target.socket);
      return;
    }
    target.firstOn = true;
    setStatus("connecting", "Confirmando que a TV ligou", "Aguardando a confirmação da TV.");
    wakeProbeTimer = setTimeout(() => readWakePower(target), WAKE_ON_CONFIRM_DELAY_MS);
    return;
  }
  target.firstOn = false;
  if (state === "standby" && wakeTrace) wakeTrace.sawStandby = true;
  if (state === "standby" && !target.powerOnAttempted && !wakeTrace.sentFreshPowerOn) {
    // The old socket may still accept writes locally while the TV is disconnecting.
    target.powerOnAttempted = true;
    try {
      target.socket.send(JSON.stringify({
        method: "ms.remote.control",
        params: { Cmd: "Click", DataOfCmd: "KEY_POWERON", Option: "false", TypeOfRemote: "SendRemoteKey" }
      }));
      if (target.reused) wakeTrace.sentReusedPowerOn = true;
      else wakeTrace.sentFreshPowerOn = true;
    } catch {}
  }
  setStatus("connecting", "Aguardando a TV ligar",
    state === "standby" ? "A TV respondeu pela rede, mas ainda está em espera."
      : target.reused ? "A TV ainda não confirmou que ligou."
        : "Se a imagem da TV já apareceu, toque em Volume para usar o controle.");
  wakeProbeTimer = setTimeout(() => readWakePower(target), 3000);
};

function finishPowerOff() {
  if (powerState !== "turningOff") return;
  powerState = "off";
  clearPowerOffTimer();
  clearWakeRetryTimer();
  clearReconnectTimer();
  clearPowerActionPending();
  if (connectionTimeout !== null) {
    clearTimeout(connectionTimeout);
    connectionTimeout = null;
  }

  const previousSocket = socket;
  // Shallow standby may keep the already authorized channel alive.
  const retain = Boolean(standbyLink?.socket === previousSocket && previousSocket?.readyState === WebSocket.OPEN);
  socket = retain ? previousSocket : null;
  if (!retain) standbyLink = null;
  connected = false;
  connecting = false;
  closeAppControlSocket();
  installedApps = [];
  if (!retain && previousSocket && previousSocket.readyState < WebSocket.CLOSING) {
    try { previousSocket.close(); } catch {}
  }

  ui.connect.disabled = false;
  ui.connect.textContent = "LIGAR TV";
  setStatus("disconnected", "TV em espera", "Toque em Power para ligar novamente.");
}

function renderWakeReport(report) {
  $("lastWakeReport").hidden = !report;
  $("lastWakeReportText").textContent = report;
}
function restoreWakeReport() {
  let report = "";
  try { report = (localStorage.getItem(WAKE_REPORT_KEY) || "").slice(0, 500); } catch {}
  renderWakeReport(report);
}
function rememberWakeReport(label, detail) {
  const report = [label, detail].filter(Boolean).join(". ").slice(0, 500);
  try { localStorage.setItem(WAKE_REPORT_KEY, report); } catch {}
  renderWakeReport(report);
}

function failWakeSequence(label, detail) {
  if (powerState !== "waking") return;
  clearWakePowerProbe();
  powerState = "idle";
  clearWakeRetryTimer();
  clearReconnectTimer();
  clearPowerActionPending();
  if (connectionTimeout !== null) {
    clearTimeout(connectionTimeout);
    connectionTimeout = null;
  }

  const previousSocket = socket;
  socket = null;
  connected = false;
  connecting = false;
  if (previousSocket && previousSocket.readyState < WebSocket.CLOSING) {
    try { previousSocket.close(); } catch {}
  }
  ui.connect.disabled = false;
  ui.connect.textContent = "TENTAR NOVAMENTE";
  rememberWakeReport(label, detail);
  setStatus("error", label, "Veja abaixo o diagnóstico da última tentativa de ligar.");
}

function startWakeSequence(previewMs) {
  const nativeBridge = window.SamsungRemoteNative;
  if (!nativeBridge || typeof nativeBridge.wakeTv !== "function") {
    showToast("Para ligar a TV pelo controle, use a versão Android do Samsung Smart Remote.");
    return;
  }

  const ip = ui.ip.value.trim();
  if (!validIPv4(ip)) {
    showToast("Informe um endereço IP válido para a TV.");
    return;
  }

  clearReconnectTimer();
  clearPowerOffTimer();
  clearWakeRetryTimer();
  if (connectionTimeout !== null) {
    clearTimeout(connectionTimeout);
    connectionTimeout = null;
  }

  const previousSocket = socket;
  const reused = Boolean(powerState === "off" && standbyLink?.ip === ip
    && standbyLink.socket === previousSocket && previousSocket?.readyState === WebSocket.OPEN);
  standbyLink = null;
  socket = reused ? previousSocket : null;
  connected = false;
  connecting = reused;
  if (!reused && previousSocket && previousSocket.readyState < WebSocket.CLOSING) {
    try { previousSocket.close(); } catch {}
  }
  closeAppControlSocket();
  installedApps = [];
  denied = false;
  powerState = "waking";
  clearTimeout(wakeManualTimer);
  wakeManualAvailable = false;
  wakeManualTimer = setTimeout(offerManualWakeConnection, WAKE_MANUAL_DELAY_MS);
  wakeAttempts = 0;
  wakeTrace = { sent: 0, samsungSent: 0, rejections: 0, opened: false, authenticated: false,
    sawStandby: false, sawOn: false, sentReusedPowerOn: false, sentFreshPowerOn: false, reused };
  reconnectAttempts = 0;
  ui.connect.disabled = true;
  ui.connect.textContent = "LIGANDO...";
  setStatus("connecting", "Ligando a TV", "Enviando o sinal de despertar...");

  const noConnectionConfirmed = () => {
    const report = [
      `Sinal de rede: ${wakeTrace.sent}/${wakeAttempts} envios.`,
      `Sinal Samsung por Wi-Fi: ${wakeTrace.samsungSent}/${wakeAttempts} envios.`,
      wakeTrace.reused ? "Conexão anterior reutilizada." : "",
      wakeTrace.authenticated ? "A TV aceitou uma nova conexão."
        : wakeTrace.opened ? "Novo WebSocket aberto, sem confirmação de autorização."
          : "Nenhum novo WebSocket abriu.",
      wakeTrace.rejections ? "A autorização foi recusada durante a tentativa." : "",
      wakeTrace.sawOn ? "A TV informou que ligou, mas não confirmou." :
        (wakeTrace.sawStandby ? "A TV informou modo de espera." : "Sem estado de energia informado."),
      wakeTrace.sentReusedPowerOn ? "Comando de ligar enviado pelo canal anterior." : "",
      wakeTrace.sentFreshPowerOn ? "Comando de ligar enviado pelo novo canal." : ""
    ].filter(Boolean).join(" ");
    failWakeSequence("Ligação da TV não confirmada", report);
  };
  setPowerActionPending(WAKE_SEQUENCE_TIMEOUT_MS, () => {
    // Don't cut off a permission prompt or handshake that has just opened.
    if (!wakeProbeTarget && socket && socket.readyState === WebSocket.OPEN) {
      setPowerActionPending(WAKE_HANDSHAKE_TIMEOUT_MS, noConnectionConfirmed);
      return;
    }
    noConnectionConfirmed();
  });

  const sendWakeBurst = () => {
    if (powerState !== "waking" || connected) return;
    wakeAttempts += 1;
    let result = "error";
    try {
      nativeBridge.setTvIp(ip);
      result = nativeBridge.wakeTv(ip);
    } catch {}

    const samsungSent = result === "sent_samsung" || result === "sent_both";
    const anySent = samsungSent || result === "sent_standard" || result === "sent";
    if (samsungSent) wakeTrace.samsungSent += 1;
    if (anySent) wakeTrace.sent += 1;
    if (!anySent && wakeTrace.sent === 0 && !reused) {
      const messages = {
        missing_mac: "Conecte à TV uma vez enquanto ela estiver ligada para salvar o MAC Wi-Fi.",
        ip_mismatch: "O IP da TV mudou. Conecte novamente para atualizar os dados.",
        invalid_ip: "O endereço IP da televisão é inválido.",
        wifi_unavailable: "Conecte o celular à mesma rede Wi-Fi da televisão."
      };
      failWakeSequence("Não foi possível enviar o sinal", messages[result] || "Verifique a rede Wi-Fi e tente novamente.");
      return;
    }

    if (wakeAttempts < MAX_WAKE_ATTEMPTS) {
      wakeRetryTimer = setTimeout(sendWakeBurst, WAKE_RETRY_INTERVAL_MS);
    }
    if (wakeAttempts === 1 && !reused) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (powerState === "waking" && !connected && !connecting) {
          connectToTv({ automatic: true });
        }
      }, WAKE_FIRST_CONNECT_DELAY_MS);
    }
  };

  if (reused) {
    const link = { ip, socket: previousSocket, reused: true };
    wakeProbeTarget = link;
    // A stale control channel must not block a fresh connection.
    wakeReuseTimer = setTimeout(() => {
      if (!stillCheckingWake(link)) return;
      clearWakePowerProbe();
      socket = null;
      connecting = false;
      try { previousSocket.close(); } catch {}
      connectToTv({ automatic: true });
    }, WAKE_REUSE_GRACE_MS);
    readWakePower(link);
  }

  if (previewMs) wakeRetryTimer = setTimeout(sendWakeBurst, previewMs);
  else sendWakeBurst();
}

function sendKey(key, previewMs = 0) {
  if (key === "KEY_POWER" && powerActionPending) {
    showToast("Aguarde a televisão concluir a operação.");
    return;
  }

  if (key === "KEY_POWER") closeConnectionPanel();

  // A deliberate non-Power key can use a fresh authenticated channel. Never
  // promote a stale standby socket or turn a waiting Power tap into Power Off.
  const readyWakeChannel = key !== "KEY_POWER" && wakeProbeTarget && !wakeProbeTarget.reused
    && stillCheckingWake(wakeProbeTarget) ? wakeProbeTarget : null;
  if ((!connected && !readyWakeChannel) || !socket || socket.readyState !== WebSocket.OPEN) {
    if (key === "KEY_POWER") startWakeSequence(previewMs);
    else if (key === "KEY_VOLUP" && window.SamsungRemoteNative && !connecting && !denied
        && (powerState === "off" || powerState === "waking" || pausedTvReconnectIp === ui.ip.value.trim())
        && hasSavedAuthorization(ui.ip.value.trim()) && tvWifiNetwork() !== "") {
      connectToTv({ restart: true, recoveryKey: key });
    } else showToast("Conecte-se à TV antes de usar o controle.");
    return;
  }

  const payload = {
    method: "ms.remote.control",
    params: { Cmd: "Click", DataOfCmd: key, Option: "false", TypeOfRemote: "SendRemoteKey" }
  };
  try {
    if (key === "KEY_POWER") {
      powerState = "turningOff";
      clearWakeRetryTimer();
      clearReconnectTimer();
      setPowerActionPending(6500);
    }
    socket.send(JSON.stringify(payload));
    if (readyWakeChannel) completeTvConnection(readyWakeChannel.ip, readyWakeChannel.socket);
    if (key === "KEY_POWER" && powerState === "turningOff") {
      standbyLink = { ip: ui.ip.value.trim(), socket };
    }
    ui.caption.textContent = key === "KEY_POWER"
      ? "Comando para desligar enviado"
      : `Comando enviado: ${key.replace("KEY_", "")}`;
    if (key === "KEY_POWER") {
      setStatus("disconnected", "Desligando", "Comando enviado. Aguardando a televisão entrar em modo de espera...");
      clearPowerOffTimer();
      powerOffTimer = setTimeout(finishPowerOff, 4500);
    }
  } catch {
    if (key === "KEY_POWER") {
      powerState = "idle";
      standbyLink = null;
      clearPowerOffTimer();
      clearPowerActionPending();
    }
    setStatus("error", "Falha ao enviar", "A conexão com a TV foi interrompida.");
  }
}
function normalizeAppName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function findInstalledApp(name) {
  const target = normalizeAppName(name);
  return installedApps.find(app => normalizeAppName(app.name) === target)
    || installedApps.find(app => normalizeAppName(app.name).includes(target))
    || null;
}

function closeAppControlSocket() {
  appControlConnected = false;
  appControlPromise = null;
  const current = appControlSocket;
  appControlSocket = null;
  if (current) {
    try { current.close(); } catch {}
  }
}

function ensureAppControlSocket(ip) {
  if (appControlSocket && appControlConnected && appControlSocket.readyState === WebSocket.OPEN) {
    return Promise.resolve(appControlSocket);
  }
  if (appControlPromise) return appControlPromise;
  const token = getToken(ip);
  // A shortcut must never start another authorization on the TV.
  if (!token) return Promise.reject(new Error("Sem autorização salva para o canal de aplicativos."));

  appControlPromise = new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      callback(value);
    };

    const params = new URLSearchParams();
    params.set("name", btoa(APP_NAME));
    params.set("token", token);
    const url = `wss://${ip}:8002/api/v2?${params.toString()}`;

    let control;
    try {
      control = new WebSocket(url);
      appControlSocket = control;
    } catch (error) {
      finish(reject, error);
      return;
    }

    timeoutId = setTimeout(() => {
      finish(reject, new Error("Tempo esgotado ao abrir o canal de aplicativos da TV."));
    }, 8000);

    control.addEventListener("message", event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }

      if (message.event === "ms.channel.connect") {
        appControlConnected = true;
        finish(resolve, control);
      } else if (message.event === "ms.channel.unauthorized") {
        finish(reject, new Error("A TV recusou o canal de aplicativos."));
        try { control.close(); } catch {}
      }
    });

    control.addEventListener("error", () => {
      finish(reject, new Error("Não foi possível abrir o canal de aplicativos da TV."));
    });

    control.addEventListener("close", () => {
      if (appControlSocket === control) {
        appControlSocket = null;
        appControlConnected = false;
      }
      finish(reject, new Error("O canal de aplicativos da TV foi encerrado."));
    });
  }).finally(() => {
    appControlPromise = null;
  });

  return appControlPromise;
}

function sendAppControlLaunch(control, appId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      control.removeEventListener("message", onMessage);
      callback(value);
    };

    const onMessage = event => {
      let response;
      try { response = JSON.parse(event.data); } catch { return; }
      if (String(response.id || "") !== String(appId)) return;

      if (response.error) {
        const error = new Error(response.error.message || "A TV não aceitou o comando de abertura.");
        error.code = response.error.code;
        finish(reject, error);
      } else if (Object.prototype.hasOwnProperty.call(response, "result")) {
        finish(resolve, response);
      }
    };

    control.addEventListener("message", onMessage);
    timeoutId = setTimeout(() => finish(resolve, { sent: true }), 2500);

    try {
      control.send(JSON.stringify({
        id: appId,
        method: "ms.application.start",
        params: { id: appId }
      }));
    } catch (error) {
      finish(reject, error);
    }
  });
}

function sendRemoteAppLaunch(appId, name) {
  if (!connected || !socket || socket.readyState !== WebSocket.OPEN) {
    showToast("A conexão com a TV foi interrompida. Conecte novamente.");
    return false;
  }

  const payload = {
    method: "ms.channel.emit",
    params: {
      event: "ed.apps.launch",
      to: "host",
      data: { appId, action_type: "NATIVE_LAUNCH" }
    }
  };

  try {
    socket.send(JSON.stringify(payload));
    ui.caption.textContent = `Comando enviado para abrir ${name}.`;
    showToast(`Comando enviado para abrir ${name}.`);
    return true;
  } catch {
    setStatus("error", "Falha ao abrir aplicativo", "Não foi possível enviar o comando à TV.");
    return false;
  }
}

async function launchApp(name) {
  if (!connected || !socket || socket.readyState !== WebSocket.OPEN) {
    showToast("Conecte-se à TV antes de abrir aplicativos.");
    return;
  }

  const detectedApp = findInstalledApp(name);
  const candidates = detectedApp?.appId
    ? [String(detectedApp.appId)]
    : (APP_IDS[name] || []);
  if (!candidates.length) {
    showToast(`Não encontrei o identificador de ${name}.`);
    return;
  }

  const appType = Number(detectedApp?.app_type ?? 2);
  const ip = ui.ip.value.trim();
  ui.caption.textContent = `Solicitando abertura de ${name}...`;

  // App type 2 usa o canal padrão de aplicativos (ms.application.start).
  if (appType === 2) {
    for (const appId of candidates) {
      try {
        const control = await ensureAppControlSocket(ip);
        await sendAppControlLaunch(control, appId);
        ui.caption.textContent = `Comando enviado para abrir ${name}.`;
        showToast(`Comando enviado para abrir ${name}.`);
        return;
      } catch (error) {
        console.warn(`Falha no método padrão para ${name} (${appId}).`, error);
        if (Number(error.code) === 404) continue;
        if (sendRemoteAppLaunch(appId, name)) return;
      }
    }
  }

  // Compatibilidade com aplicativos/firmwares que exigem o canal remoto.
  for (const appId of candidates) {
    if (sendRemoteAppLaunch(appId, name)) return;
  }

  showToast(`Não foi possível enviar o comando para abrir ${name}.`);
}
function completeTvConnection(ip, currentSocket) {
  if (currentSocket !== socket) return;
  clearWakePowerProbe();
  clearTimeout(connectionTimeout);
  clearReconnectTimer();
  reconnectAttempts = 0;
  pausedTvReconnectIp = null;
  powerState = "idle";
  clearPowerOffTimer();
  clearWakeRetryTimer();
  const approvalSaved = hasSavedAuthorization(ip);
  clearPowerActionPending();
  if (typeof window.SamsungRemoteNative?.rememberTv === "function") {
    window.SamsungRemoteNative.rememberTv(ip);
  }
  connected = true;
  connecting = false;
  denied = false;
  ui.connect.disabled = true;
  ui.connect.textContent = "CONECTADO";
  setStatus("connected", "Conectado à TV", approvalSaved
    ? "Controle pronto para uso."
    : "A TV não enviou uma autorização reutilizável.");
  ui.caption.textContent = "Toque ou clique nos botões do controle";
  try {
    currentSocket.send(JSON.stringify({
      method: "ms.channel.emit",
      params: { event: "ed.installedApp.get", to: "host" }
    }));
  } catch {}
}

function connectToTv(options = {}) {
  const automatic = options.automatic === true;
  refreshTvWifiNetwork();
  const manualWakeRetry = !automatic && powerState === "waking" && wakeManualAvailable;
  if (powerState === "turningOff") return;
  if (manualWakeRetry || options.restart === true) {
    const previous = socket;
    socket = null;
    standbyLink = null;
    connected = false;
    connecting = false;
    powerState = "idle";
    clearTimeout(connectionTimeout);
    clearPowerOffTimer();
    clearWakePowerProbe();
    clearWakeRetryTimer();
    clearReconnectTimer();
    clearPowerActionPending();
    if (previous && previous.readyState < WebSocket.CLOSING) {
      try { previous.close(); } catch {}
    }
  }
  if (connecting || connected || (automatic && denied)) return;
  if (!automatic) {
    clearReconnectTimer();
    reconnectAttempts = 0;
    pausedTvReconnectIp = null;
  }
  const ip = ui.ip.value.trim();
  if (!validIPv4(ip)) {
    showToast("Informe um endereço IP válido para a TV.");
    ui.ip.focus();
    return;
  }
  if (window.SamsungRemoteNative && typeof window.SamsungRemoteNative.setTvIp === "function") {
    window.SamsungRemoteNative.setTvIp(ip);
  }
  if (window.SamsungRemoteNative && powerState === "idle" && lastTvWifiNetwork === "") {
    pauseTvReconnect(ip);
    return;
  }
  if (!window.isSecureContext && location.hostname !== "localhost") {
    setStatus("error", "HTTPS necessário", "Abra o aplicativo por um endereço HTTPS para acessar a TV na rede local.");
    return;
  }
  if (!("WebSocket" in window)) {
    setStatus("error", "Navegador incompatível", "Este navegador não oferece suporte ao WebSocket.");
    return;
  }

  // Na primeira conexão, mostrar instruções claras antes de abrir a página de segurança.
  const skipCertificateGuide = continueAfterCertificateGuide;
  continueAfterCertificateGuide = false;
  if (!isCertificateReady(ip) && !skipCertificateGuide && !window.SamsungRemoteNative) {
    if (automatic) {
      setStatus("error", "Primeira conexão necessária", "Toque em Conectar para liberar o acesso.");
      return;
    }
    try { localStorage.setItem("samsung-smart-remote-tv-ip", ip); } catch {}
    setCertificatePending(ip);
    ui.connect.disabled = false;
    ui.connect.textContent = "CONTINUAR CONEXÃO";
    setStatus("connecting", "Primeiro acesso à TV", "Siga o aviso na tela.");
    showFirstConnectionGuide(ip);
    return;
  }

  try { localStorage.setItem("samsung-smart-remote-tv-ip", ip); } catch {}
  closeAppControlSocket();
  installedApps = [];
  updateCertificateLink();
  clearReconnectTimer();
  denied = false;
  connecting = true;
  ui.connect.disabled = true;
  ui.connect.textContent = "CONECTANDO...";
  setStatus("connecting", powerState === "waking" ? "Aguardando a TV ligar" : "Conectando",
    "Aguardando a resposta da televisão...");

  const params = new URLSearchParams();
  params.set("name", btoa(APP_NAME));
  const token = getToken(ip);
  if (token) params.set("token", token);
  const url = `wss://${ip}:8002/api/v2/channels/samsung.remote.control?${params.toString()}`;

  let socketOpened = false;
  let handshakeReceived = false;
  try { socket = new WebSocket(url); }
  catch {
    connecting = false;
    socket = null;
    if (!isCertificateReady(ip)) clearCertificatePending(ip);
    ui.connect.disabled = false;
    ui.connect.textContent = automatic ? "TENTAR AGORA" : "CONECTAR";
    if (automatic) {
      scheduleReconnect(ip, "Não foi possível iniciar a conexão com a TV.");
    } else {
      setStatus("error", "Não foi possível conectar", "Confira o IP e tente novamente.");
    }
    return;
  }

  const currentSocket = socket;
  // Deliver an explicitly requested volume press only on the matching fresh
  // handshake, while it is still timely and the app is in the foreground.
  let recoveryKey = options.recoveryKey === "KEY_VOLUP" ? options.recoveryKey : null;
  if (recoveryKey) setTimeout(() => { recoveryKey = null; }, 8000);
  const onConnectionTimeout = () => {
    if (currentSocket === socket && !connected) {
      const previouslyAuthorized = hasSavedAuthorization(ip);
      const certificateReady = isCertificateReady(ip);
      if (!socketOpened && !certificateReady) {
        clearCertificatePending(ip);
        ui.connect.textContent = "CONECTAR";
      }

      if (powerState === "waking" && previouslyAuthorized) {
        setStatus("connecting", "Aguardando a TV ligar", "A televisão ainda está iniciando. O aplicativo continuará tentando automaticamente.");
      } else if (previouslyAuthorized) {
        setStatus("error", "TV indisponível", "A televisão não respondeu. O aplicativo tentará reconectar automaticamente.");
      } else if (socketOpened || certificateReady) {
        setStatus("error", "Aguardando autorização", "Confira a tela da TV.");
      } else {
        setStatus("error", "Acesso à TV não liberado", "O acesso à TV ainda não foi liberado. Toque em Conectar para repetir os passos iniciais.");
      }
      currentSocket.close();
    }
  };
  connectionTimeout = setTimeout(onConnectionTimeout,
    automatic && powerState === "waking" ? 8000 : automatic ? 12000 : 30000);
  socket.addEventListener("open", () => {
    if (currentSocket !== socket) return;
    socketOpened = true;
    markCertificateReady(ip);
    if (powerState === "waking") {
      wakeTrace.opened = true;
      clearTimeout(connectionTimeout);
      connectionTimeout = setTimeout(onConnectionTimeout, WAKE_HANDSHAKE_TIMEOUT_MS);
    }
    const authorized = hasSavedAuthorization(ip);
    setStatus("connecting",
      authorized ? (powerState === "waking" ? "Aguardando a TV ligar" : "Conectando à TV") : "Aguardando autorização",
      authorized
        ? "Conexão estabelecida. Aguardando a resposta da televisão..."
        : "Se a TV pedir acesso, selecione Permitir.");
  });
  socket.addEventListener("message", event => {
    if (currentSocket !== socket || powerState === "off" || powerState === "turningOff") return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    const eventName = message.event || "";
    const data = message.data || {};
    if (eventName === "ms.channel.connect") {
      // Only the initial handshake belongs to this connection, not later joins.
      if (handshakeReceived) return;
      handshakeReceived = true;
      const authorization = tokenFromChannelConnect(data);
      if (authorization) saveToken(ip, authorization);
      if (powerState === "waking") {
        if (!wakeProbeTarget?.reused) wakeTrace.authenticated = true;
        clearTimeout(connectionTimeout);
        if (wakeProbeTarget?.socket !== currentSocket) {
          wakeProbeTarget = { ip, socket: currentSocket };
          readWakePower(wakeProbeTarget);
        }
        return;
      }
      completeTvConnection(ip, currentSocket);
      if (recoveryKey && ui.ip.value.trim() === ip && document.visibilityState === "visible") {
        sendKey(recoveryKey);
      }
      recoveryKey = null;
    } else if (eventName === "ed.installedApp.get") {
      const list = Array.isArray(data.data) ? data.data : [];
      if (list.length) installedApps = list;
    } else if (eventName === "ms.channel.unauthorized") {
      clearTimeout(connectionTimeout);
      clearReconnectTimer();
      clearToken(ip);
      clearWakePowerProbe();
      if (powerState === "waking") {
        // Continue network wake, but honor a refusal and never automatically ask again.
        denied = true;
        wakeTrace.rejections += 1;
        try { currentSocket.close(); } catch {}
        setStatus("connecting", "Aguardando a TV ligar",
          "A autorização foi recusada. Para permitir novamente, use Conectar à TV.");
        offerManualWakeConnection();
        return;
      }
      reconnectAttempts = 0;
      powerState = "idle";
      clearWakeRetryTimer();
      clearPowerActionPending();
      denied = true;
      connected = false;
      connecting = false;
      ui.connect.disabled = false;
      ui.connect.textContent = "TENTAR NOVAMENTE";
      setStatus("error", "Autorização recusada", "A TV recusou a conexão. Confira a lista de dispositivos e tente novamente.");
    }
  });
  socket.addEventListener("error", () => {
    if (currentSocket !== socket || powerState === "off" || powerState === "turningOff") return;
    if (!connected && !denied) {
      if (powerState === "waking") {
        setStatus("connecting", "Aguardando a TV ligar", "O sinal foi enviado. Aguardando a televisão voltar à rede...");
      } else if (!socketOpened && !isCertificateReady(ip)) {
        clearCertificatePending(ip);
        ui.connect.disabled = false;
        ui.connect.textContent = "CONECTAR";
        setStatus("error",
          window.SamsungRemoteNative ? "Confiança da TV pendente" : "Acesso à TV não liberado",
          window.SamsungRemoteNative
            ? "Toque em Conectar e confirme no Android."
            : "Toque em Conectar para repetir a liberação.");
      } else {
        setStatus("disconnected", "Conexão interrompida", "O aplicativo tentará reconectar automaticamente.");
      }
    }
  });
  socket.addEventListener("close", event => {
    if (currentSocket !== socket) return;
    clearTimeout(connectionTimeout);
    if (standbyLink?.socket === currentSocket) standbyLink = null;
    if (wakeProbeTarget?.socket === currentSocket) clearWakePowerProbe();
    const wasConnected = connected;
    connected = false;
    connecting = false;

    if (powerState === "turningOff") {
      finishPowerOff();
      return;
    }
    if (powerState === "off") return;

    closeAppControlSocket();
    installedApps = [];

    if (powerState === "waking") {
      ui.connect.disabled = !wakeManualAvailable;
      ui.connect.textContent = wakeManualAvailable ? "CONECTAR AGORA" : "LIGANDO...";
      setStatus("connecting", "Aguardando a TV ligar", "A televisão ainda está iniciando. O aplicativo continuará tentando automaticamente.");
      scheduleReconnect(ip, "A TV ainda não respondeu.");
      return;
    }

    clearPowerActionPending();
    ui.connect.disabled = false;
    if (denied) {
      ui.connect.textContent = "TENTAR NOVAMENTE";
      return;
    }

    if (!isCertificateReady(ip)) {
      if (!socketOpened) clearCertificatePending(ip);
      ui.connect.textContent = "CONECTAR";
      setStatus("error",
        window.SamsungRemoteNative ? "Confiança da TV pendente" : "Acesso à TV não liberado",
        window.SamsungRemoteNative
          ? "Toque em Conectar e confirme no Android."
          : "Conclua a liberação inicial e depois volte para conectar à televisão.");
      return;
    }

    if (!hasSavedAuthorization(ip)) {
      ui.connect.textContent = "TENTAR NOVAMENTE";
      setStatus("error", "Autorização pendente", "Confira a tela da TV e tente novamente.");
      return;
    }

    const reason = wasConnected
      ? "A conexão com a TV foi encerrada."
      : "A televisão não respondeu.";
    ui.connect.textContent = "TENTAR AGORA";
    scheduleReconnect(ip, reason);
  });
}

function stopHold() {
  clearTimeout(holdTimeout);
  clearInterval(holdInterval);
  holdTimeout = null;
  holdInterval = null;
}
function addHotspot(label, kind, value, x1, y1, x2, y2, options = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `hotspot${options.className ? " " + options.className : ""}`;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.style.left = `${((x1 - CROP.x) / CROP.width) * 100}%`;
  button.style.top = `${((y1 - CROP.y) / CROP.height) * 100}%`;
  button.style.width = `${((x2 - x1) / CROP.width) * 100}%`;
  button.style.height = `${((y2 - y1) / CROP.height) * 100}%`;
  const run = () => kind === "app" ? launchApp(value) : sendKey(value);

  button.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    try { button.setPointerCapture(event.pointerId); } catch {}
    run();
    if (options.repeat) {
      stopHold();
      holdTimeout = setTimeout(() => { holdInterval = setInterval(run, 145); }, 380);
    }
  });
  ["pointerup", "pointercancel", "lostpointercapture", "pointerleave"].forEach(type => {
    button.addEventListener(type, stopHold);
  });
  button.addEventListener("click", event => { if (event.detail === 0) run(); });
  ui.layer.appendChild(button);
}
function buildHotspots() {
  const zones = [
    ["Ligar / desligar","key","KEY_POWER",290,80,430,210],
    ["Fonte","key","KEY_SOURCE",585,85,740,210],
    ["Netflix","app","NETFLIX",285,225,435,325],
    ["YouTube","app","YOUTUBE",435,225,585,325],
    ["Home","key","KEY_HOME",440,340,585,440],
    ["Aumentar volume","key","KEY_VOLUP",300,835,420,970,{repeat:true}],
    ["Diminuir volume","key","KEY_VOLDOWN",300,1000,420,1120,{repeat:true}],
    ["Mudo","key","KEY_MUTE",445,865,580,980],
    ["Voltar","key","KEY_RETURN",445,995,580,1115],
    ["Aumentar canal","key","KEY_CHUP",610,835,725,970,{repeat:true}],
    ["Diminuir canal","key","KEY_CHDOWN",610,1000,725,1120,{repeat:true}],
    ["Menu","key","KEY_MENU",295,1140,430,1280],
    ["Informações","key","KEY_INFO",445,1140,580,1280],
    ["Configurações","key","KEY_TOOLS",590,1140,735,1280]
  ];
  zones.forEach(zone => addHotspot(...zone));
  addHotspot("Navegar para cima","key","KEY_UP",420,455,604,574,{repeat:true});
  addHotspot("Navegar para a esquerda","key","KEY_LEFT",320,575,435,735,{repeat:true});
  addHotspot("OK / Confirmar","key","KEY_ENTER",436,574,588,726,{className:"hotspot--ok"});
  addHotspot("Navegar para a direita","key","KEY_RIGHT",589,575,705,735,{repeat:true});
  addHotspot("Navegar para baixo","key","KEY_DOWN",420,736,604,845,{repeat:true});
}

function setupDigitalRemote() {
  document.querySelectorAll(".digital-btn").forEach(button => {
    const run = () => {
      if (button.dataset.key === "KEY_POWER") {
        clearTimeout(powerPressTimers.get(button));
        button.classList.add("power-pressed");
        powerPressTimers.set(button, setTimeout(() => button.classList.remove("power-pressed"), POWER_PRESS_EFFECT_MS));
        // Decide at touch time. Only the blocking Android wake burst needs to wait for feedback.
        sendKey("KEY_POWER", POWER_PRESS_PREVIEW_MS);
      } else {
        button.dataset.app ? launchApp(button.dataset.app) : sendKey(button.dataset.key);
      }
    };
    button.addEventListener("pointerdown", event => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      try { button.setPointerCapture(event.pointerId); } catch {}
      run();
      if (button.dataset.repeat) {
        stopHold();
        holdTimeout = setTimeout(() => { holdInterval = setInterval(run, 145); }, 380);
      }
    });
    ["pointerup", "pointercancel", "lostpointercapture", "pointerleave"].forEach(type => button.addEventListener(type, stopHold));
    button.addEventListener("click", event => { if (event.detail === 0) run(); });
  });
  const toggle = $("mobileSettings");
  toggle.addEventListener("click", () => {
    if (connected || $("connectCta").hidden || powerState === "turningOff"
      || (powerState === "waking" && !wakeManualAvailable)) return;
    if (window.matchMedia("(min-width: 701px)").matches) {
      ui.ip.focus({ preventScroll: true });
      return;
    }
    if (isConnectionPanelOpen()) {
      closeConnectionPanel();
      return;
    }

    const connectionColumn = $("connectionColumn");
    connectionColumn.classList.remove("connection-confirming");
    connectionColumn.classList.add("connection-open");
    toggle.setAttribute("aria-expanded", "true");
    ui.ip.blur();

    ui.state.classList.remove("connection-feedback-hidden");
    ui.detail.classList.remove("connection-feedback-hidden");
  });
}

function handleKeyboard(event) {
  const target = event.target;
  if (event.ctrlKey || event.altKey || event.metaKey || (target && (target.isContentEditable || /^(INPUT|TEXTAREA|BUTTON|SELECT|A)$/.test(target.tagName))) || ui.installDialog.open || ui.firstConnectionDialog.open) return;
  const keys = {
    ArrowUp:"KEY_UP", ArrowDown:"KEY_DOWN", ArrowLeft:"KEY_LEFT", ArrowRight:"KEY_RIGHT",
    Enter:"KEY_ENTER", Escape:"KEY_RETURN", Backspace:"KEY_RETURN", Home:"KEY_HOME",
    "+":"KEY_VOLUP", "=":"KEY_VOLUP", "-":"KEY_VOLDOWN", m:"KEY_MUTE", M:"KEY_MUTE"
  };
  if (!keys[event.key]) return;
  event.preventDefault();
  sendKey(keys[event.key]);
}
function showInstallHelp() {
  if (typeof ui.installDialog.showModal === "function") ui.installDialog.showModal();
  else showToast("Use o menu do navegador e escolha Instalar aplicativo ou Adicionar à tela inicial.");
}
async function installApp() {
  if (!deferredInstallPrompt) { showInstallHelp(); return; }
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
}
function setupInstall() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  // Do not advertise installation unless the browser explicitly says it is available.
  ui.install.hidden = true;
  if (!standalone) {
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      deferredInstallPrompt = event;
      ui.install.hidden = false;
    });
  }
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    ui.install.hidden = true;
    showToast("Samsung Smart Remote instalado.");
  });
  ui.install.addEventListener("click", installApp);
  $("closeInstallDialog").addEventListener("click", () => ui.installDialog.close());
  $("closeInstallDialogBottom").addEventListener("click", () => ui.installDialog.close());
}
// Android may resume an existing WebView without issuing a fresh pageshow.
window.resumeTvConnection = () => tryAutoReconnect();
window.tvWifiNetworkChanged = () => tryAutoReconnect();

function handleConnectionOffline() {
  // The Android remote speaks to the TV over the LAN, not the internet.
  // Let the socket report a real disconnect before tearing down a working session.
  if (window.SamsungRemoteNative) return;
  showToast("Sem internet. O controle abre, mas precisa da rede local para falar com a TV.");
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    try { socket.close(); } catch {}
  }
}

function registerServiceWorker() {
  if (window.SamsungRemoteNative) return; // O Android já leva os arquivos no pacote instalado.
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => console.warn("Modo offline indisponível."));
    });
  }
}
function init() {
  restoreWakeReport();
  ui.ip.value = savedTvIp();
  if (window.SamsungRemoteNative && typeof window.SamsungRemoteNative.setTvIp === "function") {
    window.SamsungRemoteNative.setTvIp(ui.ip.value.trim());
  }
  updateCertificateLink();
  ui.ip.addEventListener("input", () => {
    clearReconnectTimer();
    reconnectAttempts = 0;
    pausedTvReconnectIp = null;
    updateCertificateLink();
    ui.connect.disabled = false;
    ui.connect.textContent = isCertificatePending(ui.ip.value.trim()) ? "CONTINUAR CONEXÃO" : "CONECTAR";
  });
  if (isCertificatePending(ui.ip.value.trim())) {
    ui.connect.textContent = "CONTINUAR CONEXÃO";
    setStatus("connecting", "Primeiro acesso à TV", "Toque em Conectar para continuar.");
  }
  ui.connect.addEventListener("click", () => connectToTv());
  $("closeFirstConnectionDialog").addEventListener("click", () => ui.firstConnectionDialog.close());
  $("connectionScrim").addEventListener("click", closeConnectionPanel);
  ui.firstConnectionDialog.addEventListener("click", event => {
    if (event.target !== ui.firstConnectionDialog) return;
    const box = ui.firstConnectionDialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right
        || event.clientY < box.top || event.clientY > box.bottom) window.dismissConnectionUi();
  });
  document.addEventListener("click", event => {
    if (!isConnectionPanelOpen() || ui.firstConnectionDialog.open) return;
    if ($("connectionColumn").contains(event.target) || $("mobileSettings").contains(event.target)) return;
    closeConnectionPanel();
  });
  ui.continueConnectionButton.addEventListener("click", continueConnectionAfterGuide);
  ui.ip.addEventListener("keydown", event => { if (event.key === "Enter") connectToTv(); });
  document.addEventListener("keydown", handleKeyboard);
  buildHotspots();
  setupDigitalRemote();
  setupInstall();
  registerServiceWorker();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tryAutoReconnect();
  });
  window.addEventListener("pageshow", tryAutoReconnect);
  window.addEventListener("offline", handleConnectionOffline);
  window.addEventListener("online", () => {
    if (!window.SamsungRemoteNative) showToast("Rede disponível.");
    tryAutoReconnect();
  });

  if (canAutoReconnect(ui.ip.value.trim())) {
    setStatus("connecting", "Conectando à sua TV", "Iniciando conexão automática...");
    window.setTimeout(tryAutoReconnect, 0);
  }
}
init();
