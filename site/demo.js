"use strict";

const owner = /^([a-z0-9-]+)\.github\.io$/.exec(location.hostname)?.[1];
for (const link of document.querySelectorAll("[data-project]")) {
  if (owner) link.href = `https://github.com/${owner}/annixe${link.dataset.project}`;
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
    description: "A-02’s rent adjustment lists CHF 60 more than the manager’s rent roll. Check the effective date before changing the rent.",
    rows: [["Rent adjustment", 2020], ["Monthly rent on roll", 1960], ["Difference to verify", 60]],
    action: "Set up a rent check"
  },
  overdue: {
    description: "A partial payment left CHF 260 unpaid on A-02’s recorded charge. That balance is separate from the CHF 60 difference in the paperwork.",
    rows: [["Recorded charge", 1960], ["Payment received", 1700], ["Unpaid balance", 260]],
    action: "Set up a payment review"
  },
  cleaning: {
    description: "The supplier’s email includes an invoice for stairwell cleaning. Compare it with the service contract and visit log before approving the extra cost.",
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
