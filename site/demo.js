"use strict";

const owner = /^([a-z0-9-]+)\.github\.io$/.exec(location.hostname)?.[1];
const configured = document.querySelector('meta[name="annixe-project"]')?.content || "";
const project = owner ? `https://github.com/${owner}/annixe` :
  /^https:\/\/github\.com\/[a-z0-9-]+\/annixe$/i.test(configured) ? configured : "";
for (const link of document.querySelectorAll("[data-project]")) {
  if (project) link.href = project + link.dataset.project;
  else if (link.hash === "#licensing") {
    link.addEventListener("click", () => { document.getElementById("licensing").open = true; });
  }
}

const units = [
  { code: "D-01", level: 3, area: 123, rent: 3450, status: "vacant", vacantDays: 16 },
  { code: "C-01", level: 2, area: 94, rent: 2680, status: "unknown" },
  { code: "C-02", level: 2, area: 96.5, rent: 2840, status: "rented", tenant: "Sofia Bär", missing: "Rent adjustment" },
  { code: "B-01", level: 1, area: 89, rent: 2420, status: "rented", tenant: "Elif Moor", missing: "Deposit record" },
  { code: "B-02", level: 1, area: 80, rent: 2350, status: "rented", tenant: "Nils Wengi" },
  { code: "A-01", level: 0, area: 72, rent: 2100, status: "rented", tenant: "Noémie Vollen" },
  { code: "A-02", level: 0, area: 65.5, rent: 1960, status: "rented", tenant: "Lina Feld",
    daysLeft: 30, repair: "Kitchen tap dripping", balance: 260, adjustment: 2020 }
];

const get = id => document.getElementById(id);
const menu = get("menu");
const expanded = () => menu.getAttribute("aria-expanded") === "true";
menu.addEventListener("click", event => {
  menu.setAttribute("aria-expanded", String(!expanded()));
  if (expanded() && event.detail === 0) get("sections").querySelector("a").focus();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && expanded()) {
    menu.setAttribute("aria-expanded", "false");
    menu.focus();
  }
});
document.addEventListener("click", event => {
  if (!menu.contains(event.target)) menu.setAttribute("aria-expanded", "false");
});
document.addEventListener("focusin", event => {
  if (event.target !== menu && !get("sections").contains(event.target)) menu.setAttribute("aria-expanded", "false");
});
const statusName = { rented: "Rented", vacant: "Vacant", unknown: "Unknown" };
const chf = n => "CHF " + n.toLocaleString("de-CH");
const resident = unit => unit.tenant || (unit.status === "vacant" ? "Vacant" : "Unconfirmed");
const floor = unit => unit.level === 0 ? "Ground floor" : "Floor " + unit.level;
const leaseEnd = unit => unit.daysLeft ? `In ${unit.daysLeft} days` : "Open-ended";
const highestRent = Math.max(...units.map(unit => unit.rent));
let selected = units.find(unit => unit.daysLeft);
let view = "occupancy";
let filter = "all";

const apartments = units.map(unit => {
  const button = document.createElement("button");
  button.className = "apartment " + unit.status;
  button.addEventListener("click", () => {
    selected = unit;
    draw();
  });
  get("units").append(button);
  return button;
});

function draw() {
  units.forEach((unit, index) => {
    const button = apartments[index];
    const price = chf(unit.rent);
    const label = resident(unit);
    const rent = unit.status === "vacant" ? price + " asking" : price;
    const lease = unit.tenant ? leaseEnd(unit) : statusName[unit.status];
    const [title, subtitle] = {
      occupancy: [label, rent],
      rent: [price, unit.tenant || (unit.status === "vacant" ? "Asking rent" : "Rent roll")],
      end: [lease, unit.tenant || (unit.status === "vacant" ? "No lease" : "Check lease")]
    }[view];
    button.setAttribute("aria-pressed", String(unit === selected));
    button.classList.toggle("ending", view === "end" && unit.daysLeft <= 90);
    button.disabled = filter !== "all" && unit.status !== filter;
    button.setAttribute("aria-label", [unit.code, floor(unit), title, subtitle].join(", "));
    const bar = view === "rent" ? `<svg class="rent-bar" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
      <rect width="${100 * unit.rent / highestRent}" height="1"/></svg>` : "";
    button.innerHTML = `<span><strong class="code">${unit.code}</strong>
      <b>${title}</b><strong class="amount">${subtitle}</strong></span>${bar}`;
  });

  const { code, tenant, rent, status, area, vacantDays } = selected;
  const info = status === "vacant" ? ["Asking rent", "Vacant for", vacantDays + " days"] :
    status === "unknown" ? ["Rent on roll", "Lease ends", "Unknown"] :
    ["Rent on roll", "Lease ends", leaseEnd(selected)];
  const link = get("try-workflow");
  link.href = selected.adjustment ? "#checks" : "#workflow";
  link.querySelector("span").textContent = selected.adjustment ?
    `Trace the ${chf(selected.adjustment - rent)} rent difference` :
    selected.missing ? "Check missing documents" : "Try a workflow";
  get("detail").innerHTML = `
    <div class="unit-label"><b>${code}</b> · ${floor(selected)}
      <span class="${status}">${statusName[status]}</span>
    </div>
    <h3>${tenant || (status === "vacant" ? "Available to rent" : "Verify occupancy")}</h3>
    <dl>
      <div><dt>${info[0]}</dt><dd>${chf(rent)}</dd></div>
      <div><dt>Floor area</dt><dd>${area} m²</dd></div>
      <div><dt>${info[1]}</dt><dd>${info[2]}</dd></div>
    </dl>`;
}

