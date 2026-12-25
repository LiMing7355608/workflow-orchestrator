#!/usr/bin/env node
/**
 * T1 · 基线抓取与校验脚本（scripts/capture-baseline.mjs）
 *
 * 用途：
 *   1) capture 模式：在候选基准组合（1440x900 × Chromium 稳定版 × DPR 1 × 缩放 100%）下，
 *      为每个待复刻页面抓取整页截图、视口截图、DOM 尺寸与计算样式、字体与图片清单，
 *      输出到 baseline/pages/<page>/，并生成/回填 baseline/manifest.json 的哈希与元数据。
 *   2) verify 模式：离线校验 baseline/ 下全部文件 SHA-256 与 manifest 一致，任何缺失或
 *      不一致时以非零退出码失败（供断网验收环境使用，不访问线上页面与在线字体）。
 *   3) manifest 模式：只对 baseline/source/ 重算哈希并回填 manifest（不截图）。
 *
 * 前置：npm i -D playwright && npx playwright install chromium（首次需要网络，一次即可）。
 * 运行期全程离线：页面以 file:// 打开 baseline/source 下的本地存档，禁用所有外网请求。
 *
 * 用法：
 *   node scripts/capture-baseline.mjs --verify
 *   node scripts/capture-baseline.mjs --manifest
 *   node scripts/capture-baseline.mjs --capture [--only items]
 *
 * 状态说明（T1 · 2026-12-24）：编写本脚本的会话中 shell 工具不可用，脚本尚未实际运行；
 * manifest 中哈希均为 null（status: pending-hash），不得视为已冻结基线。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const MANIFEST = join(ROOT, 'baseline', 'manifest.json');
const SOURCE_HTML = process.env.BASELINE_SOURCE_HTML || 'F:\\zhihu2\\cankao\\首页 - 知乎.html';
const OUT_DIR = join(ROOT, 'baseline', 'pages');

// 候选基准组合（I-R1-1 待签）：签认后在此处固化，勿在其他文件散落硬编码。
const BASELINE = {
  viewport: { width: 1440, height: 900 },
  dpr: 1,
  zoom: 1,
  browser: 'chromium', // Playwright Chromium 稳定版；版本号写入 manifest.browser.version
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  reducedMotion: 'reduce', // 关闭动画
  fontReady: true, // 截图前等待 document.fonts.ready
};

// 页面映射：参考目录当前仅提供 items（知乎首页/信息流）。
// login / item-detail / item-form 参考材料缺失（见 baseline/source/manifest-sources.md），
// 在人工补充材料或书面授权派生前不得抓取，故此处仅登记 items。
const PAGES = [
  {
    id: 'items',
    label: '列表页（参考：知乎桌面版首页信息流）',
    source: SOURCE_HTML,
    ready: '.AppHeader', // 参考存档中稳定的顶层布局选择器
  },
];

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

function loadManifest() {
  if (!existsSync(MANIFEST)) throw new Error(`manifest 不存在: ${MANIFEST}`);
  return JSON.parse(readFileSync(MANIFEST, 'utf8'));
}

function walk(dir) {
  const out = [];
  const visit = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const s = statSync(p);
      s.isDirectory() ? visit(p) : out.push(p);
    }
  };
  visit(dir);
  return out;
}

/** verify：全量哈希校验，失败即退出码 1。 */
async function verify() {
  const m = loadManifest();
  const sourceFiles = existsSync(join(ROOT, 'baseline', 'source'))
    ? walk(join(ROOT, 'baseline', 'source'))
    : [];
  const byPath = new Map(m.files.map((f) => [f.path, f]));

  let pass = 0, fail = 0, pending = 0;
  const problems = [];

  for (const f of m.files) {
    if (!existsSync(f.path)) { fail++; problems.push(`缺失: ${f.path}`); continue; }
    if (f.sha256 == null) { pending++; problems.push(`待计算: ${f.path}`); continue; }
    const actual = sha256(f.path);
    if (actual === f.sha256) pass++;
    else { fail++; problems.push(`哈希不一致: ${f.path} 期望 ${f.sha256} 实际 ${actual}`); }
  }

  for (const p of sourceFiles) {
    if (!byPath.has(p)) { fail++; problems.push(`baseline/source 存在但未登记: ${p}`); }
  }

  const ok = fail === 0 && pending === 0 && sourceFiles.length > 0;
  console.log(`[verify] pass=${pass} fail=${fail} pending=${pending} sourceCopies=${sourceFiles.length}`);
  problems.forEach((p) => console.log('  -', p));
  if (!ok) {
    console.log('[verify] 结果：失败（存在缺失/不一致/待计算项，基线不可用于像素对比）');
    process.exit(1);
  }
  console.log('[verify] 结果：通过（全部哈希与 manifest 一致）');
}

