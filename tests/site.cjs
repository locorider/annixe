"use strict";

const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const base = new URL(process.env.SITE_URL || "http://127.0.0.1:18622/");
if (!base.pathname.endsWith("/")) base.pathname += "/";
const widths = [320, 360, 375, 390, 410, 411, 450, 535, 536, 600, 680, 760, 761, 768, 900, 960, 961, 1000, 1150, 1151, 1280, 1440, 1680];
const allowed = new Set(["", "index.html", "mark.svg", "elevation.svg", "window.svg", "site.css", "demo.js"]
  .map(path => new URL(path, base).href));
let axe;
try {
  axe = require("axe-core");
} catch (error) {
  if (process.env.SITE_AXE === "1" || error.code !== "MODULE_NOT_FOUND") throw error;
}

async function accessibility(page, scenario) {
  if (!axe) return;
  if (!await page.evaluate(() => typeof window.axe === "object")) await page.evaluate(axe.source);
  const findings = await page.evaluate(async () => {
    const report = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }
    });
    return report.violations.map(v => ({
      rule: v.id, nodes: v.nodes.map(n => [n.target.join(" "), n.failureSummary])
    }));
  });
  assert.deepEqual(findings, [], scenario + " accessibility: " + JSON.stringify(findings));
}

async function checkLayout(page, width, mode) {
  const failures = await page.evaluate(() => {
    const errors = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) errors.push("Page overflow");
    for (const element of document.querySelectorAll("button,select,.apartment span,.apartment strong,.apartment b,.step,.unit-label")) {
      const r = element.getBoundingClientRect();
      if (r.width === 0) continue;
      const tile = element.closest(".apartment");
      const box = tile?.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1 ||
          element.scrollWidth > element.clientWidth + 2 ||
          (box && (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1))) {
        errors.push([element.tagName, element.textContent.trim().replace(/\s+/g, " ").slice(0, 45)]);
      }
    }
    return errors;
  });
  assert.deepEqual(failures, [], width + " " + mode + " layout: " + JSON.stringify(failures));
}