function group(id, onChange) {
  const buttons = get(id).querySelectorAll("button");
  buttons.forEach(button => button.addEventListener("click", () => {
    buttons.forEach(other => other.setAttribute("aria-pressed", String(other === button)));
    onChange(button.value);
  }));
}

group("views", mode => { view = mode; draw(); });
group("filters", value => {
  filter = value;
  if (filter !== "all" && selected.status !== filter) {
    selected = units.find(unit => unit.status === filter);
  }
  draw();
});
draw();

const cases = {
  difference: {
    description: "A-02’s rent adjustment is CHF 60 above the rent roll. Check the effective date before changing the rent.",
    rows: [["Rent adjustment", 2020], ["Monthly rent on roll", 1960], ["Difference to verify", 60]],
    action: "Set up a rent check"
  },
  overdue: {
    description: "A-02 still owes CHF 260 after a partial payment. The CHF 60 difference in the paperwork needs a separate check.",
    rows: [["Recorded charge", 1960], ["Payment received", 1700], ["Unpaid balance", 260]],
    action: "Set up a payment review"
  },
  cleaning: {
    description: "The stairwell cleaning invoice exceeds the cost of two visits. Check the supplier’s email against the contract and visit log.",
    rows: [["Invoice attachment", 420], ["Two visits at CHF 180", 360], ["Extra cost to verify", 60]],
    action: "How service contracts work"
  }
};
function compare(key) {
  const record = cases[key];
  get("explanation").textContent = record.description;
  get("comparison").innerHTML = record.rows.map(([label, amount]) =>
    `<div><dt>${label}</dt><dd>${chf(amount)}</dd></div>`).join("");
  const next = get("next-check");
  next.querySelector("span").textContent = record.action;
  next.href = key === "cleaning" ? "#services" : "#workflow";
  next.onclick = () => {
    if (key === "cleaning") get("services").open = true;
    else suggest(key);
  };
}
group("cases", compare);
compare("difference");

const conditions = {
  ending: {
    match: unit => unit.daysLeft <= get("days").valueAsNumber,
    reason: unit => `Lease ends in ${unit.daysLeft} days`,
    task: "Plan the handover"
  },
  vacant: {
    match: unit => unit.status === "vacant",
    reason: unit => `Vacant for ${unit.vacantDays} days`,
    task: "Check the listing"
  },
  unknown: {
    match: unit => unit.status === "unknown",
    reason: () => "Unconfirmed occupancy",
    task: "Verify the tenant record"
  },
  overdue: {
    match: unit => unit.balance > 0,
    reason: unit => `${chf(unit.balance)} overdue`,
    task: "Reconcile the payment"
  },
  repair: {
    match: unit => Boolean(unit.repair),
    reason: unit => unit.repair,
    task: "Review the contractor’s quote"
  },
  difference: {
    match: unit => unit.adjustment && unit.adjustment !== unit.rent,
    reason: unit => `Rent adjustment of ${chf(unit.adjustment)} differs from the ${chf(unit.rent)} on the roll`,
    task: "Check the rent adjustment"
  },
  missing: {
    match: unit => Boolean(unit.missing),
    reason: unit => `${unit.missing} missing`,
    task: "Request the document"
  }
};

const form = get("rules");
const results = get("results");

function resetPreview() {
  results.hidden = true;
  results.replaceChildren();
  get("window").hidden = get("days").disabled = get("trigger").value !== "ending";
}

