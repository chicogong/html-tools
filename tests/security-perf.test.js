/**
 * 安全修复（XSS 净化）、QA 缺陷与首页性能回归测试。
 */

import vm from 'vm';
import { performance } from 'perf_hooks';
import { section, test, assert, readText, SITE } from './_harness.js';

section('安全、测漏修复与性能回归');

const sanitizerSource = readText('assets/js/html-sanitizer.js');
const mainJsSource = readText('assets/js/main.js');
const toolChromeSource = readText('assets/js/tool-chrome.js');
const indexHtml = readText('index.html');
const catalog = JSON.parse(readText('assets/data/tools-catalog.json'));

test('markdown-preview.html 已接入安全净化并修复超长文本布局溢出', () => {
  const html = readText('tools/dev/markdown-preview.html');
  assert(html.includes('html-sanitizer.js'), 'markdown-preview.html 未加载 html-sanitizer.js');
  assert(html.includes('sanitizeHtml'), 'markdown-preview.html 未调用 sanitizeHtml');
  assert(
    html.includes('overflow-wrap: anywhere'),
    'markdown-preview.html 缺少 overflow-wrap: anywhere'
  );
  assert(html.includes('min-width: 0'), 'markdown-preview.html 缺少 min-width: 0 弹性约束');
  const fontLinks = html.match(/fonts\.googleapis\.com\/css2\?/g) || [];
  assert(
    fontLinks.length === 1,
    `markdown-preview.html 字体样式表应为 1 份，实际 ${fontLinks.length}`
  );
});

test('全仓关键 Markdown/HTML/SVG 预览页已统一接入 html-sanitizer.js', () => {
  const pages = [
    'tools/text/markdown-editor.html',
    'tools/text/md-to-html.html',
    'tools/converter/html-to-markdown.html',
    'tools/media/svg-editor.html',
    'tools/dev/svg-optimizer.html',
    'tools/media/svg-to-png.html',
    'tools/dev/svg-sprite-generator.html',
    'tools/text/richtext-to-plain.html',
    'tools/dev/html-table-generator.html',
    'tools/generator/markdown-table.html',
    'tools/text/markdown-table.html'
  ];
  const missing = pages.filter((p) => {
    const content = readText(p);
    return !content.includes('html-sanitizer.js') || !content.includes('WebUtilsSanitizer.');
  });
  assert(missing.length === 0, `以下预览页未接入净化: ${missing.join(', ')}`);
});

test('html-sanitizer.js 离线降级与安全规则校验', () => {
  const ctx = { window: {}, globalThis: {}, Set, String, Array, RegExp };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(sanitizerSource, ctx, { filename: 'html-sanitizer.js' });
  const api = ctx.WebUtilsSanitizer;
  assert(api && typeof api.sanitizeHtml === 'function', '缺少 sanitizeHtml');
  assert(typeof api.sanitizeSvg === 'function', '缺少 sanitizeSvg');
  assert(typeof api.escapeHtml === 'function', '缺少 escapeHtml');
  const escaped = api.escapeHtml('<img src=x onerror=alert(1)>');
  assert(!escaped.includes('<img'), 'escapeHtml 应转义标签');
  assert(escaped.includes('&lt;img'), 'escapeHtml 应输出实体编码');
});

test('index.html 无不存在的 icon-192x192.png 引用且已精简字体与体积', () => {
  assert(
    !indexHtml.includes('/assets/images/icons/icon-192x192.png'),
    'index.html 仍包含 404 的 icon-192x192.png 引用'
  );
  assert(
    !indexHtml.includes('rel="preload"\n      as="style"'),
    'index.html 不应 preload Google Fonts 样式表'
  );
  assert(indexHtml.length < 60000, `index.html 应小于 60KB，当前 ${indexHtml.length} bytes`);
  assert(
    indexHtml.includes('tools/dev/json-formatter.html'),
    'index.html 首屏 48 个内联工具应包含高频核心工具 JSON 格式化'
  );
  const top48All = catalog.slice(0, 48).map((t) => t.url);
  assert(
    top48All.includes('tools/dev/json-formatter.html'),
    'tools-catalog.json 前 48 项应包含 JSON 格式化'
  );
  const top48Dev = catalog
    .filter((t) => t.category === 'dev')
    .slice(0, 48)
    .map((t) => t.url);
  assert(top48Dev.includes('tools/dev/json-formatter.html'), 'dev 分类前 48 项应包含 JSON 格式化');
});

