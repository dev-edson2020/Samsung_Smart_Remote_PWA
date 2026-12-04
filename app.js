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
};

let socket = null, connected = false, connecting = false, denied = false;
let appControlSocket = null, appControlPromise = null, appControlConnected = false;
let installedApps = [];
let deferredInstallPrompt = null, toastTimer = null;
let holdTimeout = null, holdInterval = null;
let connectionTimeout = null, reconnectTimer = null, reconnectAttempts = 0;
let connectedFeedbackTimer = null;

function tokenKey(ip) { return `samsung-smart-remote-token:${ip}`; }
function getToken(ip) {
  try { return localStorage.getItem(tokenKey(ip)) || ""; } catch { return ""; }
}
function saveToken(ip, token) {
  if (!token) return;
  try { localStorage.setItem(tokenKey(ip), token); } catch {}
}
function clearToken(ip) {
  try { localStorage.removeItem(tokenKey(ip)); } catch {}
}
function showToast(message, duration = 3000) {
  ui.toast.textContent = message;
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), duration);
}
function closeConnectionPanel() {
  const column = $("connectionColumn");
  const settingsButton = $("mobileSettings");
  if (column) column.classList.remove("connection-open");
  if (settingsButton) settingsButton.setAttribute("aria-expanded", "false");
}
function setStatus(state, label, detail) {
  clearTimeout(connectedFeedbackTimer);
  [ui.badge, ui.state, ui.detail].forEach(element => element.classList.remove("connection-feedback-hidden"));

  ui.badge.dataset.state = state;
  ui.state.dataset.state = state;
  ui.badgeLabel.textContent = label.toUpperCase();
  ui.status.textContent = label;
  ui.detail.textContent = detail;

  // Exibe apenas um feedback de sucesso por 2 segundos e fecha os painéis auxiliares.
  if (state === "connected") {
    connectedFeedbackTimer = setTimeout(() => {
      [ui.badge, ui.state, ui.detail].forEach(element => element.classList.add("connection-feedback-hidden"));
      closeConnectionPanel();
    }, 2000);
  }
}
function validIPv4(value) {
  const p = value.split(".");
  return p.length === 4 && p.every(v => /^\d{1,3}$/.test(v) && Number(v) >= 0 && Number(v) <= 255);
}
function sendKey(key) {
  if (!connected || !socket || socket.readyState !== WebSocket.OPEN) {
    showToast("Conecte-se à TV antes de usar o controle.");
    return;
  }
  const payload = {
    method: "ms.remote.control",
    params: { Cmd: "Click", DataOfCmd: key, Option: "false", TypeOfRemote: "SendRemoteKey" }
  };
  try {
    socket.send(JSON.stringify(payload));
    ui.caption.textContent = `Comando enviado: ${key.replace("KEY_", "")}`;
  } catch {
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
function connectToTv() {
  if (connecting || connected) return;
  const ip = ui.ip.value.trim();
  if (!validIPv4(ip)) {
    showToast("Informe um endereço IP válido para a TV.");
    ui.ip.focus();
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

  try { localStorage.setItem("samsung-smart-remote-tv-ip", ip); } catch {}
  closeAppControlSocket();
  installedApps = [];
  clearTimeout(reconnectTimer);
  denied = false;
  connecting = true;
  ui.connect.disabled = true;
  ui.connect.textContent = "CONECTANDO...";
  setStatus("connecting", "Conectando", "Se o Chrome pedir acesso à rede local, toque em Permitir.");

  const params = new URLSearchParams();
  params.set("name", btoa(APP_NAME));
  const token = getToken(ip);
  if (token) params.set("token", token);
  const url = `wss://${ip}:8002/api/v2/channels/samsung.remote.control?${params.toString()}`;

  let socketOpened = false;
  try { socket = new WebSocket(url); }
  catch {
    connecting = false;
    ui.connect.disabled = false;
    ui.connect.textContent = "CONECTAR";
    setStatus("error", "Não foi possível conectar", "Confira o IP e tente novamente. Na primeira conexão, o app abrirá a etapa de segurança automaticamente.");
    return;
  }

  const currentSocket = socket;
  connectionTimeout = setTimeout(() => {
    if (currentSocket === socket && !connected) {
      if (!socketOpened) {
            ui.connect.textContent = "CONECTAR";
      }
      setStatus("error", "Não foi possível conectar", socketOpened
        ? "Confira se a TV está ligada e se os dois aparelhos estão na mesma rede Wi-Fi."
        : "Confira a permissão de rede local do Chrome e se celular e TV estão no mesmo Wi-Fi.");
      currentSocket.close();
    }
  }, 30000);
  socket.addEventListener("open", () => {
    socketOpened = true;
    setStatus("connecting", "Aguardando autorização", "Confirme Permitir na televisão.");
  });
  socket.addEventListener("message", event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    const eventName = message.event || "";
    const data = message.data || {};
    if (eventName === "ms.channel.connect") {
      clearTimeout(connectionTimeout);
      reconnectAttempts = 0;
      if (data.token) saveToken(ip, String(data.token));
      connected = true;
      connecting = false;
      denied = false;
      ui.connect.disabled = false;
      ui.connect.textContent = "CONECTADO";
      setStatus("connected", "Conectado à TV", "Controle pronto para uso.");
      ui.caption.textContent = "Toque ou clique nos botões do controle";
      // O feedback de sucesso já é exibido no status único; evitar um segundo card/toast.
      try {
        socket.send(JSON.stringify({
          method: "ms.channel.emit",
          params: { event: "ed.installedApp.get", to: "host" }
        }));
      } catch {}
    } else if (eventName === "ed.installedApp.get") {
      const list = Array.isArray(data.data) ? data.data : [];
      if (list.length) installedApps = list;
    } else if (eventName === "ms.channel.unauthorized") {
      clearTimeout(connectionTimeout);
      connected = false;
      connecting = false;

      // Se a TV teve o aparelho removido da lista, o token local antigo deixa de valer.
      // Apaga o token e refaz a conexão uma única vez, sem credencial, para a TV
      // apresentar novamente a solicitação nativa de autorização.
      if (token) {
        clearToken(ip);
        denied = true;
        ui.connect.disabled = true;
        ui.connect.textContent = "RENOVANDO...";
        setStatus("connecting", "Renovando autorização", "A autorização anterior foi removida. Aguarde o pedido na televisão.");

        currentSocket.addEventListener("close", () => {
          if (socket !== currentSocket) return;
          denied = false;
          ui.connect.disabled = false;
          connectToTv();
        }, { once: true });
        try { currentSocket.close(); } catch {
          denied = false;
          ui.connect.disabled = false;
          ui.connect.textContent = "CONECTAR";
        }
        return;
      }

      denied = true;
      ui.connect.disabled = false;
      ui.connect.textContent = "TENTAR NOVAMENTE";
      setStatus("error", "A TV recusou o acesso", "Confirme Permitir na solicitação exibida pela televisão e tente novamente.");
    }
  });
  socket.addEventListener("error", () => {
    if (!connected && !denied) {
      if (!socketOpened) {
            ui.connect.disabled = false;
        ui.connect.textContent = "CONECTAR";
        setStatus("error", "Não foi possível acessar a TV", "Confira se o Chrome permite o acesso à rede local e se os dois aparelhos estão no mesmo Wi-Fi.");
      } else {
        setStatus("error", "Falha na conexão com a TV", "Confira se o celular e a TV estão na mesma rede Wi-Fi e tente novamente.");
      }
    }
  });
  socket.addEventListener("close", event => {
    clearTimeout(connectionTimeout);
    const wasConnected = connected;
    connected = false;
    connecting = false;
    closeAppControlSocket();
    installedApps = [];
    ui.connect.disabled = false;
    ui.connect.textContent = "CONECTAR";
    if (denied) return;
    if (!socketOpened) {
        ui.connect.textContent = "CONECTAR";
    }
    if (wasConnected) {
      setStatus("disconnected", "Conexão encerrada", "A TV encerrou a conexão. Toque em Conectar para voltar.");
    } else if (!socketOpened && event.code !== 1000) {
      setStatus("error", "Não foi possível acessar a TV", "Confira se o Chrome permite o acesso à rede local e se os dois aparelhos estão no mesmo Wi-Fi.");
    } else if (event.code !== 1000) {
      setStatus("error", "Conexão encerrada", "Confira se os dois aparelhos estão na mesma rede Wi-Fi e tente novamente.");
    } else {
      setStatus("disconnected", "Desconectado", "Pronto para conectar à TV.");
    }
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
    const run = () => button.dataset.app ? launchApp(button.dataset.app) : sendKey(button.dataset.key);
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
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    $("connectionColumn").classList.toggle("connection-open", open);
    if (open) ui.ip.focus();
  });
}

function handleKeyboard(event) {
  const target = event.target;
  if (event.ctrlKey || event.altKey || event.metaKey || (target && (target.isContentEditable || /^(INPUT|TEXTAREA|BUTTON|SELECT|A)$/.test(target.tagName))) || ui.installDialog.open) return;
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
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: fullscreen)").matches || window.navigator.standalone === true;
  // Keep the install action visible in browser tabs/custom tabs; hide only inside the installed app.
  ui.install.hidden = standalone;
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
function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => console.warn("Modo offline indisponível."));
    });
  }
}
function init() {
  try { ui.ip.value = localStorage.getItem("samsung-smart-remote-tv-ip") || DEFAULT_TV_IP; }
  catch { ui.ip.value = DEFAULT_TV_IP; }

  ui.ip.addEventListener("input", () => {
    if (!connecting && !connected) ui.connect.textContent = "CONECTAR";
  });
  ui.connect.addEventListener("click", connectToTv);
  ui.ip.addEventListener("keydown", event => { if (event.key === "Enter") connectToTv(); });
  document.addEventListener("keydown", handleKeyboard);
  buildHotspots();
  setupDigitalRemote();
  setupInstall();
  registerServiceWorker();
  window.addEventListener("offline", () => showToast("Sem internet. O controle abre, mas precisa da rede local para falar com a TV."));
  window.addEventListener("online", () => showToast("Rede disponível."));
}
init();