/** manifest：重算 baseline/source/ 哈希并回填（含字节数与修改时间）。 */
async function refillManifest() {
  const m = loadManifest();
  const srcDir = join(ROOT, 'baseline', 'source');
  if (!existsSync(srcDir)) { console.error('[manifest] baseline/source 不存在，先执行复制步骤'); process.exit(1); }
  const copyByBasename = new Map(walk(srcDir).map((p) => [p.split(/[\\/]/).pop(), p]));

  for (const f of m.files) {
    const base = f.path.split(/[\\/]/).pop();
    const copy = copyByBasename.get(base);
    if (!copy) { console.log(`[manifest] 未找到副本: ${base}`); continue; }
    const s = statSync(copy);
    f.sha256 = sha256(copy);
    f.sizeBytes = s.size;
    f.lastWriteTime = s.mtime.toISOString();
    f.status = 'frozen';
  }
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2), 'utf8');
  console.log('[manifest] 已回填哈希与元数据');
}

/** capture：抓取整页/视口截图 + DOM 尺寸/计算样式/字体图片清单。 */
async function capture(only) {
  let chromium;
  try { ({ chromium } = await import('playwright')); }
  catch { console.error('[capture] 未安装 playwright：npm i -D playwright && npx playwright install chromium'); process.exit(1); }

  if (!existsSync(SOURCE_HTML)) {
    console.error(`[capture] 参考存档不可读: ${SOURCE_HTML} —— 暂停，不编造基准`);
    process.exit(1);
  }

  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    viewport: { width: BASELINE.viewport.width, height: BASELINE.viewport.height },
    deviceScaleFactor: BASELINE.dpr,
    locale: BASELINE.locale,
    timezoneId: BASELINE.timezoneId,
    reducedMotion: BASELINE.reducedMotion,
    offline: true, // 运行期离线：不访问线上页面与在线字体
  });
  await ctx.addInitScript(`document.documentElement.style.zoom = ${BASELINE.zoom};`);
  const page = await ctx.newPage();
  const browserVersion = browser.version();
  const capturedAt = new Date().toISOString();

  const targets = PAGES.filter((p) => !only || p.id === only);
  for (const p of targets) {
    const dir = join(OUT_DIR, p.id);
    mkdirSync(dir, { recursive: true });
    await page.goto('file:///' + p.source.replace(/\\/g, '/'), { waitUntil: 'load' });
    await page.waitForSelector(p.ready, { timeout: 15000 });
    if (BASELINE.fontReady) await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => document.fonts.status === 'loaded');

    await page.screenshot({ path: join(dir, 'desktop-viewport.png'), fullPage: false });
    await page.screenshot({ path: join(dir, 'desktop-fullpage.png'), fullPage: true });

    const metrics = await page.evaluate(() => {
      const de = document.documentElement;
      const styles = (el) => {
        const c = getComputedStyle(el);
        return { font: c.font, color: c.color, background: c.backgroundColor, borderRadius: c.borderRadius, boxShadow: c.boxShadow };
      };
      const keyNodes = ['.AppHeader', 'body', '#root > div', '.Topstory-body'].filter((s) => document.querySelector(s));
      const fontsUsed = new Set();
      document.querySelectorAll('body *').forEach((el) => {
        const f = getComputedStyle(el).fontFamily; if (f) fontsUsed.add(f);
      });
      const images = [...document.querySelectorAll('img')].map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight }));
      return {
        capturedAt: new Date().toISOString(),
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
        documentSize: { scrollWidth: de.scrollWidth, scrollHeight: de.scrollHeight, clientWidth: de.clientWidth },
        baseFontSize: document.body.getAttribute('aria-basefontsize'),
        keyNodes: keyNodes.map((s) => ({ selector: s, rect: document.querySelector(s).getBoundingClientRect().toJSON(), styles: styles(document.querySelector(s)) })),
        fonts: [...fontsUsed],
        images,
      };
    });
    writeFileSync(join(dir, 'dom-metrics.json'), JSON.stringify(metrics, null, 2), 'utf8');
    console.log(`[capture] ${p.id} 完成 -> ${dir}`);
  }

  // 回填环境元数据
  const m = loadManifest();
  m.browser = { name: 'Chromium (Playwright)', version: browserVersion, versionStatus: 'recorded' };
  m.capturedAt = capturedAt;
  m.capturedAtStatus = 'captured';
  m.viewport.status = m.viewport.status === 'signed' ? 'signed' : 'candidate-pending-signature';
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2), 'utf8');

  await browser.close();
  console.log('[capture] 提醒：视口/浏览器/DPR 组合仍为候选，待 I-R1-1 签认后方可作为验收基线。');
}

const arg = process.argv[2];
if (arg === '--verify') await verify();
else if (arg === '--manifest') await refillManifest();
else if (arg === '--capture') await capture(process.argv[4] === '--only' ? process.argv[5] : undefined);
else {
  console.log('用法: node scripts/capture-baseline.mjs --verify | --manifest | --capture [--only <pageId>]');
  process.exit(2);
}
