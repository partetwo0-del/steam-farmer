const state = {
  accounts: [],
  profiles: {},
  activeProfile: "Principal",
  settings: {},
  totalSessions: 0,
  topGames: [],
  summary: {
    farmingAccounts: 0,
    activeGames: 0,
    totalAccounts: 0,
    totalFarmedSeconds: 0,
    memoryMb: 0,
    uptimeSeconds: 0,
    sessionElapsedSeconds: 0,
    rotationRemainingSeconds: null,
    globalTimerRemainingSeconds: null,
  },
  logs: [],
  currentView: "dashboard",
  libTab: "search",
  libResults: [],
  popularCatalog: [],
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
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

function parseInput(raw) {
  const val = String(raw || "").trim();
  if (!val) return { kind: "empty", value: null };
  const urlMatch = val.match(/(?:store\.steampowered\.com|steamdb\.info)\/app\/(\d+)|steam:\/\/(?:run|rungameid|store)\/(\d+)/i);
  if (urlMatch) return { kind: "appid", value: Number(urlMatch[1] || urlMatch[2]) };
  if (/^\d+$/.test(val)) return { kind: "appid", value: Number(val) };
  const tokens = val.split(/[\s,;]+/).filter(Boolean);
  if (tokens.length >= 2 && tokens.every((t) => /^\d+$/.test(t))) {
    return { kind: "batch", value: [...new Set(tokens.map(Number).filter((n) => n > 0))] };
  }
  return { kind: "query", value: val };
}

function applySnapshot(snap) {
  state.accounts = snap.accounts || [];
  state.profiles = snap.profiles || {};
  state.activeProfile = snap.activeProfile || "Principal";
  state.settings = snap.settings || {};
  state.totalSessions = snap.totalSessions || 0;
  state.topGames = snap.topGames || [];
  state.summary = snap.summary || state.summary;
  state.logs = snap.logs || [];

  if (state.settings.theme) {
    document.documentElement.setAttribute("data-theme", state.settings.theme);
    const sel = document.getElementById("setThemeSelect");
    if (sel) sel.value = state.settings.theme;
  }

  renderShell();
  renderCurrentView();
}

function renderShell() {
  const s = state.summary;
  document.getElementById("sideAccountsCount").textContent = `${s.totalAccounts} cuentas (${s.farmingAccounts} activas)`;
  document.getElementById("mobileStatusPill").textContent = `${s.farmingAccounts} activas`;
  document.getElementById("sideTelemetry").textContent = `${s.farmingAccounts} ctas • ${s.memoryMb} MB`;
  document.getElementById("bottomTimer").textContent = fmtDuration(s.sessionElapsedSeconds);

  const profSel = document.getElementById("sideProfileSelect");
  const names = Object.keys(state.profiles);
  if (profSel.options.length !== names.length || Array.from(profSel.options).some((o, i) => o.value !== names[i])) {
    profSel.innerHTML = "";
    for (const name of names) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      profSel.appendChild(opt);
    }
  }
  profSel.value = state.activeProfile;

  const isFarming = s.farmingAccounts > 0;
  const toggleBtn = document.getElementById("btnGlobalToggle");
  toggleBtn.textContent = isFarming ? "⏹ DETENER FARMEO" : "▶ INICIAR FARMEO";
  toggleBtn.className = `btn big-btn ${isFarming ? "danger" : "success"}`;

  const modeLabel = state.settings.farmingMode === "rotation" ? "Rotación" : "Simultáneo";
  const parts = [isFarming ? `Modo: ${modeLabel} (${s.farmingAccounts} ctas)` : `Listo (${modeLabel})`];
  if (s.rotationRemainingSeconds !== null) parts.push(`Rotación: ${fmtDuration(s.rotationRemainingSeconds)}`);
  if (s.globalTimerRemainingSeconds !== null) parts.push(`Auto-apagado: ${fmtDuration(s.globalTimerRemainingSeconds)}`);
  document.getElementById("bottomModeInfo").textContent = parts.join("   •   ");
}