test('汉字转拼音页按需加载 pinyin-pro 且拼音/二维码页无重复 Google Fonts', () => {
  const pinyinHtml = readText('tools/text/pinyin.html');
  assert(
    !/<script\s+src="[^"]*pinyin-pro[^"]*"/.test(pinyinHtml),
    'tools/text/pinyin.html 不应同步阻塞加载 pinyin-pro'
  );
  assert(
    pinyinHtml.includes('ensurePinyinPro'),
    'tools/text/pinyin.html 应实现按需加载 ensurePinyinPro'
  );
  for (const page of ['tools/text/pinyin.html', 'tools/generator/qrcode-generator.html']) {
    const content = readText(page);
    const count = (content.match(/fonts\.googleapis\.com\/css2\?/g) || []).length;
    assert(count === 1, `${page} 重复请求 Google Fonts (${count} 份)`);
  }
});

test('tool-chrome.js 在首页不注入重复的悬浮按钮与主题切换按钮', () => {
  const appended = [];
  const domListeners = {};
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    style: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    getAttribute() {
      return null;
    },
    addEventListener() {},
    appendChild(child) {
      this.children.push(child);
      appended.push(child);
      return child;
    },
    querySelector() {
      return null;
    }
  });
  const body = makeEl('body');
  const head = makeEl('head');
  const siteUrl = new URL(SITE);
  const document = {
    documentElement: {
      classList: { add() {}, remove() {} },
      offsetWidth: 0,
      setAttribute() {},
      getAttribute() {
        return 'dark';
      }
    },
    currentScript: { src: `${SITE}/assets/js/tool-chrome.js` },
    readyState: 'loading',
    head,
    body,
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getElementById(id) {
      return id === 'tools-grid' ? {} : null;
    },
    createElement: makeEl,
    addEventListener(ev, fn) {
      domListeners[ev] = fn;
    }
  };
  const ctx = {
    Array,
    JSON,
    Map,
    Object,
    URL,
    Boolean,
    console,
    document,
    history: { pushState() {} },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: {},
    requestAnimationFrame: (cb) => cb(),
    window: {
      location: {
        href: `${SITE}/`,
        pathname: '/',
        hostname: siteUrl.hostname,
        protocol: siteUrl.protocol
      },
      matchMedia: () => ({ matches: true }),
      addEventListener() {},
      ToolChrome: null
    }
  };
  vm.runInNewContext(toolChromeSource, ctx, { filename: 'tool-chrome.js' });
  domListeners.DOMContentLoaded();
  const hasChrome = appended.some((el) => el.id === 'tcChrome');
  assert(!hasChrome, '首页不应注入 #tcChrome 悬浮按钮容器');
});

