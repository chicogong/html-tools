/**
 * 同步一致性校验：tools.json 与衍生文件是否保持同步。
 *
 * 对应 CLAUDE.md「常见陷阱 2」：改了 tools.json 忘记 `npm run sync:tools`。
 * 本测试为只读校验（不运行 sync）。sitemap 不生成构建时钟驱动的 lastmod，
 * 因而相同源码的同步结果保持稳定。
 */

import { section, test, assert, loadToolsData, readText, SITE } from './_harness.js';
import { publicPath } from '../scripts/public-url.mjs';

section('同步一致性');

const data = loadToolsData();
const entries = Object.entries(data.tools);
const toolCount = entries.length;
const toolPaths = entries.map(([, t]) => t.path);
const activeCategoryCount = new Set(entries.map(([, t]) => t.category)).size;

const indexHtml = readText('index.html');
const sitemap = readText('sitemap.xml');

test('公开 URL 规则覆盖工具、分类和首页', () => {
  assert(publicPath('tools/dev/json-formatter.html') === '/tools/dev/json-formatter');
  assert(publicPath('tools/dev/index.html') === '/tools/dev/');
  assert(publicPath('index.html') === '/');
});

// 首页已拆分为首屏内联 TOOLS 切片 + 外部可缓存目录 assets/data/tools-catalog.json
const catalogJson = JSON.parse(readText('assets/data/tools-catalog.json'));
const catalogUrls = Array.isArray(catalogJson) ? catalogJson.map((t) => t.url) : [];
const toolsArrMatch = indexHtml.match(/const TOOLS = \[([\s\S]*?)\n\s*\];/);
const indexUrls = toolsArrMatch
  ? [...toolsArrMatch[1].matchAll(/^\s*url:\s*["']([^"']+)["']/gm)].map((m) => m[1])
  : [];

test('index.html 含精简首屏 TOOLS 切片与外部目录指针', () => {
  assert(toolsArrMatch, '未找到 const TOOLS = [ ... ];');
  assert(
    indexUrls.length > 0 && indexUrls.length <= 64,
    `首屏内联数量应为 1..64，实际 ${indexUrls.length}`
  );
  assert(
    indexHtml.includes("TOOLS_CATALOG_URL = 'assets/data/tools-catalog.json'") ||
      indexHtml.includes('TOOLS_CATALOG_URL = "assets/data/tools-catalog.json"'),
    'index.html 缺少 TOOLS_CATALOG_URL 指向 assets/data/tools-catalog.json'
  );
  const totalMatch = indexHtml.match(/TOTAL_TOOL_COUNT\s*=\s*(\d+)/);
  assert(totalMatch && Number(totalMatch[1]) === toolCount, `TOTAL_TOOL_COUNT 应为 ${toolCount}`);
});

test(`assets/data/tools-catalog.json 数量与 tools.json 一致 (${toolCount})`, () => {
  assert(
    catalogUrls.length === toolCount,
    `tools-catalog.json 有 ${catalogUrls.length} 个，tools.json 有 ${toolCount} 个 —— 请运行 npm run sync`
  );
});

test('每个工具 path 都出现在 assets/data/tools-catalog.json 中', () => {
  const set = new Set(catalogUrls);
  const missing = toolPaths.filter((p) => !set.has(p));
  assert(missing.length === 0, `tools-catalog.json 缺少:\n${missing.slice(0, 20).join('\n')}`);
});

test(`index.html tool-count 数字与工具数一致 (${toolCount})`, () => {
  const m = indexHtml.match(/id="tool-count"[^>]*>(\d+)</);
  assert(m, '未找到 id="tool-count" 的数字');
  assert(Number(m[1]) === toolCount, `显示 ${m[1]}，应为 ${toolCount}`);
});