async function verify(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 },
    reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
  page.on("response", response => { if (response.status() >= 400) errors.push(response.url()); });
  let loaded = false;
  const cache = new Map();
  await page.route("**/*", route => {
    const request = route.request();
    if (request.method() === "GET" && allowed.has(request.url())) {
      if (cache.has(request.url())) return route.fulfill({ response: cache.get(request.url()) });
      if (!loaded) return route.fetch({ maxRedirects: 0 }).then(response => {
        cache.set(request.url(), response);
        return route.fulfill({ response });
      });
    }
    errors.push("Unexpected request " + request.method() + " " + request.url());
    return route.abort();
  });
  const response = await page.goto(base.href, { waitUntil: "load" });
  assert.equal(response?.status(), 200);
  loaded = true;
  assert.match(await page.title(), /Annixe/);
  const button = name => page.getByRole("button", { name, exact: true });
  const units = page.getByRole("group", { name: "Apartments" }).getByRole("button");
  assert.equal(await units.count(), 7);
  assert.match(await page.getByRole("status").innerText(), /Lina Feld/);
  for (const link of await page.locator("a[href^='#']").all()) {
    const target = await link.getAttribute("href");
    assert.equal(await page.locator(target).count(), 1);
  }
  const owner = /^([a-z0-9-]+)\.github\.io$/.exec(base.hostname)?.[1];
  for (const path of ["/blob/main/LICENSE", "/issues/new?template=commercial.yml"]) {
    const link = page.locator(`footer a[data-project="${path}"]`);
    assert.equal(await link.getAttribute("href"), owner ? `https://github.com/${owner}/annixe${path}` : "#licensing");
  }
  await accessibility(page, "desktop");
  await page.getByRole("link", { name: "Trace the CHF 60 rent difference" }).click();
  assert.match(await page.locator("#comparison").innerText(), /Difference to verify/);
  await button("Payment").click();
  assert.match(await page.locator("#comparison").innerText(), /CHF 260/);
  await page.getByRole("link", { name: "Set up a payment review" }).click();
  assert.equal(await page.getByLabel("Find units with").inputValue(), "overdue");
  await button("Cleaning contract").click();
  await page.getByRole("link", { name: "How service contracts work" }).click();
  assert.equal(await page.locator("#services").getAttribute("open"), "");
  await button("Rent roll").click();
  for (const mode of ["Occupancy", "Net rent", "Lease ends"]) {
    await button(mode).click();
    assert.equal(await button(mode).getAttribute("aria-pressed"), "true");
    if (mode === "Net rent") assert.equal(await page.locator(".rent-bar").count(), 7);
    if (mode === "Lease ends") assert.equal(await page.locator(".ending").count(), 1);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 880 });
      await checkLayout(page, width, mode);
    }
  }

  await page.setViewportSize({ width: 390, height: 820 });
  await button("Occupancy").click();
  for (const [label, count] of [["Rented 5", 5], ["Vacant 1", 1], ["Unknown 1", 1], ["All units 7", 7]]) {
    await button(label).click();
    assert.equal(await page.locator(".apartment:enabled").count(), count);
    assert.equal(await page.locator(".apartment:enabled[aria-pressed=true]").count(), 1);
  }
  for (const unit of await units.all()) {
    const code = (await unit.getAttribute("aria-label")).split(",")[0];
    await unit.click();
    assert((await page.getByRole("status").innerText()).includes(code));
  }
  await button("Vacant 1").focus();
  await page.keyboard.press("Space");
  assert.match(await page.getByRole("status").innerText(), /Available to rent/);
  await page.getByRole("link", { name: "Try a workflow" }).click();
  const condition = page.getByLabel("Find units with");
  const scope = page.getByLabel("Limit by occupancy");
  const action = page.getByLabel("Choose an action");
  const preview = button("Preview workflow");
  const run = button("Run simulation");
  const report = page.locator("#results");
  assert.equal(await condition.inputValue(), "vacant");
  await preview.click();
  assert.match(await report.innerText(), /D-01/);
  await accessibility(page, "mobile preview");
  await scope.selectOption("rented");
  assert(await report.isHidden());
  await preview.click();
  assert.match(await report.innerText(), /No matching units/);
  assert.equal(await run.count(), 0);
  await scope.selectOption("all");
  await condition.selectOption("ending");
  const days = page.getByLabel("Within");
  await days.fill("29");
  await preview.click();
  assert.match(await report.innerText(), /No matching units/);
  await days.fill("0");
  await preview.click();
  assert(await report.isHidden());
  await days.fill("30");
  for (const [key, unit] of Object.entries({
    ending: "A-02", vacant: "D-01", unknown: "C-01", overdue: "A-02", repair: "A-02", difference: "A-02", missing: "B-01"
  })) {
    await condition.selectOption(key);
    for (const [result, excerpt] of [["follow", "("], ["brief", "Sample brief"], ["send", "Example message"], ["ai", "Example request"]]) {
      await action.selectOption(result);
      await preview.click();
      const text = await report.innerText();
      assert(text.includes(unit) && text.includes(excerpt), key + " " + result);
      if (key === "missing") assert(text.includes("C-02"));
      if (result === "ai" || result === "send") {
        const message = JSON.parse(await report.locator("pre").innerText());
        assert.deepEqual(message.units, key === "missing" ? ["B-01", "C-02"] : [unit]);
        assert.equal(message.purpose, result === "ai" ? "checklist" : "review");
        assert(!text.includes("Lina Feld"));
      }
      await run.click();
      assert.match(await report.innerText(), /Simulation complete/);
      assert.equal(await run.count(), 0);
    }
  }
  await page.setViewportSize({ width: 320, height: 760 });
  for (const panel of await page.locator("details").all()) {
    if (await panel.getAttribute("open") === null) await panel.locator("summary").click();
  }
  await checkLayout(page, 320, "expanded answers");
  await accessibility(page, "narrow mobile results");
  assert.deepEqual(errors, []);
  console.log("Public demo passed: 7 units, 4 filters, 3 views, " + widths.length +
    " widths, 28 workflow combinations, empty results, validation, keyboard and network checks." +
    (axe ? " Three axe scans passed." : " axe-core not installed, automated accessibility scans skipped."));
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.HOUSEFILE_CHROME_CHANNEL });
  try {
    await verify(browser);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
