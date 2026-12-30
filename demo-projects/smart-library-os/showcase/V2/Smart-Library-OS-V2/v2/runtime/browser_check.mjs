// Smart Library OS V2 six-page browser verification (integrate-app auxiliary).
// Usage:
//   1. Start the real-mode server, e.g.:
//        powershell -NoProfile -File v2/runtime/start.ps1 -Port 18933 -Fresh
//      (or uvicorn app.main:app with LIBRARY_DB_PATH/APP_DIST_DIR staged).
//   2. Ensure frontend dependencies are installed once (npm ci --offline
//      --prefix frontend) so playwright-core resolves; the script below
//      falls back to ../../frontend/node_modules/playwright-core.
//   3. INTEGRATE_BASE=http://127.0.0.1:18933 node v2/runtime/browser_check.mjs
//      INTEGRATE_OUT=<results.json> (optional)
// Exercises: six-page goto + heading + nav aria-current, real-mode header
// badges, dashboard KPI presence + conservation, KPI drill dialog focus
// return, circulation checkout via formal nav (creates one loan on the
// isolated runtime DB), legacy ?view=books deep link, nav enablement,
// forbidden nav entries, page errors and external requests. Exit 1 on fail.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright-core'));
} catch {
  ({ chromium } = require('../../frontend/node_modules/playwright-core'));
}

const BASE = process.env.INTEGRATE_BASE || 'http://127.0.0.1:18933';
const OUT_PATH = process.env.INTEGRATE_OUT || '';
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
import { existsSync } from 'node:fs';
const executablePath = EDGE_CANDIDATES.find((p) => existsSync(p)) || undefined;

const OUT = [];
const pageErrors = [];
const externalRequests = [];
function record(id, pass, detail, extra = {}) {
  OUT.push({ id, result: pass ? 'pass' : 'fail', detail, ...extra });
  console.log(id, pass ? 'PASS' : 'FAIL', detail);
}
async function text(page, sel) {
  return (await page.locator(sel).first().textContent()).trim();
}

const browser = await chromium.launch({ executablePath, headless: true });
const ctx = await browser.newContext({
  viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
  colorScheme: 'light', locale: 'zh-CN',
});
const page = await ctx.newPage();
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('request', (r) => {
  const u = r.url();
  if (!u.startsWith(BASE) && !u.startsWith('data:') && !u.startsWith('blob:')) externalRequests.push(u);
});

const timings = {};
for (const key of ['dashboard', 'circulation', 'catalog', 'copies', 'readers', 'inventory']) {
  const t0 = Date.now();
  const resp = await page.goto(`${BASE}/?page=${key}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#page-heading', { timeout: 30000 });
  await page.waitForTimeout(400);
  const heading = await text(page, '#page-heading').catch(() => '');
  const navCurrent = await page.getAttribute(`[data-testid="nav-${key}"]`, 'aria-current').catch(() => null);
  const paint = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(
      performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)]));
    return {
      navDurationMs: nav ? Math.round(nav.duration) : null,
      domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      paints,
    };
  });
  timings[key] = { gotoStatus: resp.status(), heading, navCurrent, wallMsUntilHeadingPlus400ms: Date.now() - t0, ...paint };
  record(`goto-${key}`, resp.status() === 200 && !!heading && navCurrent === 'page',
    `status=${resp.status()} heading=${heading} aria-current=${navCurrent}`, timings[key]);
}

await page.goto(`${BASE}/?page=dashboard`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-testid="kpi-drill-loan_out_count"]', { timeout: 30000 });
const mode = await text(page, '[data-testid="api-mode-tag"]');
const sim = await text(page, '[data-testid="simulation-label"]');
await page.waitForFunction(() => {
  const t = document.body.innerText;
  return (t.includes('50,000') || t.includes('50000')) && t.includes('守恒');
}, null, { timeout: 30000 }).catch(() => {});
const bodyText = await page.locator('body').innerText();
record('header-real-mode', mode.includes('真实 API') && mode.includes('/api/v1'), `mode=${mode} sim=${sim}`);
record('dashboard-kpi-and-conservation',
  (bodyText.includes('50,000') || bodyText.includes('50000')) && bodyText.includes('守恒'),
  'contains 50,000/50000 and conservation text');

await page.click('[data-testid="kpi-drill-loan_out_count"]');
await page.waitForTimeout(1200);
const dialogOpen = (await page.locator('.sl-dialog').count()) > 0;
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
const focusBack = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
record('kpi-drill-focus', dialogOpen && focusBack === 'kpi-drill-loan_out_count',
  `dialog=${dialogOpen} focusBack=${focusBack}`);

const shot1 = await page.screenshot({ fullPage: false });
record('screenshot-dashboard', true,
  `sha256=${createHash('sha256').update(shot1).digest('hex')} bytes=${shot1.length}`);

await page.click('[data-testid="nav-circulation"]');
await page.waitForSelector('[data-testid="submit-checkout"]', { timeout: 30000 });
await page.waitForTimeout(600);
await page.click('[data-testid="submit-checkout"]');
await page.waitForTimeout(2500);
const circText = await page.locator('body').innerText();
const loanMatch = circText.match(/L\d{6}/);
record('circulation-checkout-ui', /成功|201/.test(circText) && !!loanMatch,
  `loan=${loanMatch && loanMatch[0]}`);
const shot2 = await page.screenshot({ fullPage: false });
record('screenshot-circulation', true,
  `sha256=${createHash('sha256').update(shot2).digest('hex')} bytes=${shot2.length}`);

await page.goto(`${BASE}/?view=books`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#page-heading', { timeout: 30000 });
await page.waitForTimeout(800);
const legacyHeading = await text(page, '#page-heading');
const legacyNav = await page.getAttribute('[data-testid="nav-catalog"]', 'aria-current');
record('legacy-view-books', legacyNav === 'page',
  `heading=${legacyHeading} nav-catalog aria-current=${legacyNav}`);

const disabledCount = await page.locator('.sl-nav-btn[disabled]').count();
record('nav-six-enabled', disabledCount === 0, `disabled=${disabledCount}`);

const navText = await page.locator('[data-testid="main-nav"]').innerText();
const navForbidden = ['续借', '预约', '读者自助', '罚金', '支付', '跨馆', '登录']
  .filter((w) => navText.includes(w));
record('nav-no-forbidden-entries', navForbidden.length === 0,
  `navText=${navText.replace(/\s+/g, ' ')} forbidden=${navForbidden.join(',')}`);

record('console-pageerrors', pageErrors.length === 0, pageErrors.join(' | ') || 'none');
record('no-external-requests', externalRequests.length === 0, externalRequests.join(' | ') || 'none');

const summary = {
  total: OUT.length,
  pass: OUT.filter((x) => x.result === 'pass').length,
  fail: OUT.filter((x) => x.result !== 'pass').length,
};
const payload = {
  generatedAt: new Date().toISOString(), base: BASE,
  browserExecutable: executablePath || 'bundled chromium via playwright-core',
  timings, results: OUT, summary, pageErrors, externalRequests,
};
if (OUT_PATH) writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2));
console.log('SUMMARY', JSON.stringify(summary));
await browser.close();
process.exit(summary.fail ? 1 : 0);