test(`index.html category-count 数字与活跃分类数一致 (${activeCategoryCount})`, () => {
  const m = indexHtml.match(/id="category-count"[^>]*>(\d+)</);
  assert(m, '未找到 id="category-count" 的数字');
  assert(Number(m[1]) === activeCategoryCount, `显示 ${m[1]}，应为 ${activeCategoryCount}`);
});

// 分类落地页：每个分类生成 tools/<cat>/index.html，已登记为工具的分类首页（如 ai-coding）除外
const registeredPaths = new Set(toolPaths);
const categoryPagePaths = Object.keys(data.categories)
  .map((c) => `tools/${c}/index.html`)
  .filter((p) => !registeredPaths.has(p));
const expectedLocs = toolCount + 1 + categoryPagePaths.length;

test(`sitemap.xml <loc> 数量为 工具数 + 首页 + 分类落地页 (${expectedLocs})`, () => {
  const locs = sitemap.match(/<loc>/g) || [];
  assert(
    locs.length === expectedLocs,
    `sitemap 有 ${locs.length} 个 <loc>，应为 ${expectedLocs} —— 请运行 npm run sync:tools`
  );
});

test('sitemap.xml 含首页 URL', () => {
  assert(sitemap.includes(`<loc>${SITE}/</loc>`), `未找到 <loc>${SITE}/</loc>`);
});

test('sitemap.xml 不包含构建时钟驱动的 lastmod', () => {
  assert(!sitemap.includes('<lastmod>'), 'sitemap.xml 不应因构建日期变化而产生 diff');
});

test('每个工具 path 都出现在 sitemap.xml 中', () => {
  const missing = toolPaths.filter((p) => !sitemap.includes(`<loc>${SITE}${publicPath(p)}</loc>`));
  assert(missing.length === 0, `sitemap.xml 缺少:\n${missing.slice(0, 20).join('\n')}`);
});

test('每个分类落地页都出现在 sitemap.xml 中', () => {
  const missing = categoryPagePaths.filter(
    (p) => !sitemap.includes(`<loc>${SITE}${publicPath(p)}</loc>`)
  );
  assert(missing.length === 0, `sitemap.xml 缺少分类落地页:\n${missing.join('\n')}`);
});

test('sitemap.xml 不提交会发生 cleanUrls 重定向的 HTML 地址', () => {
  assert(!/<loc>[^<]+\.html<\/loc>/.test(sitemap), 'sitemap.xml 不应包含 .html URL');
  assert(!/<loc>[^<]+\/index\.html<\/loc>/.test(sitemap), 'sitemap.xml 不应包含 index.html URL');
});

test(`manifest.json 描述含工具数 "${toolCount}+"`, () => {
  const manifest = readText('manifest.json');
  assert(
    manifest.includes(`${toolCount}+`),
    `manifest.json 未提及 ${toolCount}+ —— 请运行 npm run sync:tools`
  );
});

test(`README.md 徽章为 Tools-${toolCount}+`, () => {
  const readme = readText('README.md');
  assert(
    readme.includes(`Tools-${toolCount}+`),
    `README.md 徽章不是 Tools-${toolCount}+ —— 请运行 npm run sync:tools`
  );
});

test(`README.en.md tool count is "${toolCount.toLocaleString('en-US')}+"`, () => {
  const readme = readText('README.en.md');
  const formattedCount = toolCount.toLocaleString('en-US');
  assert(
    readme.includes(`${formattedCount}+ open-source browser tools`),
    `README.en.md tool count is not ${formattedCount}+ —— 请运行 npm run sync:tools`
  );
});

test(`i18n 副标题工具数为 "${toolCount}+"`, () => {
  for (const file of ['i18n/en.json', 'i18n/zh-CN.json']) {
    const json = readText(file);
    assert(
      new RegExp(`"subtitle"\\s*:\\s*"${toolCount}\\+`).test(json),
      `${file} 副标题工具数不是 ${toolCount}+ —— 请运行 npm run sync:tools`
    );
  }
});