test('首页增量渲染、850个A不误命中、?q=参数同步、主题切换与搜索耗时', () => {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) set.delete(c);
          else set.add(c);
        } else if (force) {
          set.add(c);
        } else {
          set.delete(c);
        }
      }
    };
  };

  function makeNode(tag) {
    const listeners = {};
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      type: '',
      value: '',
      textContent: '',
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      classList: makeClassList(),
      setAttribute() {},
      getAttribute() {
        return null;
      },
      addEventListener(ev, fn) {
        (listeners[ev] ||= []).push(fn);
      },
      dispatch(ev, payload = {}) {
        (listeners[ev] || []).forEach((fn) => fn(payload));
      },
      appendChild(child) {
        if (child && child.isFragment) {
          child.children.forEach((c) => {
            c.parentNode = node;
            node.children.push(c);
          });
          return child;
        }
        if (child) child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child) {
        return node.appendChild(child);
      },
      replaceChildren() {
        node.children = [];
      },
      contains(target) {
        return (
          node === target ||
          node.children.some((c) => c === target || (c.contains && c.contains(target)))
        );
      },
      querySelector(sel) {
        if (sel === '.theme-icon')
          return node.children.find((c) => c.className === 'theme-icon') || null;
        if (sel === '.no-results-icon') return node.children[0] || null;
        if (sel === 'p') return node.children[1] || null;
        if (sel === '.load-more-btn')
          return node.children.find((c) => c.className === 'load-more-btn') || null;
        const m = sel.match(/\[data-category="([^"]+)"\]/);
        if (m) return node.children.find((c) => c.dataset && c.dataset.category === m[1]) || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.tool-card') return node.children.filter((c) => c.className === 'tool-card');
        if (sel === '.category-btn')
          return node.children.filter((c) => c.className.includes('category-btn'));
        return [];
      }
    };
    return node;
  }

  const container = makeNode('div');
  const searchInput = makeNode('input');
  searchInput.id = 'search';
  const toolsGrid = makeNode('div');
  toolsGrid.id = 'tools-grid';
  const categories = makeNode('div');
  categories.id = 'categories';
  const noResults = makeNode('div');
  noResults.id = 'no-results';
  noResults.appendChild(makeNode('div'));
  noResults.appendChild(makeNode('p'));
  const searchResultsCount = makeNode('div');
  searchResultsCount.id = 'search-results-count';
  const themeToggle = makeNode('button');
  themeToggle.id = 'theme-toggle';
  const themeIcon = makeNode('span');
  themeIcon.className = 'theme-icon';
  themeToggle.appendChild(themeIcon);
  const toolCountEl = makeNode('span');
  toolCountEl.id = 'tool-count';
  const categoryCountEl = makeNode('span');
  categoryCountEl.id = 'category-count';

  container.appendChild(toolsGrid);
  container.appendChild(noResults);

  const byId = {
    search: searchInput,
    'tools-grid': toolsGrid,
    categories,
    'no-results': noResults,
    'search-results-count': searchResultsCount,
    'theme-toggle': themeToggle,
    'tool-count': toolCountEl,
    'category-count': categoryCountEl
  };

  let themeAttr = 'light';
  const htmlElement = {
    getAttribute: (k) => (k === 'data-theme' ? themeAttr : null),
    setAttribute: (k, v) => {
      if (k === 'data-theme') themeAttr = v;
    },
    removeAttribute: (k) => {
      if (k === 'data-theme') themeAttr = null;
    }
  };

  const siteUrl = new URL(SITE);
  let currentHref = `${SITE}/?q=json`;
  const win = {
    location: {
      get href() {
        return currentHref;
      },
      get search() {
        return new URL(currentHref).search;
      },
      get hash() {
        return new URL(currentHref).hash;
      },
      hostname: siteUrl.hostname
    },
    matchMedia: () => ({ matches: false }),
    addEventListener() {}
  };

  const doc = {
    documentElement: htmlElement,
    head: makeNode('head'),
    body: makeNode('body'),
    getElementById: (id) => byId[id] || container.children.find((c) => c.id === id) || null,
    createElement: makeNode,
    createDocumentFragment: () => ({
      isFragment: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
      }
    }),
    querySelectorAll: (sel) => (sel === '.category-btn' ? categories.querySelectorAll(sel) : []),
    addEventListener() {}
  };

  const categoriesList = [
    { id: 'all', name: '全部', icon: '🏠' },
    { id: 'favorites', name: '收藏', icon: '⭐' },
    { id: 'recent', name: '最近', icon: '🕐' },
    ...Array.from(new Set(catalog.map((t) => t.category))).map((id) => ({
      id,
      name: id,
      icon: '🔧'
    }))
  ];

  const ctx = {
    Array,
    Boolean,
    Map,
    Math,
    Object,
    Promise,
    RegExp,
    Set,
    String,
    URL,
    URLSearchParams,
    console,
    document: doc,
    window: win,
    history: {
      pushState(_s, _t, url) {
        currentHref = String(url);
      },
      replaceState(_s, _t, url) {
        currentHref = String(url);
      }
    },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout() {},
    CATEGORIES: categoriesList,
    TOOLS: catalog.slice(),
    TOTAL_TOOL_COUNT: catalog.length
  };

  vm.runInNewContext(mainJsSource, ctx, { filename: 'main.js' });

  // 1. ?q=json 生效
  assert(searchInput.value === 'json', `?q=json 未回填搜索框，实际: ${searchInput.value}`);
  assert(
    toolsGrid.children.length > 0 && toolsGrid.children.length <= 48,
    `初始渲染卡片数应 <= 48，实际 ${toolsGrid.children.length}`
  );

  // 2. 主题切换连续往返不卡死
  themeToggle.dispatch('click');
  assert(themeAttr === 'dark', '第一次点击应切到 dark');
  themeToggle.dispatch('click');
  assert(themeAttr === 'light', '第二次点击应切回 light');
  themeToggle.dispatch('click');
  assert(themeAttr === 'dark', '第三次点击应切回 dark');

  // 3. 850 个 A 不应误命中
  searchInput.value = 'A'.repeat(850);
  searchInput.dispatch('input');
  assert(
    toolsGrid.children.length === 0,
    `850 个 A 应命中 0 个工具，实际命中 ${toolsGrid.children.length}`
  );
  assert(currentHref.includes('q=AAA'), '输入搜索词应同步 ?q= 参数到 URL');

  // 4. 性能自测：搜 'j' + 切回全部，全量 1092 工具筛选 + 增量渲染应在 100ms 内完成
  const t0 = performance.now();
  searchInput.value = 'j';
  searchInput.dispatch('input');
  const t1 = performance.now();
  const jCards = toolsGrid.children.length;
  searchInput.value = '';
  searchInput.dispatch('input');
  const t2 = performance.now();
  assert(jCards > 0 && jCards <= 48, `搜 j 渲染卡片应分页在 <= 48，实际 ${jCards}`);
  assert(
    toolsGrid.children.length === 48,
    `清空搜索切回全部应仅渲染 48 张首屏卡片，实际 ${toolsGrid.children.length}`
  );
  assert(
    t1 - t0 < 100 && t2 - t1 < 100,
    `筛选/切回耗时过长: search=${(t1 - t0).toFixed(1)}ms, reset=${(t2 - t1).toFixed(1)}ms`
  );
});
