const state = {
  accounts: [],
  summary: { farmingAccounts: 0, activeGames: 0, memoryMb: 0, uptimeSeconds: 0 },
  logs: [],
  reqId: null,
  editingSteamId: null,
  selectedGames: new Set(),
  eventSource: null,
};

function fmtDuration(sec) {
  const s = Math.max(0, Number(sec || 0));
  const h = String(Math.floor(s / 3600)).padStart(2, "0");
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const r = String(s % 60).padStart(2, "0");
  return `${h}:${m}:${r}`;
}

function fmtHours(sec) {
  return `${(Math.max(0, Number(sec || 0)) / 3600).toFixed(1)}h`;
}

async function api(url, method = "GET", body = null) {
  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const resp = await fetch(url, opts);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

function renderAll() {
  document.getElementById("kpiAccounts").textContent = String(state.summary.farmingAccounts || 0);
  document.getElementById("kpiGames").textContent = String(state.summary.activeGames || 0);
  document.getElementById("kpiRam").textContent = `${state.summary.memoryMb || 0} MB`;
  document.getElementById("kpiUptime").textContent = fmtDuration(state.summary.uptimeSeconds || 0);

  renderAccounts();
  renderLogs();
}

function renderAccounts() {
  const grid = document.getElementById("accountsGrid");
  grid.innerHTML = "";
  if (!state.accounts.length) {
    const empty = document.createElement("div");
    empty.className = "account-card";
    empty.innerHTML = `<p class="muted">No hay cuentas vinculadas aún. Usa "+ Vincular Cuenta (QR / Login)" para añadir tus cuentas.</p>`;
    grid.appendChild(empty);
    return;
  }

  for (const acc of state.accounts) {
    const card = document.createElement("div");
    card.className = `account-card ${acc.status === "farming" ? "farming" : ""}`;

    let pillClass = "";
    let statusText = "Desconectada";
    if (acc.status === "farming") {
      pillClass = "farming";
      statusText = `Farmeando ${acc.activeAppIds.length} juegos (${fmtDuration(acc.sessionSeconds)})`;
    } else if (acc.status === "connecting") {
      statusText = "Conectando...";
    } else if (acc.status === "paused_real_game") {
      pillClass = "paused";
      statusText = `Auto-pausado (AppID ${acc.playingRealApp})`;
    } else if (acc.status === "error") {
      pillClass = "error";
      statusText = acc.errorMessage || "Error";
    }

    const top = document.createElement("div");
    top.className = "card-top";
    const info = document.createElement("div");
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = acc.personaName || acc.accountName || acc.steamid;
    const sub = document.createElement("div");
    sub.className = "muted small";
    sub.textContent = `${acc.accountName || "-"} • ${acc.steamid} • Total: ${fmtHours(acc.totalFarmedSeconds)}`;
    info.append(title, sub);

    const pill = document.createElement("span");
    pill.className = `pill ${pillClass}`;
    pill.textContent = statusText;
    top.append(info, pill);

    const opts = document.createElement("div");
    opts.className = "card-opts";
    const visSelect = document.createElement("select");
    visSelect.innerHTML = `
      <option value="online">En línea</option>
      <option value="invisible">Invisible</option>
      <option value="away">Ausente</option>
    `;
    visSelect.value = acc.personaState || "online";
    visSelect.addEventListener("change", () => {
      api(`/api/accounts/${acc.steamid}/options`, "POST", { personaState: visSelect.value }).catch((e) => alert(e.message));
    });

    const apLabel = document.createElement("label");
    const apChk = document.createElement("input");
    apChk.type = "checkbox";
    apChk.checked = Boolean(acc.autoPause);
    apChk.addEventListener("change", () => {
      api(`/api/accounts/${acc.steamid}/options`, "POST", { autoPause: apChk.checked }).catch((e) => alert(e.message));
    });
    apLabel.append(apChk, " Auto-pausa");
    opts.append("Estado:", visSelect, apLabel);

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const gamesBtn = document.createElement("button");
    gamesBtn.className = "btn secondary";
    gamesBtn.textContent = `Juegos (${acc.games.length}/32)`;
    gamesBtn.addEventListener("click", () => openGamesModal(acc.steamid));

    const toggleBtn = document.createElement("button");
    const active = ["farming", "connecting", "paused_real_game"].includes(acc.status);
    toggleBtn.className = active ? "btn danger" : "btn success";
    toggleBtn.textContent = active ? "Detener" : "Farmear";
    toggleBtn.addEventListener("click", () => {
      const endpoint = active ? "stop" : "start";
      api(`/api/accounts/${acc.steamid}/${endpoint}`, "POST").catch((e) => alert(e.message));
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn ghost";
    delBtn.textContent = "✕";
    delBtn.addEventListener("click", () => {
      if (!confirm(`¿Quitar la cuenta ${acc.personaName || acc.steamid}?`)) return;
      api(`/api/accounts/${acc.steamid}`, "DELETE").catch((e) => alert(e.message));
    });

    actions.append(gamesBtn, toggleBtn, delBtn);
    card.append(top, opts, actions);
    grid.appendChild(card);
  }
}

function renderLogs() {
  const box = document.getElementById("logConsole");
  box.innerHTML = "";
  for (const entry of state.logs) {
    const line = document.createElement("div");
    line.className = `log-${entry.level}`;
    line.textContent = `[${entry.timestamp}] [${entry.level}] ${entry.message}`;
    box.appendChild(line);
  }
  box.scrollTop = box.scrollHeight;
}

function connectEvents() {
  if (state.eventSource) {
    state.eventSource.close();
  }
  const es = new EventSource("/api/events");
  state.eventSource = es;

  es.addEventListener("state", (ev) => {
    const snap = JSON.parse(ev.data);
    state.accounts = snap.accounts || [];
    state.summary = snap.summary || state.summary;
    state.logs = snap.logs || [];
    renderAll();
    if (state.editingSteamId && !document.getElementById("gamesModal").classList.contains("hidden")) {
      renderGamesList();
    }
  });

  es.addEventListener("log", (ev) => {
    state.logs.push(JSON.parse(ev.data));
    if (state.logs.length > 200) state.logs = state.logs.slice(-200);
    renderLogs();
  });

  es.addEventListener("auth", (ev) => {
    const data = JSON.parse(ev.data);
    if (data.reqId !== state.reqId) return;
    if (data.event === "auth_scanned") {
      document.getElementById("qrStatus").textContent = "QR escaneado. Confirma en tu app móvil de Steam...";
    } else if (data.event === "auth_error") {
      document.getElementById("qrStatus").textContent = data.error;
      document.getElementById("credStatus").textContent = data.error;
    } else if (data.event === "auth_success") {
      state.reqId = null;
      closeModal("linkModal");
    }
  });
}

function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
  if (id === "linkModal" && state.reqId) {
    api("/api/steam/cancel", "POST", { reqId: state.reqId }).catch(() => {});
    state.reqId = null;
  }
  if (id === "gamesModal") {
    state.editingSteamId = null;
  }
}

async function startQrFlow() {
  if (state.reqId) {
    api("/api/steam/cancel", "POST", { reqId: state.reqId }).catch(() => {});
  }
  const img = document.getElementById("qrImage");
  const status = document.getElementById("qrStatus");
  img.classList.add("hidden");
  status.textContent = "Generando código QR...";
  try {
    const res = await api("/api/steam/qr", "POST");
    state.reqId = res.reqId;
    img.src = res.qrDataUrl;
    img.classList.remove("hidden");
    status.textContent = "Escanea este código con la app móvil de Steam.";
  } catch (err) {
    status.textContent = err.message;
  }
}

function openGamesModal(steamid) {
  const acc = state.accounts.find((a) => a.steamid === steamid);
  if (!acc) return;
  state.editingSteamId = steamid;
  state.selectedGames = new Set(acc.games || []);
  document.getElementById("gamesModalTitle").textContent = `Juegos de ${acc.personaName || steamid}`;
  document.getElementById("gamesFilter").value = "";
  renderGamesList();
  openModal("gamesModal");
}

function renderGamesList() {
  const acc = state.accounts.find((a) => a.steamid === state.editingSteamId);
  if (!acc) return;

  document.getElementById("gamesCountLbl").textContent = `${state.selectedGames.size} / 32`;
  const byId = new Map();
  for (const g of acc.detectedGames || []) {
    byId.set(Number(g.appid), g);
  }
  for (const aid of state.selectedGames) {
    if (!byId.has(aid)) {
      byId.set(aid, { appid: aid, name: `Juego ${aid}`, playtimeMinutes: 0, source: "Manual" });
    }
  }

  const filter = document.getElementById("gamesFilter").value.trim().toLowerCase();
  const items = Array.from(byId.values())
    .filter((g) => !filter || String(g.name).toLowerCase().includes(filter) || String(g.appid).includes(filter))
    .sort((a, b) => {
      const sa = state.selectedGames.has(a.appid) ? 0 : 1;
      const sb = state.selectedGames.has(b.appid) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return (b.playtimeMinutes || 0) - (a.playtimeMinutes || 0);
    });

  const list = document.getElementById("gamesList");
  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = `<p class="muted small">Sin juegos detectados. Pulsa "Detectar biblioteca" o añade un AppID manual.</p>`;
    return;
  }

  for (const g of items) {
    const row = document.createElement("label");
    row.className = "game-row";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = state.selectedGames.has(g.appid);
    chk.addEventListener("change", () => {
      if (chk.checked) {
        if (state.selectedGames.size >= 32) {
          chk.checked = false;
          alert("Máximo 32 juegos por cuenta.");
          return;
        }
        state.selectedGames.add(g.appid);
      } else {
        state.selectedGames.delete(g.appid);
      }
      document.getElementById("gamesCountLbl").textContent = `${state.selectedGames.size} / 32`;
    });

    const text = document.createElement("div");
    const hrs = ((g.playtimeMinutes || 0) / 60).toFixed(1);
    text.innerHTML = `<strong>${g.name}</strong><div class="muted small">AppID: ${g.appid} • ${hrs}h • ${g.source || ""}</div>`;
    row.append(chk, text);
    list.appendChild(row);
  }
}

async function init() {
  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const mode = tab.dataset.tab;
      document.getElementById("tabQr").classList.toggle("hidden", mode !== "qr");
      document.getElementById("tabCred").classList.toggle("hidden", mode !== "cred");
      if (mode === "qr") startQrFlow();
    });
  });

  document.getElementById("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("loginError");
    errEl.textContent = "";
    try {
      await api("/api/auth/login", "POST", { password: document.getElementById("loginPassword").value });
      document.getElementById("loginOverlay").classList.add("hidden");
      await bootPanel(true);
    } catch (err) {
      errEl.textContent = err.message;
    }
  });

  document.getElementById("btnLogout").addEventListener("click", async () => {
    await api("/api/auth/logout", "POST");
    location.reload();
  });

  document.getElementById("btnOpenLink").addEventListener("click", () => {
    openModal("linkModal");
    startQrFlow();
  });
  document.getElementById("btnRegenQr").addEventListener("click", startQrFlow);

  document.getElementById("credForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = document.getElementById("credStatus");
    const guardBox = document.getElementById("guardBox");
    guardBox.classList.add("hidden");
    status.textContent = "Autenticando...";
    try {
      const res = await api("/api/steam/cred", "POST", {
        accountName: document.getElementById("credUser").value,
        password: document.getElementById("credPass").value,
      });
      state.reqId = res.reqId;
      if (res.actionRequired) {
        const types = new Set((res.actions || []).map((a) => a.type));
        const needsCode = types.has("device_code") || types.has("email_code");
        document.getElementById("guardInfo").textContent = needsCode
          ? "Introduce tu código de Steam Guard:"
          : "Confirma el inicio de sesión en tu app móvil de Steam...";
        document.getElementById("guardInputRow").classList.toggle("hidden", !needsCode);
        guardBox.classList.remove("hidden");
        status.textContent = "";
      }
    } catch (err) {
      status.textContent = err.message;
    }
  });

  document.getElementById("btnSubmitGuard").addEventListener("click", async () => {
    const code = document.getElementById("guardCode").value.trim();
    if (!code || !state.reqId) return;
    try {
      await api("/api/steam/guard", "POST", { reqId: state.reqId, code });
      document.getElementById("credStatus").textContent = "Verificando código...";
    } catch (err) {
      document.getElementById("credStatus").textContent = err.message;
    }
  });

  document.getElementById("btnStartAll").addEventListener("click", async () => {
    const res = await api("/api/accounts/start-all", "POST");
    if (res.errors?.length) alert(res.errors.join("\n"));
  });

  document.getElementById("btnStopAll").addEventListener("click", () => {
    api("/api/accounts/stop-all", "POST");
  });

  document.getElementById("gamesFilter").addEventListener("input", renderGamesList);

  document.getElementById("btnDetectGames").addEventListener("click", async () => {
    if (!state.editingSteamId) return;
    await api(`/api/accounts/${state.editingSteamId}/detect-games`, "POST");
    const snap = await api("/api/state");
    state.accounts = snap.accounts || [];
    renderGamesList();
  });

  document.getElementById("btnTop32").addEventListener("click", () => {
    const acc = state.accounts.find((a) => a.steamid === state.editingSteamId);
    if (!acc) return;
    state.selectedGames = new Set((acc.detectedGames || []).slice(0, 32).map((g) => Number(g.appid)));
    renderGamesList();
  });

  document.getElementById("btnUnder2h").addEventListener("click", () => {
    const acc = state.accounts.find((a) => a.steamid === state.editingSteamId);
    if (!acc) return;
    const eligible = (acc.detectedGames || []).filter((g) => (g.playtimeMinutes || 0) < 120).slice(0, 32);
    state.selectedGames = new Set(eligible.map((g) => Number(g.appid)));
    renderGamesList();
  });

  document.getElementById("btnClearGames").addEventListener("click", () => {
    state.selectedGames.clear();
    renderGamesList();
  });

  document.getElementById("btnAddManual").addEventListener("click", () => {
    const raw = document.getElementById("manualAppId").value;
    const ids = raw.split(/[\s,;]+/).map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
    for (const id of ids) {
      if (state.selectedGames.size >= 32) break;
      state.selectedGames.add(id);
    }
    document.getElementById("manualAppId").value = "";
    renderGamesList();
  });

  document.getElementById("btnSaveGames").addEventListener("click", async () => {
    if (!state.editingSteamId) return;
    await api(`/api/accounts/${state.editingSteamId}/games`, "POST", { appids: Array.from(state.selectedGames) });
    closeModal("gamesModal");
  });

  document.getElementById("btnExportEnv").addEventListener("click", async () => {
    const res = await api("/api/export/render-env");
    document.getElementById("exportTextarea").value = res.value || "";
    openModal("exportModal");
  });

  document.getElementById("btnCopyExport").addEventListener("click", async () => {
    const val = document.getElementById("exportTextarea").value;
    await navigator.clipboard.writeText(val);
    alert("Copiado al portapapeles. Pégalo en STEAM_STATE_B64 en Render.");
  });

  const auth = await api("/api/auth/status");
  if (auth.passwordRequired && !auth.authenticated) {
    document.getElementById("loginOverlay").classList.remove("hidden");
  } else {
    await bootPanel(auth.passwordRequired);
  }
}

async function bootPanel(showLogout) {
  document.getElementById("btnLogout").classList.toggle("hidden", !showLogout);
  const snap = await api("/api/state");
  state.accounts = snap.accounts || [];
  state.summary = snap.summary || state.summary;
  state.logs = snap.logs || [];
  renderAll();
  connectEvents();
}

init().catch((err) => console.error(err));
