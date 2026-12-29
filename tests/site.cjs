"use strict";

const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("playwright");

const base = new URL(process.env.SITE_URL || "http://127.0.0.1:18622/");
if (!base.pathname.endsWith("/")) base.pathname += "/";
const widths = [280, 300, 315, 316, 320, 360, 375, 390, 410, 411, 450, 535, 536,
  600, 680, 760, 761, 768, 900, 960, 961, 1000, 1150, 1151, 1280, 1440, 1680, 1920, 2560, 3840];
const orientations = [[320, 568], [375, 667], [390, 844], [768, 1024], [820, 1180], [1024, 1366]];
const canonical = "https://annixe.pages.dev/";
const locales = ["en", "de", "fr", "it"];
const allowed = new Set(["", "index.html", "mark.svg", "elevation.svg", "window.svg", "site.css", "demo.js", "de/", "fr/", "it/"]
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
    const checks = "button,select,.apartment span,.apartment strong,.apartment b,.step,.unit-label,table,td,th,#projection,#net,#transfer,summary,.source,.assumptions label,.chart-key,.languages,.guide .primary,h1,h2";
    for (const element of document.querySelectorAll(checks)) {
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

async function checkForecast(page) {
  const cost = page.getByLabel("Monthly costs (CHF)");
  const loss = page.getByLabel("Rent loss (%)");
  const start = page.getByLabel("D-01 lease starts");
  const report = page.locator("#monthly");
  const rows = page.locator("#months tr");
  const net = async () => (await page.locator("#net").innerText()).replace(/[^0-9.-]/g, "");
  assert.equal(await net(), "124468.20");
  assert.equal(await start.inputValue(), "4");
  assert.equal(await page.locator("#chart circle").count(), 12);
  assert.equal(await rows.count(), 12);
  await report.locator("summary").focus();
  await page.keyboard.press("Enter");
  assert(await rows.first().isVisible());
  assert.match(await rows.first().innerText(), /7['’]836.60/);
  assert.match(await rows.nth(3).innerText(), /11['’]217.60/);
  await cost.fill("0");
  await loss.fill("0");
  await start.selectOption("0");
  assert.equal(await net(), "140040");
  assert(await page.locator("#baseline-label").isHidden());
  for (let i = 1; i <= 12; i++) {
    await start.selectOption(String(i));
    assert.equal(await net(), String(140040 + 3450 * (13 - i)));
  }
  await start.selectOption("1");
  await loss.fill("5,25");
  await cost.fill("3000.01");
  assert.equal(await net(), "135914.28");
  await loss.fill("100");
  assert.equal(await net(), "-36000.12");
  assert.match(await page.locator("#change").innerText(), /First shortfall/);
  await cost.fill("0");
  assert.equal(await net(), "0");
  assert.doesNotMatch(await page.locator("#chart").innerHTML(), /NaN|Infinity/);
  for (const [field, invalid] of [[cost,"-1"], [cost,"100000"], [cost,"1e3"], [loss,"100.01"], [loss,""], [loss,"1.999"]]) {
    await field.fill(invalid);
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    assert(await report.isHidden());
    assert(await page.locator("#chart").isHidden());
    assert.equal(await rows.count(), 0);
    await field.fill("0");
  }
  await page.getByRole("button", { name: "Reset example" }).click();
  assert.equal(await net(), "124468.20");
  assert.equal(await rows.count(), 12);
  assert(await page.locator("#chart").isVisible());
  const transfer = page.getByLabel("Accounting software");
  for (const [id, format] of [["sap", "Service Layer JSON"], ["bexio", "Manual entry JSON"],
    ["cashctrl", "Form-encoded data"], ["custom", "PSIpenta, Abacus or proALPHA"], ["banana", "Transactions TXT"]]) {
    await transfer.selectOption(id);
    assert((await page.locator("#transfer").innerText()).includes(format));
  }
}

async function menuAndLanguage(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole("button", { name: "Menu" });
  await menu.focus();
  await page.keyboard.press("Enter");
  assert.equal(await menu.getAttribute("aria-expanded"), "true");
  assert.equal(await page.evaluate(() => document.activeElement.hash), "#building");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.activeElement.id), "menu");
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  await menu.click();
  await page.getByRole("link", { name: "Forecast", exact: true }).click();
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  assert.equal(new URL(page.url()).hash, "#forecast");
  for (const locale of ["de", "fr", "it"]) {
    const link = page.locator(`nav.languages a[lang="${locale}"]`);
    assert(await link.isVisible());
    assert.equal(await link.getAttribute("href"), locale + "/");
    assert.equal(await link.getAttribute("hreflang"), locale + "-CH");
  }
}

function languageUrl(lang) {
  return lang === "en" ? canonical : canonical + lang + "/";
}

async function checkLanguage(page, lang) {
  assert.equal(await page.locator("html").getAttribute("lang"), lang + "-CH");
  assert.equal(await page.locator("link[rel='canonical']").getAttribute("href"), languageUrl(lang));
  assert.equal(await page.locator("meta[property='og:url']").getAttribute("content"), languageUrl(lang));
  assert.equal(await page.locator("meta[property='og:title']").getAttribute("content"), await page.title());
  const description = await page.locator("meta[name='description']").getAttribute("content");
  assert(description && description.length >= 70 && description.length <= 185);
  assert.equal(await page.locator("h1").count(), 1);
  for (const code of locales) {
    const alternate = page.locator(`link[rel=alternate][hreflang="${code}-CH"]`);
    assert.equal(await alternate.getAttribute("href"), languageUrl(code));
  }
  assert.equal(await page.locator('link[hreflang="x-default"]').getAttribute("href"), canonical);
}

async function checkIndex(page) {
  const read = async path => {
    const response = await page.request.get(new URL(path, base).href, { maxRedirects: 0 });
    assert.equal(response.status(), 200, path);
    return response.text();
  };
  const robots = await read("robots.txt");
  assert(robots.includes("Sitemap: " + canonical + "sitemap.xml"));
  const entries = await page.evaluate(raw => {
    const xml = new DOMParser().parseFromString(raw, "application/xml");
    return Array.from(xml.getElementsByTagName("url"), url => ({
      page: url.getElementsByTagName("loc")[0].textContent,
      links: Object.fromEntries(Array.from(url.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "link"),
        link => [link.getAttribute("hreflang"), link.getAttribute("href")]))
    }));
  }, await read("sitemap.xml"));
  assert.deepEqual(entries.map(item => item.page), locales.map(languageUrl));
  for (const item of entries) {
    assert.equal(item.links["x-default"], canonical);
    for (const code of locales) assert.equal(item.links[code + "-CH"], languageUrl(code));
  }
}

async function verify(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 },
    reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(7500);
  page.setDefaultNavigationTimeout(25000);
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
  // WebKit can start CSS background requests after the document load event.
  await page.evaluate(async () => {
    await Promise.all(["mark.svg", "elevation.svg", "window.svg"].map(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
    }));
  });
  loaded = true;
  assert.match(await page.title(), /Annixe/);
  await checkLanguage(page, "en");
  await checkIndex(page);
  const button = name => page.getByRole("button", { name, exact: true });
  const units = page.getByRole("group", { name: "Apartments" }).getByRole("button");
  assert.equal(await units.count(), 7);
  assert.match(await page.getByRole("status").innerText(), /Lina Feld/);
  for (const link of await page.locator("a[href^='#']").all()) {
    const target = await link.getAttribute("href");
    assert.equal(await page.locator(target).count(), 1);
  }
  const owner = /^([a-z0-9-]+)\.github\.io$/.exec(base.hostname)?.[1];
  const project = owner ? `https://github.com/${owner}/annixe` :
    await page.locator("head").evaluate(head => head.querySelector('meta[name="annixe-project"]')?.content);
  if (project) assert.match(project, /^https:\/\/github\.com\/[a-z0-9-]+\/annixe$/i);
  for (const path of ["/blob/main/LICENSE", "/issues/new?template=commercial.yml"]) {
    const link = page.locator(`footer a[data-project="${path}"]`);
    assert.equal(await link.getAttribute("href"), project ? project + path : "#licensing");
  }
  await accessibility(page, "desktop");
  await checkForecast(page);
  await menuAndLanguage(page);
  for (const [short, long] of orientations) {
    await page.setViewportSize({ width: short, height: long });
    await checkLayout(page, short, "portrait");
    await page.setViewportSize({ width: long, height: short });
    await checkLayout(page, long, "landscape");
  }
  for (const zoom of [2, 4]) {
    const width = 1280 / zoom;
    const enlarged = await browser.newPage({ viewport: { width, height: 960 / zoom },
      deviceScaleFactor: zoom, reducedMotion: "reduce", serviceWorkers: "block" });
    await enlarged.route("**/*", route => {
      const request = route.request();
      if (request.method() === "GET" && cache.has(request.url())) {
        return route.fulfill({ response: cache.get(request.url()) });
      }
      errors.push("Unexpected zoom request " + request.url());
      return route.abort();
    });
    await enlarged.goto(base.href);
    await enlarged.locator("#monthly summary").click();
    await checkLayout(enlarged, width, "zoom equivalent " + zoom * 100 + "%");
    await enlarged.close();
  }
  await page.setViewportSize({ width: 1360, height: 900 });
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
  const titles = new Set([await page.title()]);
  for (const lang of ["de", "fr", "it"]) {
    loaded = false;
    const guide = await page.goto(new URL(lang + "/", base).href);
    loaded = true;
    assert.equal(guide.status(), 200);
    titles.add(await page.title());
    await checkLanguage(page, lang);
    assert.equal(await page.locator(".languages [aria-current='page']").getAttribute("lang"), lang);
    assert.equal(await page.locator(".apartment").count(), 7);
    assert.equal(await page.locator("main a.primary").evaluate(link => link.href), new URL("#building", base).href);
    for (const locale of locales) {
      const link = page.locator(`nav a[lang="${locale}"]`);
      assert.equal(await link.evaluate(node => node.href), new URL(locale === "en" ? "" : locale + "/", base).href);
    }
    for (const width of widths) {
      await page.setViewportSize({ width, height: width > 760 ? 740 : 820 });
      await checkLayout(page, width, lang + " guide");
    }
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator(".languages a:visible").count(), locales.length);
    await accessibility(page, lang + " guide");
  }
  assert.equal(titles.size, 4);
  assert.deepEqual(errors, []);
  console.log(browser.browserType().name() + " public demo passed: 7 units, 4 filters, 3 views, " + widths.length +
    " widths, portrait, landscape, 200% and 400% zoom equivalents, 28 workflow combinations, CHF forecast, " +
    "5 transfer formats, empty results, validation, keyboard, network, metadata, sitemap and DE/FR/IT guides." +
    (axe ? " Six axe scans passed." : " axe-core not installed, automated accessibility scans skipped."));
}

(async () => {
  const engines = { chromium, firefox, webkit };
  for (const name of (process.env.SITE_BROWSERS || "chromium").split(",")) {
    assert(Object.hasOwn(engines, name), "Unsupported browser");
    const browser = await engines[name].launch(name === "chromium" ? { channel: process.env.HOUSEFILE_CHROME_CHANNEL } : {});
    try {
      await verify(browser);
    } finally {
      await browser.close();
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