function switchView(view) {
  state.currentView = view;
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });
  document.querySelectorAll(".view").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${view}`);
  });
  closeMobileDrawer();
  renderCurrentView();
}

function renderCurrentView() {
  switch (state.currentView) {
    case "dashboard":
      renderDashboard();
      break;
    case "multi":
      renderMultiAccounts();
      break;
    case "library":
      renderLibrary();
      break;
    case "profiles":
      renderProfiles();
      break;
    case "scheduler":
      syncSchedulerInputs();
      break;
    case "stats":
      renderStats();
      break;
    default:
      break;
  }
}

function renderDashboard() {
  const prof = state.profiles[state.activeProfile] || { games: [] };
  const games = prof.games || [];
  const enabledCount = games.filter((g) => g.enabled).length;
  document.getElementById("dashCountLbl").textContent = `${games.length} / 32 Juegos (${enabledCount} activos)`;

  const filter = document.getElementById("dashFilterInput").value.trim().toLowerCase();
  const filtered = games.filter((g) => !filter || g.name.toLowerCase().includes(filter) || String(g.appid).includes(filter));

  const list = document.getElementById("dashGamesList");
  list.innerHTML = "";
  if (!filtered.length) {
    list.innerHTML = `<div class="panel-card muted">No hay juegos en este perfil. Agrega uno arriba o ve a Biblioteca.</div>`;
    return;
  }

  for (const g of filtered) {
    const card = document.createElement("div");
    card.className = `game-card ${g.enabled ? "active" : ""}`;

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = Boolean(g.enabled);
    chk.addEventListener("change", () => {
      api("/api/profiles/games/toggle", "POST", { appid: g.appid, enabled: chk.checked }).catch((e) => alert(e.message));
    });

    const img = document.createElement("img");
    img.className = "game-thumb";
    img.src = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${g.appid}/header.jpg`;
    img.alt = g.name;
    img.loading = "lazy";

    const main = document.createElement("div");
    main.className = "card-main";
    const targetTxt = g.targetHours > 0 ? `Meta: ${g.targetHours}h` : "Sin límite";
    main.innerHTML = `
      <div class="card-title">${g.name}</div>
      <div class="muted small">AppID: ${g.appid} • ${fmtHours(g.totalFarmedSeconds)} • ${targetTxt}</div>
    `;

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const targetBtn = document.createElement("button");
    targetBtn.className = "btn secondary small-btn";
    targetBtn.textContent = "🎯 Meta";
    targetBtn.addEventListener("click", () => {
      const val = prompt("Horas objetivo (0 = sin límite):", String(g.targetHours || 0));
      if (val === null) return;
      api("/api/profiles/games/target", "POST", { appid: g.appid, targetHours: Number(val) }).catch((e) => alert(e.message));
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn ghost small-btn";
    delBtn.textContent = "✕";
    delBtn.addEventListener("click", () => {
      api(`/api/profiles/games/${g.appid}`, "DELETE").catch((e) => alert(e.message));
    });

    actions.append(targetBtn, delBtn);
    card.append(chk, img, main, actions);
    list.appendChild(card);
  }
}