function preview(confirmed) {
  const condition = conditions[get("trigger").value];
  const scope = get("scope-select").value;
  const action = get("action").value;
  const matches = units.filter(unit => (scope === "all" || scope === unit.status) && condition.match(unit));
  const n = matches.length;
  const count = n === 1 ? "1 matching unit" : n + " matching units";
  const heading = confirmed ? "Simulation complete" : n ? "Preview · " + count : "No matching units";
  results.innerHTML = `<h3>${heading}</h3>`;
  results.hidden = false;

  const append = (tag, content) => {
    const node = document.createElement(tag);
    node.textContent = content;
    results.append(node);
    return node;
  };
  if (n === 0) {
    append("p", "Try a different condition or choose All units. No action would run.");
  } else {
    if (action === "send" || action === "ai") {
      const ai = action === "ai";
      const rule = ({ ending: "lease_end", vacant: "vacancy", difference: "mismatch" })[get("trigger").value] || get("trigger").value;
      append("p", ai ? "Example request to an AI provider. No model is contacted." :
        "Example message for the connected system. Nothing is sent.");
      const data = { rule, scope, days: rule === "lease_end" ? get("days").valueAsNumber : 0,
        as_of: new Date().toISOString().slice(0, 10), units: matches.map(unit => unit.code).sort(),
        purpose: ai ? "checklist" : "review" };
      append("pre", JSON.stringify(data, null, 2));
      if (confirmed && ai) append("p", `Sample checklist · Review ${data.units.join(", ")}. ${condition.task}. Record the outcome for each unit.`);
    } else {
      if (action === "brief") append("p", "Sample brief · Written example, no AI call");
      matches.forEach(unit => {
        const reason = condition.reason(unit);
        const line = action === "brief" ?
          `${unit.code} · ${reason}. ${condition.task} with the property manager.` :
          `${unit.code} · ${condition.task} (${reason})`;
        append("p", line);
      });
    }
    if (confirmed) {
      append("p", "The test ran in this tab. No records changed.");
    } else {
      const run = append("button", "Run simulation");
      run.type = "button";
      run.className = "primary";
      run.addEventListener("click", () => preview(true));
    }
  }
  results.focus({ preventScroll: true });
  results.scrollIntoView({ block: "nearest" });
}
function suggest(key) {
  form.reset();
  get("trigger").value = key;
  resetPreview();
}
get("try-workflow").addEventListener("click", () => {
  if (selected.adjustment) get("cases").querySelector('[value="difference"]').click();
  else suggest(selected.missing ? "missing" : selected.tenant ? "ending" : selected.status);
});
form.addEventListener("input", resetPreview);
form.addEventListener("change", resetPreview);
form.addEventListener("submit", event => {
  event.preventDefault();
  preview(false);
});
resetPreview();

const transfers = {
  banana: ["Banana Accounting", "Transactions TXT", "Tab-separated rows with debit and credit accounts."],
  sap: ["SAP Business One", "Service Layer JSON", "Review the two journal lines and account codes before passing the request to your API integration."],
  bexio: ["bexio", "Manual entry JSON", "Check the account and currency IDs before passing the request to your API integration."],
  cashctrl: ["CashCtrl", "Form-encoded data", "Review the journal request body before submitting it through the API."],
  custom: ["Custom CSV staging", "PSIpenta, Abacus or proALPHA", "Map accounts and columns for your installation. Your ERP team must validate the staging file. No certified import is included."]
};
for (const [id, [name]] of Object.entries(transfers)) {
  get("accounting-tool").add(new Option(name, id));
}
function transfer() {
  const [, format, hint] = transfers[get("accounting-tool").value];
  get("transfer").innerHTML = `<strong>${format}</strong><p>${hint}</p>
    <small>Format preview only. No live sync or automatic posting.</small>`;
}
get("accounting-tool").addEventListener("change", transfer);
transfer();

const today = new Date();
const dates = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i + 1, 1)));
const month = date => date.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const amount = cents => (cents / 100).toLocaleString("de-CH", {
  minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2
});
const start = get("start-month");
const currentRent = units.filter(u => u.status === "rented").reduce((sum, u) => sum + u.rent * 100, 0);
const additionalRent = units.find(u => u.code === "D-01").rent * 100;
dates.forEach((date, i) => start.add(new Option(month(date), String(i + 1))));
let series = [];

function readHundredths(id, max) {
  const field = get(id);
  const raw = field.value.trim().replace(",", ".");
  const [whole, fraction = ""] = raw.split(".");
  const n = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  const valid = /^\d+(\.\d{1,2})?$/.test(raw) && n <= max;
  field.setAttribute("aria-invalid", String(!valid));
  get(field.getAttribute("aria-describedby")).hidden = valid;
  return valid ? n : null;
}

