import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
const BASE = "http://127.0.0.1:5397";
const OUT = "/workspace/l3-shots";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: false, args: ["--no-sandbox"] });
const metrics = [];
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const pend = (n, ip) => ({ ip, confidence: 0.8, case_id: `40ca3e75-0000-4000-8000-00000000000${n}`, created_at: "2026-12-15T03:29:57.182Z", hit_count: 4, last_hit_at: "2026-12-15T03:29:57.182Z" });
const ITEMS = [pend(1, "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"), pend(2, "203.0.113.10"), pend(3, "2001:db8::1")];
async function shot(theme, width, focus) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "UTC" });
  await ctx.addInitScript((t) => localStorage.setItem("sd.theme", t), theme);
  const page = await ctx.newPage();
  await page.route("**/api/blacklist/pending*", (r) => (r.request().method() === "GET" ? r.fulfill(json({ items: ITEMS })) : r.continue()));
  await page.goto(BASE + "/login");
  await page.getByTestId("login-username").fill("operator1");
  await page.getByTestId("login-password").fill("pass-operator-1");
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  await page.goto(BASE + "/blacklist/review");
  await page.getByTestId("blacklist-pending-list").waitFor();
  if (focus) {
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.classList.contains("ip-nowrap"))) break;
    }
  }
  const m = await page.evaluate(() => {
    const t = document.querySelector(".review-table");
    const rows = [...t.querySelectorAll("tbody tr")].map((tr) => {
      const tds = [...tr.querySelectorAll("td")];
      const ip = tr.querySelector("span.ip-nowrap");
      const cs = getComputedStyle(ip);
      const rb = tr.getBoundingClientRect();
      return {
        ip: ip.textContent, tabindex: ip.getAttribute("tabindex"),
        rowTop: +rb.top.toFixed(1), rowBottom: +rb.bottom.toFixed(1), rowH: +rb.height.toFixed(1),
        borderBottomY: +(tds[0].getBoundingClientRect().bottom).toFixed(1),
        tdBottoms: tds.map((td) => +td.getBoundingClientRect().bottom.toFixed(1)),
        ipRect: (({ top, height, width: w }) => ({ top: +top.toFixed(1), height: +height.toFixed(1), width: +w.toFixed(1) }))(ip.getBoundingClientRect()),
        ipScrollW: ip.scrollWidth, ipClientW: ip.clientWidth, ipOffsetH: ip.offsetHeight, ipClientH: ip.clientHeight,
        overflows: ip.scrollWidth > ip.clientWidth, scrollbarPx: ip.offsetHeight - ip.clientHeight,
        style: { overflowX: cs.overflowX, scrollbarWidth: cs.scrollbarWidth, verticalAlign: cs.verticalAlign, display: cs.display, maxWidth: cs.maxWidth, whiteSpace: cs.whiteSpace, outline: cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor, outlineOffset: cs.outlineOffset },
        tdOverflowRight: +(ip.getBoundingClientRect().right - tds[2].getBoundingClientRect().right).toFixed(1),
        focused: document.activeElement === ip, focusVisible: ip.matches(":focus-visible"),
      };
    });
    return { theme: document.documentElement.dataset.theme, vw: innerWidth, rows };
  });
  const name = `l3-final-${theme}-${width}-review${focus ? "-ipv6-focus" : ""}`;
  await page.locator(".review-queue").screenshot({ path: `${OUT}/${name}.png` });
  metrics.push({ name, ...m });
  await ctx.close();
}
for (const theme of ["nordic", "italian"]) for (const width of [1440, 1280]) await shot(theme, width, false);
await shot("nordic", 1280, true);
await browser.close();
writeFileSync(`${OUT}/l3-final-evidence.json`, JSON.stringify(metrics, null, 1));
console.log(JSON.stringify(metrics.map((m) => ({ name: m.name, theme: m.theme, rows: m.rows.map((r) => [r.ip, r.rowH, r.borderBottomY, r.overflows, r.scrollbarPx, r.ipRect.height, r.focused, r.focusVisible, r.tabindex, r.tdOverflowRight]) })), null, 1));