function renderMultiAccounts() {
  const list = document.getElementById("multiAccountsList");
  list.innerHTML = "";
  if (!state.accounts.length) {
    list.innerHTML = `<div class="panel-card muted">No hay cuentas vinculadas todavía. Pulsa "📱 Vincular cuenta" o importa tu respaldo en Ajustes.</div>`;
    return;
  }

  for (const acc of state.accounts) {
    const card = document.createElement("div");
    card.className = `account-card ${acc.status === "farming" ? "farming" : ""}`;

    let pillClass = "";
    let statusText = "Desconectada";
    if (acc.status === "farming") {
      pillClass = "farming";
      statusText = `▶ Farmeando ${acc.activeAppIds.length} juegos (${fmtDuration(acc.sessionSeconds)})`;
    } else if (acc.status === "connecting") {
      statusText = "⏳ Conectando...";
    } else if (acc.status === "paused_real_game") {
      pillClass = "paused";
      statusText = `⏸ Auto-pausado (AppID ${acc.playingRealApp})`;
    } else if (acc.status === "cooldown") {
      pillClass = "paused";
      statusText = `⏳ Reanudando en ${fmtDuration(acc.resumeRemainingSeconds || 0)}`;
    } else if (acc.status === "error") {
      pillClass = "error";
      statusText = `⚠ ${acc.errorMessage || "Error"}`;
    }

    const top = document.createElement("div");
    top.className = "card-top";
    top.innerHTML = `
      <div>
        <div class="card-title">${acc.personaName || acc.accountName || acc.steamid}</div>
        <div class="muted small">Usuario: ${acc.accountName || "-"} • ${acc.steamid} • Acumulado: ${fmtHours(acc.totalFarmedSeconds)}</div>
      </div>
      <span class="pill ${pillClass}">${statusText}</span>
    `;

    const opts = document.createElement("div");
    opts.className = "card-opts";
    const visSel = document.createElement("select");
    visSel.innerHTML = `
      <option value="online">En línea</option>
      <option value="invisible">Invisible</option>
      <option value="away">Ausente</option>
    `;
    visSel.value = acc.personaState || "online";
    visSel.addEventListener("change", () => {
      api(`/api/accounts/${acc.steamid}/options`, "POST", { personaState: visSel.value }).catch((e) => alert(e.message));
    });

    const apLbl = document.createElement("label");
    apLbl.className = "check-row";
    const apChk = document.createElement("input");
    apChk.type = "checkbox";
    apChk.checked = Boolean(acc.autoPause);
    apChk.addEventListener("change", () => {
      api(`/api/accounts/${acc.steamid}/options`, "POST", { autoPause: apChk.checked }).catch((e) => alert(e.message));
    });
    apLbl.append(apChk, "Auto-pausar si juego en Steam");
    opts.append("Estado:", visSel, apLbl);

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const gamesBtn = document.createElement("button");
    gamesBtn.className = "btn secondary";
    gamesBtn.textContent = `🎮 Juegos (${acc.games.length}/32)`;
    gamesBtn.addEventListener("click", () => openGamesModal(acc.steamid));

    const applyProfBtn = document.createElement("button");
    applyProfBtn.className = "btn secondary";
    applyProfBtn.textContent = `📋 Usar "${state.activeProfile}"`;
    applyProfBtn.addEventListener("click", () => {
      api(`/api/accounts/${acc.steamid}/apply-profile`, "POST", { profileName: state.activeProfile }).catch((e) => alert(e.message));
    });

    const active = ["farming", "connecting", "paused_real_game", "cooldown"].includes(acc.status);
    const toggleBtn = document.createElement("button");
    toggleBtn.className = active ? "btn danger" : "btn success";
    toggleBtn.textContent = active ? "⏹ Detener" : "▶ Farmear";
    toggleBtn.addEventListener("click", () => {
      api(`/api/accounts/${acc.steamid}/${active ? "stop" : "start"}`, "POST").catch((e) => alert(e.message));
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn ghost";
    delBtn.textContent = "✕";
    delBtn.addEventListener("click", () => {
      if (!confirm(`¿Quitar la cuenta ${acc.personaName || acc.steamid}?`)) return;
      api(`/api/accounts/${acc.steamid}`, "DELETE").catch((e) => alert(e.message));
    });

    actions.append(gamesBtn, applyProfBtn, toggleBtn, delBtn);
    card.append(top, opts, actions);
    list.appendChild(card);
  }
}

function renderLibrary() {
  const list = document.getElementById("libResultsList");
  list.innerHTML = "";
  const activeIds = new Set((state.profiles[state.activeProfile]?.games || []).map((g) => g.appid));
  const query = document.getElementById("libQueryInput").value.trim().toLowerCase();

  let items = state.libTab === "search"
    ? state.libResults
    : state.popularCatalog.filter((g) => !query || g.name.toLowerCase().includes(query) || String(g.appid).includes(query));

  if (!items.length) {
    list.innerHTML = `<div class="panel-card muted">${state.libTab === "search" ? "Escribe un nombre arriba y pulsa Buscar." : "Sin coincidencias."}</div>`;
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "game-row";
    row.innerHTML = `
      <div>
        <strong>${item.name}</strong>
        <div class="muted xs">AppID: ${item.appid} ${item.priceText ? `• ${item.priceText}` : ""}</div>
      </div>
    `;
    if (activeIds.has(item.appid)) {
      const ok = document.createElement("span");
      ok.className = "ok-txt";
      ok.textContent = "✓ En perfil";
      row.appendChild(ok);
    } else {
      const btn = document.createElement("button");
      btn.className = "btn primary small-btn";
      btn.textContent = "+ Agregar";
      btn.addEventListener("click", () => {
        api("/api/profiles/games/add", "POST", { appid: item.appid, name: item.name }).catch((e) => alert(e.message));
      });
      row.appendChild(btn);
    }
    list.appendChild(row);
  }
}

function renderProfiles() {
  const list = document.getElementById("profilesList");
  list.innerHTML = "";
  const names = Object.keys(state.profiles);
  for (const name of names) {
    const prof = state.profiles[name];
    const isActive = name === state.activeProfile;
    const enabledCnt = prof.games.filter((g) => g.enabled).length;

    const card = document.createElement("div");
    card.className = `profile-card ${isActive ? "active" : ""}`;
    card.innerHTML = `
      <div class="card-main">
        <div class="card-title">${name} ${isActive ? '<span class="ok-txt">★ ACTIVO</span>' : ""}</div>
        <div class="muted small">${prof.games.length} juegos (${enabledCnt} activos)</div>
      </div>
    `;

    const actions = document.createElement("div");
    actions.className = "card-actions";
    if (!isActive) {
      const actBtn = document.createElement("button");
      actBtn.className = "btn primary small-btn";
      actBtn.textContent = "Activar";
      actBtn.addEventListener("click", () => api("/api/profiles/active", "POST", { name }));
      actions.appendChild(actBtn);
    }

    const dupBtn = document.createElement("button");
    dupBtn.className = "btn secondary small-btn";
    dupBtn.textContent = "Duplicar";
    dupBtn.addEventListener("click", () => {
      const newName = prompt(`Nombre para la copia de "${name}":`);
      if (newName) api("/api/profiles/duplicate", "POST", { sourceName: name, newName }).catch((e) => alert(e.message));
    });

    const renBtn = document.createElement("button");
    renBtn.className = "btn secondary small-btn";
    renBtn.textContent = "Renombrar";
    renBtn.addEventListener("click", () => {
      const newName = prompt("Nuevo nombre:", name);
      if (newName) api("/api/profiles/rename", "POST", { oldName: name, newName }).catch((e) => alert(e.message));
    });

    actions.append(dupBtn, renBtn);
    if (names.length > 1) {
      const delBtn = document.createElement("button");
      delBtn.className = "btn ghost small-btn danger-txt";
      delBtn.textContent = "Eliminar";
      delBtn.addEventListener("click", () => {
        if (confirm(`¿Eliminar el perfil "${name}"?`)) {
          api(`/api/profiles/${encodeURIComponent(name)}`, "DELETE").catch((e) => alert(e.message));
        }
      });
      actions.appendChild(delBtn);
    }

    card.appendChild(actions);
    list.appendChild(card);
  }
}

function syncSchedulerInputs() {
  const s = state.settings;
  document.querySelectorAll('input[name="farmMode"]').forEach((r) => {
    r.checked = r.value === (s.farmingMode || "simultaneous");
  });
  document.getElementById("schedBatch").value = s.rotationBatchSize || 1;
  document.getElementById("schedInterval").value = s.rotationIntervalMinutes || 30;
  document.getElementById("schedTimerEnabled").checked = Boolean(s.globalTimerEnabled);
  document.getElementById("schedTimerMins").value = s.globalTimerMinutes || 120;
  document.getElementById("schedAutoPause").checked = s.autoPauseOnRealGame !== false;
  document.getElementById("schedResumeMins").value = s.adaptiveResumeMinutes ?? 3;
  document.getElementById("schedAutoStart").checked = s.autoStart !== false;
}

function renderStats() {
  const s = state.summary;
  const prof = state.profiles[state.activeProfile] || { games: [] };
  document.getElementById("kpiTotalTime").textContent = fmtHours(s.totalFarmedSeconds);
  document.getElementById("kpiSessions").textContent = String(state.totalSessions);
  document.getElementById("kpiWorkersRam").textContent = `${s.farmingAccounts} / ${s.memoryMb} MB`;
  document.getElementById("kpiProfileGames").textContent = String(prof.games.length);

  const topBox = document.getElementById("topGamesList");
  topBox.innerHTML = "";
  if (!state.topGames.length) {
    topBox.innerHTML = `<span class="muted small">Sin datos todavía.</span>`;
  } else {
    state.topGames.forEach((g, idx) => {
      const row = document.createElement("div");
      row.className = "row";
      row.innerHTML = `<span>${idx + 1}. ${g.name} (${g.appid})</span><strong class="ok-txt ml-auto">${fmtHours(g.totalSeconds)}</strong>`;
      topBox.appendChild(row);
    });
  }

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

function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
  if (id === "linkModal" && state.reqId) {
    api("/api/steam/cancel", "POST", { reqId: state.reqId }).catch(() => {});
    state.reqId = null;
  }
  if (id === "gamesModal") state.editingSteamId = null;
}

function openMobileDrawer() {
  document.getElementById("sidebar").classList.add("open");
  document.getElementById("sidebarBackdrop").classList.remove("hidden");
}

function closeMobileDrawer() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebarBackdrop").classList.add("hidden");
}

async function startQrFlow() {
  if (state.reqId) api("/api/steam/cancel", "POST", { reqId: state.reqId }).catch(() => {});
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

  const popMap = new Map((state.popularCatalog || []).map((g) => [Number(g.appid), g.name]));
  const byId = new Map();
  for (const g of acc.detectedGames || []) {
    const aid = Number(g.appid);
    const name = (!g.name || g.name.startsWith("Juego ")) && popMap.has(aid) ? popMap.get(aid) : g.name;
    byId.set(aid, { ...g, appid: aid, name });
  }
  for (const aid of state.selectedGames) {
    if (!byId.has(aid)) {
      byId.set(aid, { appid: aid, name: popMap.get(aid) || `Juego ${aid}`, playtimeMinutes: 0, source: "Manual" });
    }
  }

  const filter = document.getElementById("gamesFilter").value.trim().toLowerCase();
  const items = Array.from(byId.values())
    .filter((g) => !filter || g.name.toLowerCase().includes(filter) || String(g.appid).includes(filter))
    .sort((a, b) => {
      const sa = state.selectedGames.has(a.appid) ? 0 : 1;
      const sb = state.selectedGames.has(b.appid) ? 0 : 1;
      return sa !== sb ? sa - sb : (b.playtimeMinutes || 0) - (a.playtimeMinutes || 0);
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
    const left = document.createElement("div");
    left.className = "game-row-left";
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
    const hrs = ((g.playtimeMinutes || 0) / 60).toFixed(1);
    const info = document.createElement("div");
    info.innerHTML = `<strong>${g.name}</strong><div class="muted xs">AppID: ${g.appid} • ${hrs}h • ${g.source || ""}</div>`;
    left.append(chk, info);
    row.appendChild(left);
    list.appendChild(row);
  }
}

function connectEvents() {
  if (state.eventSource) state.eventSource.close();
  const es = new EventSource("/api/events");
  state.eventSource = es;

  es.addEventListener("state", (ev) => {
    applySnapshot(JSON.parse(ev.data));
    if (state.editingSteamId && !document.getElementById("gamesModal").classList.contains("hidden")) {
      renderGamesList();
    }
  });

  es.addEventListener("log", (ev) => {
    state.logs.push(JSON.parse(ev.data));
    if (state.logs.length > 200) state.logs = state.logs.slice(-200);
    if (state.currentView === "stats") renderStats();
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

async function init() {
  document.getElementById("btnMenuToggle").addEventListener("click", openMobileDrawer);
  document.getElementById("sidebarBackdrop").addEventListener("click", closeMobileDrawer);
  document.querySelectorAll(".nav-btn").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));
  document.querySelectorAll(".close-modal").forEach((b) => b.addEventListener("click", () => closeModal(b.dataset.close)));

  document.getElementById("sideProfileSelect").addEventListener("change", (e) => {
    api("/api/profiles/active", "POST", { name: e.target.value }).catch((err) => alert(err.message));
  });

  document.getElementById("btnGlobalToggle").addEventListener("click", () => {
    const endpoint = state.summary.farmingAccounts > 0 ? "/api/accounts/stop-all" : "/api/accounts/start-all";
    api(endpoint, "POST").then((r) => {
      if (r.errors?.length) alert(r.errors.join("\n"));
    }).catch((err) => alert(err.message));
  });

  document.getElementById("dashFilterInput").addEventListener("input", renderDashboard);
  document.getElementById("btnDashEnableAll").addEventListener("click", () => api("/api/profiles/games/toggle-all", "POST", { enabled: true }));
  document.getElementById("btnDashDisableAll").addEventListener("click", () => api("/api/profiles/games/toggle-all", "POST", { enabled: false }));
  document.getElementById("btnDashClear").addEventListener("click", () => {
    if (confirm("¿Vaciar todos los juegos del perfil activo?")) api("/api/profiles/games/clear", "POST");
  });

  const handleDashAdd = async () => {
    const inp = document.getElementById("dashAddInput");
    const parsed = parseInput(inp.value);
    if (parsed.kind === "empty") return;
    if (parsed.kind === "appid") {
      await api("/api/profiles/games/add", "POST", { appid: parsed.value });
      inp.value = "";
    } else if (parsed.kind === "batch") {
      for (const aid of parsed.value) {
        await api("/api/profiles/games/add", "POST", { appid: aid }).catch(() => {});
      }
      inp.value = "";
    } else {
      const res = await api(`/api/store/search?q=${encodeURIComponent(parsed.value)}`);
      const picker = document.getElementById("searchPickerList");
      document.getElementById("searchPickerTitle").textContent = `Resultados para "${parsed.value}"`;
      picker.innerHTML = "";
      for (const item of res.results || []) {
        const row = document.createElement("div");
        row.className = "game-row";
        row.innerHTML = `<div><strong>${item.name}</strong><div class="muted xs">AppID: ${item.appid} • ${item.priceText}</div></div>`;
        const btn = document.createElement("button");
        btn.className = "btn primary small-btn";
        btn.textContent = "+ Agregar";
        btn.addEventListener("click", async () => {
          await api("/api/profiles/games/add", "POST", { appid: item.appid, name: item.name });
          inp.value = "";
          closeModal("searchPickerModal");
        });
        row.appendChild(btn);
        picker.appendChild(row);
      }
      openModal("searchPickerModal");
    }
  };
  document.getElementById("btnDashAdd").addEventListener("click", () => handleDashAdd().catch((e) => alert(e.message)));
  document.getElementById("dashAddInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleDashAdd().catch((err) => alert(err.message));
  });

  document.getElementById("btnOpenLink").addEventListener("click", () => {
    openModal("linkModal");
    startQrFlow();
  });
  document.getElementById("btnRegenQr").addEventListener("click", startQrFlow);
  document.getElementById("btnMultiStartAll").addEventListener("click", () => api("/api/accounts/start-all", "POST"));
  document.getElementById("btnMultiStopAll").addEventListener("click", () => api("/api/accounts/stop-all", "POST"));
  document.getElementById("btnMultiRefreshAll").addEventListener("click", async () => {
    const btn = document.getElementById("btnMultiRefreshAll");
    btn.disabled = true;
    btn.textContent = "⏳ Recargando...";
    try {
      await api("/api/accounts/refresh-all-games", "POST");
    } catch (err) {
      alert(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "🔄 Recargar horas";
    }
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const mode = tab.dataset.tab;
      document.getElementById("tabQr").classList.toggle("hidden", mode !== "qr");
      document.getElementById("tabCred").classList.toggle("hidden", mode !== "cred");
      document.getElementById("tabToken").classList.toggle("hidden", mode !== "token");
      if (mode === "qr") {
        startQrFlow();
      } else if (state.reqId) {
        api("/api/steam/cancel", "POST", { reqId: state.reqId }).catch(() => {});
        state.reqId = null;
      }
    });
  });

  document.getElementById("btnSubmitToken").addEventListener("click", async () => {
    const status = document.getElementById("tokenStatus");
    const input = document.getElementById("tokenInput").value.trim();
    const autoStart = document.getElementById("tokenAutoStart").checked;
    status.textContent = "Vinculando cuenta...";
    try {
      await api("/api/steam/token", "POST", { input, autoStart });
      document.getElementById("tokenInput").value = "";
      status.textContent = "";
      closeModal("linkModal");
    } catch (err) {
      status.textContent = err.message;
    }
  });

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
          ? "Introduce el código de 5 caracteres de tu Steam Guard móvil (evita el bloqueo por ubicación):"
          : "Confirma el inicio de sesión en tu app móvil de Steam (si Steam lo bloquea por ubicación, usa 'Desde PC / Token'):";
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

  document.querySelectorAll(".subtab").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".subtab").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.libTab = b.dataset.libtab;
      renderLibrary();
    });
  });
  document.getElementById("btnLibSearch").addEventListener("click", async () => {
    const q = document.getElementById("libQueryInput").value.trim();
    if (state.libTab === "search" && q) {
      const res = await api(`/api/store/search?q=${encodeURIComponent(q)}`);
      state.libResults = res.results || [];
    }
    renderLibrary();
  });
  document.getElementById("libQueryInput").addEventListener("input", () => {
    if (state.libTab === "popular") renderLibrary();
  });

  document.getElementById("btnProfNew").addEventListener("click", () => {
    const name = prompt("Nombre del nuevo perfil:");
    if (name) api("/api/profiles/create", "POST", { name }).catch((e) => alert(e.message));
  });
  document.getElementById("btnProfExportTxt").addEventListener("click", () => {
    const games = state.profiles[state.activeProfile]?.games || [];
    const blob = new Blob([games.map((g) => g.appid).join("\n")], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.activeProfile}.txt`;
    a.click();
  });
  document.getElementById("btnProfExportJson").addEventListener("click", () => {
    const prof = state.profiles[state.activeProfile] || {};
    const blob = new Blob([JSON.stringify(prof, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.activeProfile}.json`;
    a.click();
  });

  document.getElementById("btnSaveScheduler").addEventListener("click", async () => {
    const mode = document.querySelector('input[name="farmMode"]:checked')?.value || "simultaneous";
    await api("/api/settings", "POST", {
      farmingMode: mode,
      rotationBatchSize: Number(document.getElementById("schedBatch").value),
      rotationIntervalMinutes: Number(document.getElementById("schedInterval").value),
      globalTimerEnabled: document.getElementById("schedTimerEnabled").checked,
      globalTimerMinutes: Number(document.getElementById("schedTimerMins").value),
      autoPauseOnRealGame: document.getElementById("schedAutoPause").checked,
      adaptiveResumeMinutes: Number(document.getElementById("schedResumeMins").value),
      autoStart: document.getElementById("schedAutoStart").checked,
    });
    const fb = document.getElementById("schedFeedback");
    fb.textContent = "✓ Configuración guardada";
    setTimeout(() => (fb.textContent = ""), 2500);
  });

  document.getElementById("btnClearLogs").addEventListener("click", () => api("/api/logs/clear", "POST"));
  document.getElementById("btnDownloadLogs").addEventListener("click", () => {
    const txt = state.logs.map((e) => `[${e.timestamp}] [${e.level}] ${e.message}`).join("\n");
    const blob = new Blob([txt], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "steamfarmer.log";
    a.click();
  });

  document.getElementById("btnApplyTheme").addEventListener("click", () => {
    api("/api/settings", "POST", { theme: document.getElementById("setThemeSelect").value });
  });

  document.getElementById("btnExportEnv").addEventListener("click", async () => {
    const res = await api("/api/export/render-env");
    document.getElementById("exportTextarea").value = res.value || "";
    openModal("exportModal");
  });
  document.getElementById("btnCopyExport").addEventListener("click", async () => {
    await navigator.clipboard.writeText(document.getElementById("exportTextarea").value);
    alert("Copiado al portapapeles.");
  });
  document.getElementById("btnOpenImport").addEventListener("click", () => openModal("importModal"));
  document.getElementById("btnConfirmImport").addEventListener("click", async () => {
    try {
      const merge = document.getElementById("importMergeChk").checked;
      const res = await api("/api/import/render-env", "POST", {
        value: document.getElementById("importTextarea").value,
        merge,
      });
      closeModal("importModal");
      alert(`Importadas ${res.accounts} cuentas correctamente.`);
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById("gamesFilter").addEventListener("input", renderGamesList);
  document.getElementById("btnDetectGames").addEventListener("click", async () => {
    if (!state.editingSteamId) return;
    const btn = document.getElementById("btnDetectGames");
    btn.disabled = true;
    btn.textContent = "⏳ Detectando...";
    try {
      await api(`/api/accounts/${state.editingSteamId}/detect-games`, "POST");
    } catch (err) {
      alert(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "🔄 Detectar biblioteca";
    }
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
    state.selectedGames = new Set((acc.detectedGames || []).filter((g) => (g.playtimeMinutes || 0) < 120).slice(0, 32).map((g) => Number(g.appid)));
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

  const auth = await api("/api/auth/status");
  if (auth.passwordRequired && !auth.authenticated) {
    document.getElementById("loginOverlay").classList.remove("hidden");
  } else {
    await bootPanel(auth.passwordRequired);
  }
}

async function bootPanel(showLogout) {
  document.getElementById("logoutCard").classList.toggle("hidden", !showLogout);
  const [snap, pop] = await Promise.all([api("/api/state"), api("/api/catalog/popular")]);
  state.popularCatalog = pop.items || [];
  applySnapshot(snap);
  connectEvents();
}

init().catch((err) => console.error(err));