function drawCash() {
  if (!series.length) return;
  const chart = get("chart");
  const width = chart.clientWidth;
  if (width <= 0) return;
  const vacant = series.map(row => row.vacant);
  const closing = series.map(row => row.closing);
  const values = [0, ...vacant, ...closing];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = high - low || 10000;
  const unit = 10 ** Math.floor(Math.log10(range / 4));
  const tick = [1, 2, 2.5, 5, 10].find(n => 4 * n * unit >= range) * unit;
  const bottom = Math.floor(low / tick) * tick;
  const top = high === low ? bottom + 4 * tick : Math.ceil(high / tick) * tick;
  const left = width < 400 ? 54 : 63;
  const right = width - 14;
  const step = (right - left) / 12;
  const x = i => left + step * i;
  const y = n => 14 + 186 * (top - n) / (top - bottom);
  const path = data => data.map((n, i) => `L${x(i + 1)} ${y(n)}`).join(" ");
  const origin = `M${x(0)} ${y(0)}`;
  let grid = "";
  for (let i = 0; i <= Math.round((top - bottom) / tick); i++) {
    const n = bottom + i * tick;
    const label = Math.abs(n) >= 100000 ? +(n / 100000).toFixed(2) + "k" : amount(Math.round(n));
    grid += `<text x="${left - 9}" y="${y(n) + 4}" text-anchor="end">${label}</text>
      <path d="M${left} ${y(n)}H${right}" stroke="${n === 0 ? "#7391b6" : "#d5e1f2"}"/>`;
  }
  const dateTicks = width < 360 ? [1, 6, 12] : width < 550 ? [1, 4, 8, 12] : [1, 3, 6, 9, 12];
  const labels = dateTicks.map(i =>
    `<text x="${x(i)}" y="222" text-anchor="middle">${month(dates[i-1]).split(" ")[0]}</text>`).join("");
  const points = closing.map((n,i) => `<circle cx="${x(i+1)}" cy="${y(n)}" r="3.4"/>`).join("");
  chart.setAttribute("viewBox", `0 0 ${width} 230`);
  chart.innerHTML = `
    <defs><linearGradient id="tint" x2="0" y2="1">
      <stop stop-color="#739ff2" stop-opacity=".36"/>
      <stop offset="1" stop-color="#739ff2" stop-opacity=".03"/>
    </linearGradient></defs>
    ${grid}${labels}
    <path d="${origin} ${path(closing)}L${right} ${y(0)}Z" fill="url(#tint)"/>
    ${closing[11] !== vacant[11] ?
      `<path d="${origin} ${path(vacant)}" stroke="#526b8d" stroke-width="2" stroke-dasharray="5 5"/>` : ""}
    <path d="${origin} ${path(closing)}" stroke="#1e53c6" stroke-width="2.6"/>
    <g fill="white" stroke="#1e53c6" stroke-width="2">${points}</g>`;
}

function forecast() {
  const costs = readHundredths("costs", 9999999);
  const loss = readHundredths("loss", 10000);
  const fill = Number(start.value);
  const invalid = costs === null || loss === null;
  get("graph").hidden = get("monthly").hidden = invalid;
  get("period").textContent = `12-month net cash flow · ${month(dates[0])} – ${month(dates[11])}`;
  series = [];
  if (invalid) {
    get("net").textContent = "—";
    get("change").textContent = "Check the highlighted amounts to update the forecast.";
    get("months").replaceChildren();
    return;
  }
  const collected = gross => gross - Math.floor((gross * loss + 5000) / 10000);
  const base = collected(currentRent) - costs;
  let closing = 0;
  series = dates.map((date, i) => {
    const rent = collected(currentRent + (fill && i + 1 >= fill ? additionalRent : 0));
    const net = rent - costs;
    closing += net;
    return { date, rent, net, closing, vacant: base * (i + 1) };
  });
  const difference = closing - base * 12;
  const warning = series.find(row => row.closing < 0);
  get("net").textContent = "CHF " + amount(closing);
  get("scenario-label").textContent = fill ? "With new lease" : "D-01 stays vacant";
  get("baseline-label").hidden = !difference;
  const change = difference ? `CHF ${amount(difference)} more than if D-01 stays vacant.` :
    fill ? "Rent loss offsets all new rent." : "D-01 stays vacant for all 12 months.";
  get("change").textContent = change + (warning ? ` First shortfall in ${month(warning.date)}.` : "");
  get("months").innerHTML = series.map(row => `<tr><th scope="row">${month(row.date)}</th>
    <td>${amount(row.rent)}</td><td>${amount(row.net)}</td><td>${amount(row.closing)}</td></tr>`).join("");
  drawCash();
}

function defaults() {
  start.value = "4";
  get("costs").value = get("costs").defaultValue;
  get("loss").value = get("loss").defaultValue;
  forecast();
}
get("reset-forecast").addEventListener("click", defaults);
start.addEventListener("change", forecast);
get("costs").addEventListener("input", forecast);
get("loss").addEventListener("input", forecast);
new ResizeObserver(drawCash).observe(get("chart"));
defaults();
