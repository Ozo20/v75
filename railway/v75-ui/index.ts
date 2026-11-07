
const decisionApi = () =>
  (Bun.env.DECISION_API_BASE ?? "").replace(/\/$/, "");

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload, null, 2) + "\n", {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function proxy(path: string) {
  const base = decisionApi();

  if (!base) {
    return json({ error: "DECISION_API_NOT_CONFIGURED" }, 503);
  }

  const response = await fetch(base + path, {
    headers: { accept: "application/json" },
  });

  const body = await response.text();

  return new Response(body, {
    status: response.status,
    headers: {
      "content-type":
        response.headers.get("content-type") ??
        "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

const html = `<!doctype html>
<html lang="nb">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>V75 oversikt</title>
  <meta name="theme-color" content="#0b0d10" />
  <style>
    :root {
      color-scheme: dark;
      --bg:#0b0d10;
      --panel:#14181d;
      --panel2:#1b2026;
      --text:#f4f6f8;
      --muted:#98a1aa;
      --line:#2b333c;
      --good:#37d67a;
      --warn:#f3b64a;
      --accent:#8bb8ff;
      --danger:#ff6b6b;
    }
    * { box-sizing:border-box; }
    body {
      margin:0;
      background:var(--bg);
      color:var(--text);
      font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
    }
    main {
      width:min(760px,100%);
      margin:0 auto;
      padding:20px 16px 48px;
    }
    h1 { margin:0; font-size:28px; letter-spacing:-.03em; }
    .sub { color:var(--muted); margin-top:4px; }
    .card {
      background:var(--panel);
      border:1px solid var(--line);
      border-radius:16px;
      padding:16px;
      margin-top:14px;
    }
    .row {
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:12px;
    }
    .status-grid {
      display:grid;
      grid-template-columns:repeat(2,minmax(0,1fr));
      gap:8px;
      margin-top:12px;
    }
    .pill {
      padding:10px 12px;
      border-radius:12px;
      background:var(--panel2);
      border:1px solid var(--line);
      color:var(--muted);
    }
    .dot {
      display:inline-block;
      width:8px;
      height:8px;
      border-radius:50%;
      margin-right:7px;
      background:var(--warn);
    }
    .good .dot { background:var(--good); }
    .budget {
      display:grid;
      grid-template-columns:repeat(4,1fr);
      gap:8px;
      margin-top:12px;
    }
    button {
      appearance:none;
      border:1px solid var(--line);
      background:var(--panel2);
      color:var(--text);
      border-radius:12px;
      padding:12px 8px;
      font:inherit;
      font-weight:650;
      cursor:pointer;
    }
    button.active {
      border-color:var(--accent);
      box-shadow:0 0 0 1px var(--accent) inset;
    }
    .metrics {
      display:grid;
      grid-template-columns:repeat(3,minmax(0,1fr));
      gap:8px;
      margin-top:12px;
    }
    .metric {
      background:var(--panel2);
      border-radius:12px;
      padding:12px;
      border:1px solid var(--line);
    }
    .metric b { display:block; font-size:18px; }
    .metric span { color:var(--muted); font-size:12px; }
    .ticket { margin-top:10px; }
    .leg {
      display:grid;
      grid-template-columns:64px 1fr auto;
      gap:10px;
      align-items:start;
      padding:12px 0;
      border-top:1px solid var(--line);
    }
    .leg:first-child { border-top:0; }
    .leg-name { font-weight:750; }
    .horse-list { font-weight:650; }
    .horse-names {
      color:var(--muted);
      font-size:13px;
      margin-top:3px;
    }
    .banker {
      font-size:11px;
      font-weight:800;
      letter-spacing:.04em;
      color:#07140c;
      background:var(--good);
      padding:4px 7px;
      border-radius:999px;
    }
    .weights {
      display:grid;
      grid-template-columns:repeat(3,minmax(0,1fr));
      gap:8px;
      margin-top:12px;
    }
    .weight-box {
      background:var(--panel2);
      border:1px solid var(--line);
      border-radius:12px;
      padding:10px;
    }
    .weight-box label {
      display:block;
      color:var(--muted);
      font-size:12px;
      margin-bottom:5px;
    }
    .weight-box input {
      width:100%;
      border:0;
      outline:0;
      background:transparent;
      color:var(--text);
      font:inherit;
      font-size:20px;
      font-weight:750;
    }
    .presets {
      display:flex;
      flex-wrap:wrap;
      gap:8px;
      margin-top:10px;
    }
    .presets button {
      padding:8px 10px;
      font-size:12px;
    }
    .blend-changed {
      color:var(--warn);
      font-size:11px;
      margin-left:6px;
    }
    .warning {
      color:var(--muted);
      font-size:13px;
      margin-top:12px;
    }
    .signal-list {
      margin-top:10px;
    }
    .signal-row {
      display:grid;
      grid-template-columns:58px 1fr;
      gap:10px;
      padding:10px 0;
      border-top:1px solid var(--line);
    }
    .signal-row:first-child {
      border-top:0;
    }
    .signal-title {
      font-weight:750;
    }
    .signal-main {
      font-weight:650;
    }
    .signal-meta {
      color:var(--muted);
      font-size:12px;
      margin-top:3px;
    }
    .signal-badge {
      display:inline-block;
      margin-left:6px;
      padding:2px 6px;
      border-radius:999px;
      font-size:10px;
      font-weight:800;
      letter-spacing:.03em;
      vertical-align:1px;
      background:var(--panel2);
      border:1px solid var(--line);
      color:var(--muted);
    }
    .signal-badge.good {
      color:var(--good);
      border-color:rgba(55,214,122,.45);
    }
    .signal-badge.warn {
      color:var(--warn);
      border-color:rgba(243,182,74,.45);
    }
    .signal-badge.bad {
      color:var(--danger);
      border-color:rgba(255,107,107,.45);
    }
    .error {
      color:var(--danger);
      white-space:pre-wrap;
    }
    .loading { color:var(--muted); }
    @media (max-width:520px) {
      main { padding:16px 12px 36px; }
      .budget { grid-template-columns:repeat(4,1fr); }
      .status-grid { grid-template-columns:1fr 1fr; }
      .metrics { grid-template-columns:repeat(3,minmax(0,1fr)); }
      .metric b { font-size:16px; }
      .leg { grid-template-columns:58px 1fr auto; }
    }
    [hidden] { display:none !important; }
    .mobile-nav {
      position:sticky; top:0; z-index:2; display:grid;
      grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px;
      margin-top:14px; padding:8px 0; background:var(--bg);
    }
    .mobile-nav button, .budget button, .presets button, select { min-height:44px; }
    .mobile-nav button[aria-pressed="true"] { color:var(--accent); border-color:var(--accent); }
    .mobile-nav button:focus-visible, button:focus-visible, select:focus-visible, a:focus-visible {
      outline:2px solid var(--accent); outline-offset:2px;
    }
    .history-filter { display:grid; gap:6px; margin-top:14px; }
    select { background:var(--panel2); color:var(--text); border:1px solid var(--line);
      border-radius:10px; padding:8px; font:inherit; }
    .history-item { margin-top:12px; padding-top:12px; border-top:1px solid var(--line); }
    .history-item a { color:var(--accent); }
    .history-item .metrics { margin-top:6px; }
    .metric { min-width:0; padding:8px; }
    .metric b { overflow-wrap:anywhere; }
    @media (max-width:380px) {
      main { padding-inline:10px; }
      .card { padding:12px; }
      .mobile-nav button, .budget button { padding-inline:4px; }
      .budget button { white-space:nowrap; }
    }
  </style>
</head>
<body>
<main>
  <header>
    <h1>V75 oversikt</h1>
    <div class="sub" id="meeting">Laster dagens V75 …</div>
    <div id="meeting-note" class="sub" role="status"></div>
  </header>
  <nav class="mobile-nav" aria-label="Visning">
    <button type="button" data-view="coupon" aria-pressed="true">Kupong</button>
    <button type="button" data-view="signals" aria-pressed="false">Signaler</button>
    <button type="button" data-view="history" aria-pressed="false">Oppgjør</button>
  </nav>

  <section class="card">
    <div class="row">
      <strong>Datastatus</strong>
      <span class="sub" id="freshness">—</span>
    </div>
    <div class="status-grid">
      <div class="pill" id="s-core"><span class="dot"></span>Core</div>
      <div class="pill" id="s-market"><span class="dot"></span>Market</div>
      <div class="pill" id="s-starts"><span class="dot"></span>Startliste</div>
      <div class="pill" id="s-stalltips"><span class="dot"></span>Stalltips</div>
    </div>
  </section>

  <section class="card">
    <strong>Budsjettgrense</strong>
    <div class="sub">Valget gjelder kupong, signaler og oppgjør.</div>
    <div class="budget" id="budgets"></div>
  </section>

  <section class="card" data-panel="signals" hidden>
    <div class="row">
      <div>
        <strong>Fordeling</strong>
        <div class="sub">Vekting av kildene • sum må være 100 %</div>
      </div>
      <strong id="weight-total">100 %</strong>
    </div>
    <div class="weights">
      <div class="weight-box">
        <label for="w-core">CORE</label>
        <input id="w-core" type="number" min="0" max="100" step="5" value="40" />
      </div>
      <div class="weight-box">
        <label for="w-market">Market</label>
        <input id="w-market" type="number" min="0" max="100" step="5" value="40" />
      </div>
      <div class="weight-box">
        <label for="w-stall">Stall</label>
        <input id="w-stall" type="number" min="0" max="100" step="5" value="20" />
      </div>
    </div>
    <div class="presets">
      <button type="button" onclick="setWeights(100,0,0)">Core 100</button>
      <button type="button" onclick="setWeights(50,50,0)">Core + marked</button>
      <button type="button" onclick="setWeights(50,35,15)">50 / 35 / 15</button>
      <button type="button" onclick="setWeights(40,40,20)">40 / 40 / 20</button>
      <button type="button" onclick="setWeights(40,45,15)">40 / 45 / 15</button>
    </div>
    <div class="warning" id="weight-note">
      Weighted Blend v1 bruker Core sin radfordeling og endrer hvilke hester som velges.
    </div>
  </section>

  <section class="card" data-panel="signals" hidden>
    <div class="row">
      <div>
        <strong>Hybridkupong</strong>
        <div class="sub" id="blend-policy">Eksperimentell blend</div>
      </div>
      <div style="text-align:right">
        <strong id="blend-cost">—</strong>
        <div class="sub" id="blend-rows">—</div>
      </div>
    </div>
    <div class="ticket" id="blend-ticket">
      <div class="loading">Laster weighted bong …</div>
    </div>
    <div class="warning" id="blend-warning"></div>
  </section>

  <section class="card" data-panel="signals" hidden>
    <div class="row">
      <div>
        <strong>Signaler per avdeling</strong>
        <div class="sub">Core mot Market og Stalltips</div>
      </div>
      <span class="sub" id="agreement-status">—</span>
    </div>
    <div class="signal-list" id="agreement">
      <div class="loading">Laster signaler …</div>
    </div>
  </section>

  <section class="card" data-panel="coupon">
    <div class="row">
      <div>
        <strong>Core-kupong</strong>
        <div class="sub" id="policy">Core only</div>
      </div>
      <div style="text-align:right">
        <strong id="cost">—</strong>
        <div class="sub" id="rows">—</div>
      </div>
    </div>

    <div class="metrics">
      <div class="metric"><b id="p5">—</b><span>5+ estimat</span></div>
      <div class="metric"><b id="p6">—</b><span>6+ estimat</span></div>
      <div class="metric"><b id="p7">—</b><span>7/7 estimat</span></div>
    </div>

    <div class="ticket" id="ticket">
      <div class="loading">Laster bong …</div>
    </div>

    <div class="warning" id="warning"></div>
  </section>

  <section class="card" data-panel="history" hidden>
    <strong>Historiske oppgjør</strong>
    <div class="sub">Simulerte kuponger avstemt mot offisielle premier.</div>
    <label class="history-filter">
      Modellvariant
      <select id="history-variant">
        <option value="core">Core</option>
        <option value="market">Marked</option>
        <option value="coreMarket">Core + marked</option>
        <option value="stalltips">Stalltips</option>
        <option value="coreMarketStalltips">Core + marked + Stalltips</option>
      </select>
    </label>
    <div id="history" aria-live="polite"></div>
  </section>
</main>

<script>
const budgets = [100,200,300,400,500,600,800,1000];
let selectedBudget = 400;
let activeView = "coupon";
let meetingStatus = null;
let historyRequest = null;
let ticketRequest = 0;
let agreementRequest = 0;
let blendRequest = 0;

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[char]));

function statusLabel(value) {
  return ({
    READY:"klar", NOT_READY:"mangler", STALE:"utdatert", PARTIAL:"delvis",
    NOT_CALIBRATED:"ikke kalibrert"
  })[value] ?? "ukjent";
}

function activeRace(key) {
  return meetingStatus?.raceDayKey === key &&
    Date.parse(meetingStatus?.startTime) > Date.now();
}

async function refreshView() {
  const view = activeView;
  try {
    if (view === "history") await loadHistory();
    else if (view === "signals") await Promise.all([loadAgreement(), loadBlend()]);
    else await loadTicket();
  } catch {
    if (view !== activeView) return;
    const box = view === "history" ? "history" : view === "signals" ? "agreement" : "ticket";
    document.getElementById(box).textContent = "Kunne ikke hente data. Prøv igjen.";
  }
}

document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    activeView = button.dataset.view;
    if (activeView === "history") historyRequest = null;
    document.querySelectorAll("[data-view]").forEach(item =>
      item.setAttribute("aria-pressed", String(item === button)));
    document.querySelectorAll("[data-panel]").forEach(panel =>
      panel.hidden = panel.dataset.panel !== activeView);
    refreshView();
  });
});

document.getElementById("history-variant").addEventListener("change", refreshView);

let weights = {
  core: 40,
  market: 40,
  stall: 20,
};

const pct = v =>
  v == null ? "—" : (v * 100).toLocaleString("nb-NO", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  }) + " %";

const nok = v =>
  v == null ? "—" : Number(v).toLocaleString("nb-NO", {
    maximumFractionDigits: 2,
  }) + " kr";

function setPill(id, ok, text) {
  const el = document.getElementById(id);
  el.classList.toggle("good", Boolean(ok));
  el.innerHTML = '<span class="dot"></span>' + text;
}

function renderBudgetButtons() {
  const box = document.getElementById("budgets");
  box.innerHTML = "";
  budgets.forEach(budget => {
    const button = document.createElement("button");
    button.textContent = budget + " kr";
    button.className = budget === selectedBudget ? "active" : "";
    button.setAttribute("aria-pressed", String(budget === selectedBudget));
    button.onclick = async () => {
      selectedBudget = budget;
      renderBudgetButtons();
      await refreshView();
    };
    box.appendChild(button);
  });
}

async function loadStatus() {
  const response = await fetch("/api/status", { cache:"no-store" });
  if (!response.ok) throw new Error("Status unavailable");
  const data = await response.json();
  meetingStatus = data;
  const start = new Date(data.startTime);
  document.getElementById("meeting-note").textContent =
    Number.isFinite(Date.parse(data.startTime)) && start.getTime() <= Date.now()
      ? "Omgangen har startet. Se Oppgjør når resultatet er klart."
      : data.freshness?.preRaceFresh === false ? "Førstartdataene er utdaterte." : "";

  document.getElementById("meeting").textContent =
    (data.raceDayName ?? "V75") +
    (data.startTime
      ? " • start " + start.toLocaleString("nb-NO", {
          day:"numeric", month:"short", hour:"2-digit", minute:"2-digit", timeZone:"Europe/Oslo"
        })
      : "");

  const age = data.freshness?.ageMinutes;
  document.getElementById("freshness").textContent =
    age == null ? "ukjent alder" : age.toLocaleString("nb-NO") + " min siden";

  const readiness = data.readiness ?? {};
  setPill("s-core", readiness.core === "READY", "Core " + statusLabel(readiness.core));
  setPill("s-market", readiness.market === "READY", "Marked " + statusLabel(readiness.market));
  setPill("s-starts", readiness.starts === "READY", "Startliste " + statusLabel(readiness.starts));
  setPill("s-stalltips", readiness.stalltips === "READY", "Stalltips " + statusLabel(readiness.stalltips));
}

function readWeights() {
  weights = {
    core: Number(document.getElementById("w-core").value || 0),
    market: Number(document.getElementById("w-market").value || 0),
    stall: Number(document.getElementById("w-stall").value || 0),
  };

  const total =
    weights.core +
    weights.market +
    weights.stall;

  const totalEl = document.getElementById("weight-total");
  totalEl.textContent = total + " %";
  totalEl.style.color =
    total === 100 ? "var(--good)" : "var(--danger)";

  return total === 100;
}

function setWeights(core, market, stall) {
  document.getElementById("w-core").value = core;
  document.getElementById("w-market").value = market;
  document.getElementById("w-stall").value = stall;
  readWeights();
  refreshView();
}

async function loadBlend() {
  const request = ++blendRequest;
  const box = document.getElementById("blend-ticket");
  document.getElementById("blend-cost").textContent = "—";
  document.getElementById("blend-rows").textContent = "—";
  document.getElementById("blend-warning").textContent = "";

  if (!readWeights()) {
    box.innerHTML =
      '<div class="error">Fordelingen må summere til 100 %.</div>';
    return;
  }

  box.innerHTML =
    '<div class="loading">Laster weighted bong …</div>';

  const query =
    "?budget=" + encodeURIComponent(selectedBudget) +
    "&core=" + encodeURIComponent(weights.core) +
    "&market=" + encodeURIComponent(weights.market) +
    "&stall=" + encodeURIComponent(weights.stall);

  const response = await fetch(
    "/api/blend" + query,
    { cache:"no-store" }
  );

  const data = await response.json();

  if (request !== blendRequest) return;
  if (!response.ok || data.status !== "READY_WEIGHTED_BLEND") {
    box.textContent = data.source === "STALLTIPS"
      ? "Ferske Stalltips mangler. Bruk en vekting uten Stalltips for å sammenligne Core og marked."
      : "Kunne ikke beregne hybridkupongen.";
    return;
  }

  if (!activeRace(data.raceDayKey)) {
    box.textContent = "Ingen hybridkupong for en aktiv førstartomgang.";
    return;
  }
  document.getElementById("blend-policy").textContent =
    "Blend " +
    weights.core + "/" +
    weights.market + "/" +
    weights.stall +
    " • samme k-fordeling som Core";

  document.getElementById("blend-cost").textContent =
    nok(data.actualCostNok);

  document.getElementById("blend-rows").textContent =
    (data.rows ?? "—") + " rekker";

  const legs = Array.isArray(data.legs) ? data.legs : [];

  box.innerHTML = legs.map(leg => {
    const selections =
      Array.isArray(leg.selections) ? leg.selections : [];
    const numbers =
      selections.map(h => h.startNumber).join(", ");
    const names =
      selections.map(h => h.horseName).filter(Boolean).join(" • ");

    return (
      '<div class="leg">' +
        '<div class="leg-name">V75-' + leg.legNumber + '</div>' +
        '<div>' +
          '<div class="horse-list">' + (numbers || "—") +
            (leg.changed ? '<span class="blend-changed">ENDRET</span>' : '') +
          '</div>' +
          '<div class="horse-names">' + escapeHtml(names) + '</div>' +
        '</div>' +
        (leg.banker ? '<span class="banker">BANKER</span>' : '') +
      '</div>'
    );
  }).join("");

  document.getElementById("blend-warning").textContent =
    "Eksperimentell vekting. Ingen kalibrert Hybrid-P7 oppgis. " +
    (Array.isArray(data.changes)
      ? data.changes.length + " avdelinger er endret fra Core."
      : "");
}

["w-core","w-market","w-stall"].forEach(id => {
  document.addEventListener("input", event => {
    if (event.target && event.target.id === id) {
      if (readWeights()) {
        refreshView();
      }
    }
  });
});

function signalLabel(classification) {
  const labels = {
    BANKER_TRIPLE_AGREEMENT: ["STERK ENIGHET","good"],
    BANKER_PARTIAL_AGREEMENT: ["DELVIS ENIGHET","warn"],
    BANKER_DISAGREEMENT: ["BANKER-AVVIK","bad"],
    COVERS_EXTERNAL_LEADERS: ["DEKKER BEGGE","good"],
    PARTIAL_EXTERNAL_COVERAGE: ["DELVIS DEKKET","warn"],
    EXTERNAL_LEADERS_MISSING: ["EKSTERNE LEDERE MANGLER","bad"],
    INSUFFICIENT_EXTERNAL_DATA: ["MANGELFULL DATA","warn"],
  };
  return labels[classification] ?? [classification ?? "—","warn"];
}

function formatMarketShare(value) {
  if (value == null) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("nb-NO", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }) + " %";
}

function formatFreq(value) {
  if (value == null) return "—";
  return (Number(value) * 100).toLocaleString("nb-NO", {
    maximumFractionDigits: 0,
  }) + " %";
}

async function loadAgreement() {
  const request = ++agreementRequest;
  const box = document.getElementById("agreement");
  box.innerHTML = '<div class="loading">Laster signaler …</div>';

  const response = await fetch(
    "/api/agreement?budget=" + encodeURIComponent(selectedBudget),
    { cache:"no-store" }
  );

  const data = await response.json();

  if (request !== agreementRequest) return;
  if (!activeRace(data.raceDayKey)) {
    box.textContent = "Ingen signaloversikt for en aktiv førstartomgang.";
    document.getElementById("agreement-status").textContent = "—";
    return;
  }
  document.getElementById("agreement-status").textContent =
    data.status === "READY" ? "alle kilder ferske" : "noen kilder mangler";

  if (!response.ok || !Array.isArray(data.legs)) {
    box.innerHTML =
      '<div class="error">Kunne ikke hente signalcheck.</div>';
    return;
  }

  box.innerHTML = data.legs.map(leg => {
    const core = Array.isArray(leg.core?.selections)
      ? leg.core.selections.map(h => h.startNumber).join(", ")
      : "—";

    const market = leg.market?.status === "READY" ? leg.market.leader : null;
    const stall = leg.stalltips?.status === "READY" ? leg.stalltips.leader : null;
    const [label, tone] = signalLabel(market && stall ? leg.classification : "INSUFFICIENT_EXTERNAL_DATA");

    const marketText = market
      ? "#" + market.startNumber + " " + (market.horseName ?? "") +
        " (" + formatMarketShare(market.share) + ")"
      : "—";

    const stallText = stall
      ? "#" + stall.startNumber + " " + (stall.horseName ?? "") +
        " (" + formatFreq(stall.selectionFrequency) + " valgt)"
      : "—";

    return (
      '<div class="signal-row">' +
        '<div class="signal-title">V75-' + leg.legNumber + '</div>' +
        '<div>' +
          '<div class="signal-main">Core: ' + core +
            '<span class="signal-badge ' + tone + '">' + escapeHtml(label) + '</span>' +
          '</div>' +
          '<div class="signal-meta">Market: ' + escapeHtml(marketText) + '</div>' +
          '<div class="signal-meta">Stalltips: ' + escapeHtml(stallText) + '</div>' +
        '</div>' +
      '</div>'
    );
  }).join("");
}

async function loadTicket() {
  const request = ++ticketRequest;
  const ticketBox = document.getElementById("ticket");
  for (const id of ["cost", "rows", "p5", "p6", "p7", "warning"]) {
    document.getElementById(id).textContent = "—";
  }
  ticketBox.innerHTML = '<div class="loading">Laster bong …</div>';

  const response = await fetch(
    "/api/ticket?budget=" + encodeURIComponent(selectedBudget),
    { cache:"no-store" }
  );

  const data = await response.json();

  if (request !== ticketRequest) return;
  if (!response.ok || !String(data.status ?? "").startsWith("READY") || !activeRace(data.raceDayKey)) {
    ticketBox.textContent = "Ingen tilgjengelig Core-kupong for en aktiv førstartomgang.";
    return;
  }

  document.getElementById("policy").textContent =
    (data.policy ?? "MAX_P7") + " • " +
    (data.status === "READY_CORE_ONLY" ? "Core only" : data.status);

  document.getElementById("cost").textContent =
    nok(data.actualCostNok);

  document.getElementById("rows").textContent =
    (data.rows ?? "—") + " rekker";

  document.getElementById("p5").textContent =
    pct(data.estimatedCoverage?.p5Plus);
  document.getElementById("p6").textContent =
    pct(data.estimatedCoverage?.p6Plus);
  document.getElementById("p7").textContent =
    pct(data.estimatedCoverage?.p7);

  const legs = Array.isArray(data.legs) ? data.legs : [];
  ticketBox.innerHTML = legs.map(leg => {
    const selections = Array.isArray(leg.selections) ? leg.selections : [];
    const numbers = selections.map(h => h.startNumber).join(", ");
    const names = selections
      .map(h => h.horseName)
      .filter(Boolean)
      .join(" • ");

    return (
      '<div class="leg">' +
        '<div class="leg-name">V75-' + leg.legNumber + '</div>' +
        '<div>' +
          '<div class="horse-list">' + (numbers || "—") + '</div>' +
          '<div class="horse-names">' + escapeHtml(names) + '</div>' +
        '</div>' +
        (leg.banker ? '<span class="banker">BANKER</span>' : '') +
      '</div>'
    );
  }).join("");

  document.getElementById("warning").textContent =
    data.warning ?? "";
}

function metric(label, value) {
  return '<div class="metric"><b>' + escapeHtml(value) + '</b><span>' + escapeHtml(label) + '</span></div>';
}

async function loadHistory() {
  const box = document.getElementById("history");
  if (!historyRequest) {
    box.textContent = "Laster oppgjør …";
    historyRequest = fetch("/api/settlements", { cache:"no-store" }).then(async response => {
      if (!response.ok) throw new Error("History unavailable");
      return (await response.json()).meetings;
    }).catch(error => { historyRequest = null; throw error; });
  }
  const meetings = await historyRequest;
  const variant = document.getElementById("history-variant").value;
  const items = meetings.flatMap(meeting => {
    const result = meeting.results.find(row => row.variant === variant && row.budgetNok === selectedBudget);
    return result ? [{ meeting, result }] : [];
  });
  if (!items.length) {
    box.textContent = "Ingen oppgjør for valgt budsjett og variant.";
    return;
  }
  const settled = items.filter(({ result }) => result.netNok !== null);
  const sum = key => settled.length ? settled.reduce((total, { result }) => total + Number(result[key]), 0) : null;
  box.innerHTML =
    '<p class="sub">' + settled.length + ' avstemte omganger ved ' + selectedBudget +
    ' kr budsjett. Historiske beløp.</p>' +
    '<div class="metrics">' + metric("Innsats", nok(sum("costNok"))) +
    metric("Utbetaling", nok(sum("grossNok"))) + metric("Netto", nok(sum("netNok"))) + '</div>' +
    items.map(({ meeting, result }) => {
      const raceDayKey = String(meeting.poolKey).split("#")[0];
      const url = "https://www.rikstoto.no/Resultater/" + encodeURIComponent(raceDayKey) + "?product=V75";
      return '<article class="history-item"><div class="row"><strong>' +
        escapeHtml(meeting.raceDate + " · " + raceDayKey.split("_")[0]) +
        '</strong><a href="' + url + '">Rikstoto ↗</a></div>' +
        '<div class="sub">' + escapeHtml(result.rows + " rader · " + result.coveredWinningLegs + " rette på beste rad") + '</div>' +
        (result.netNok === null ? '<p class="sub">Oppgjør krever kontroll.</p>' :
          '<div class="metrics">' + metric("Innsats", nok(result.costNok)) +
          metric("Utbetaling", nok(result.grossNok)) + metric("Netto", nok(result.netNok)) + '</div>') +
        '</article>';
    }).join("");
}

async function updateStatus() {
  try {
    await loadStatus();
  } catch {
    meetingStatus = null;
    document.getElementById("meeting-note").textContent = "Kunne ikke hente fersk status.";
  }
  if (activeView !== "history") await refreshView();
}

renderBudgetButtons();
updateStatus();
setInterval(updateStatus, 60000);
</script>
</body>
</html>`;

const server = Bun.serve({
  port: Number(Bun.env.PORT ?? 3000),

  async fetch(req) {
    const url = new URL(req.url);

    if (req.method !== "GET") {
      return new Response("Method Not Allowed", { status:405 });
    }

    if (url.pathname === "/health") {
      return json({
        status:"ok",
        service:"v75-ui",
        decisionApiConfigured:Boolean(decisionApi()),
      });
    }

    if (url.pathname === "/api/settlements") {
      return proxy("/api/v1/settlements");
    }

    if (url.pathname === "/api/status") {
      return proxy("/api/v1/status");
    }

    if (url.pathname === "/api/frontier") {
      return proxy("/api/v1/frontier");
    }

    if (url.pathname === "/api/agreement") {
      const budget = url.searchParams.get("budget") ?? "400";
      return proxy(
        "/api/v1/agreement?budget=" +
        encodeURIComponent(budget),
      );
    }

    if (url.pathname === "/api/blend") {
      const budget = url.searchParams.get("budget") ?? "400";
      const core = url.searchParams.get("core") ?? "40";
      const market = url.searchParams.get("market") ?? "40";
      const stall = url.searchParams.get("stall") ?? "20";

      return proxy(
        "/api/v1/blend?budget=" +
        encodeURIComponent(budget) +
        "&core=" + encodeURIComponent(core) +
        "&market=" + encodeURIComponent(market) +
        "&stall=" + encodeURIComponent(stall),
      );
    }

    if (url.pathname === "/api/ticket") {
      const budget = url.searchParams.get("budget") ?? "400";
      return proxy(
        "/api/v1/ticket?budget=" +
        encodeURIComponent(budget),
      );
    }

    return new Response(html, {
      headers: {
        "content-type":"text/html; charset=utf-8",
        "cache-control":"no-store",
      },
    });
  },
});

console.log(`v75-ui listening on port ${server.port}`);
