// ==================== DOM 元素 ====================
const searchInput = document.getElementById('search');
const toolsGrid = document.getElementById('tools-grid');
const categoriesContainer = document.getElementById('categories');
const noResults = document.getElementById('no-results');
const themeToggle = document.getElementById('theme-toggle');
let themeIcon = null;

if (themeToggle) {
  themeIcon = themeToggle.querySelector('.theme-icon');

  // Create tooltip element
  const tooltip = document.createElement('div');
  tooltip.className = 'theme-tooltip';
  themeToggle.appendChild(tooltip);
}
const htmlElement = document.documentElement;
const searchResultsCount = document.getElementById('search-results-count');

const CATEGORY_PARAM = 'category';
const SEARCH_PARAM = 'q';
const PAGE_SIZE = 48;
const SEARCH_DEBOUNCE_MS = 120;

let currentCategory = 'all';
let toolRenderOrder = [];
let currentMatchedIndices = [];
let renderedMatchedCount = 0;
let searchDebounceTimer = null;
let loadMoreObserver = null;
let fullCatalogPromise = null;
let fullCatalogLoaded = typeof TOTAL_TOOL_COUNT === 'undefined' || TOOLS.length >= TOTAL_TOOL_COUNT;

// 预计算搜索索引缓存，避免每次按键对 1000+ 工具重复执行大小写/拼音转换
let searchIndexCache = [];
let pinyinCacheBuilt = false;

function rebuildSearchIndex() {
  searchIndexCache = TOOLS.map((tool) => {
    const name = (tool.name || '').toLowerCase();
    const desc = (tool.desc || '').toLowerCase();
    const keywords = (tool.keywords || '').toLowerCase();
    return {
      name,
      desc,
      keywords,
      keywordsNoSpace: keywords.replace(/\s+/g, ''),
      namePinyin: null,
      nameInitials: null,
      keywordsPinyin: null
    };
  });
  pinyinCacheBuilt = false;
}

function getIndexedTool(toolIndex) {
  let entry = searchIndexCache[toolIndex];
  if (!entry) {
    rebuildSearchIndex();
    entry = searchIndexCache[toolIndex];
  }
  if (!entry) return null;

  const hasPinyinLib = typeof pinyinPro !== 'undefined' && Boolean(pinyinPro.pinyin);
  if (entry.namePinyin === null || (hasPinyinLib && !pinyinCacheBuilt)) {
    const tool = TOOLS[toolIndex];
    entry.namePinyin = getPinyin(tool.name).replace(/\s+/g, '');
    entry.nameInitials = getInitials(tool.name);
    entry.keywordsPinyin = getPinyin(tool.keywords).replace(/\s+/g, '');
  }
  return entry;
}

// ==================== 全量目录按需/空闲加载 ====================
function ensureFullCatalog() {
  if (fullCatalogLoaded) {
    return Promise.resolve(TOOLS);
  }
  if (typeof TOOLS_CATALOG_URL === 'undefined' || typeof fetch !== 'function') {
    fullCatalogLoaded = true;
    return Promise.resolve(TOOLS);
  }
  if (!fullCatalogPromise) {
    fullCatalogPromise = fetch(TOOLS_CATALOG_URL)
      .then((res) => {
        if (!res.ok) throw new Error('Catalog HTTP ' + res.status);
        return res.json();
      })
      .then((catalog) => {
        if (Array.isArray(catalog) && catalog.length > 0) {
          TOOLS.length = 0;
          for (let i = 0; i < catalog.length; i++) {
            TOOLS.push(catalog[i]);
          }
          fullCatalogLoaded = true;
          rebuildSearchIndex();
          updateToolRenderOrder();
          renderCategories();
        }
        return TOOLS;
      })
      .catch(() => {
        fullCatalogPromise = null;
        return TOOLS;
      });
  }
  return fullCatalogPromise;
}

function syncAllToolsViewAfterCatalogLoad(appendNextPage = false) {
  const previousRendered = renderedMatchedCount;
  const previousUrls = Array.from(toolsGrid.querySelectorAll('.tool-card'), (el) => el.dataset.url);
  const nextOrder = toolRenderOrder.slice();
  const prefixChanged =
    previousUrls.length !== previousRendered ||
    previousUrls.some((url, idx) => {
      const tool = TOOLS[nextOrder[idx]];
      return !tool || tool.url !== url;
    });

  currentMatchedIndices = nextOrder;

  if (prefixChanged || previousRendered < Math.min(PAGE_SIZE, currentMatchedIndices.length)) {
    const targetCount = Math.min(
      appendNextPage ? previousRendered + PAGE_SIZE : Math.max(previousRendered, PAGE_SIZE),
      currentMatchedIndices.length
    );
    toolsGrid.replaceChildren();
    renderedMatchedCount = 0;
    if (targetCount > 0) {
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < targetCount; i++) {
        const toolIndex = currentMatchedIndices[i];
        const tool = TOOLS[toolIndex];
        if (tool) {
          fragment.appendChild(createToolCard(tool, toolIndex, i % PAGE_SIZE));
        }
      }
      toolsGrid.appendChild(fragment);
      renderedMatchedCount = targetCount;
    }
    updateLoadMoreUI();
    return;
  }

  if (appendNextPage) {
    renderMatchedSlice(false);
  } else {
    updateLoadMoreUI();
  }
}

function scheduleIdleCatalogLoad() {
  if (fullCatalogLoaded) return;
  const trigger = () => {
    ensureFullCatalog().then(() => {
      // 全量目录就绪后刷新计数与当前视图（仅在前缀顺序变化或首屏未满时重绘，避免遗漏收藏或重复卡片）
      if (currentCategory === 'all' && !searchInput.value.trim()) {
        syncAllToolsViewAfterCatalogLoad(false);
      } else if (currentCategory !== 'recent') {
        filterTools();
      }
    });
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(trigger, { timeout: 1500 });
  } else {
    setTimeout(trigger, 200);
  }
}

// ==================== URL 参数管理 ====================
function isKnownCategory(category) {
  return CATEGORIES.some((cat) => cat.id === category);
}

function getCategoryFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const category = params.get(CATEGORY_PARAM);
  if (category && isKnownCategory(category)) {
    return category;
  }

  const hashCategory = window.location.hash.slice(1);
  if (hashCategory && isKnownCategory(hashCategory)) {
    return hashCategory;
  }

  return 'all';
}

function getQueryFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return (params.get(SEARCH_PARAM) || '').trim();
}

function updateUrlParams({
  category = currentCategory,
  query = searchInput.value.trim(),
  push = false
} = {}) {
  try {
    const url = new URL(window.location.href);
    const hashCategory = url.hash.slice(1);
    if (hashCategory && isKnownCategory(hashCategory)) {
      url.hash = '';
    }

    if (!category || category === 'all') {
      url.searchParams.delete(CATEGORY_PARAM);
    } else {
      url.searchParams.set(CATEGORY_PARAM, category);
    }

    if (!query) {
      url.searchParams.delete(SEARCH_PARAM);
    } else {
      url.searchParams.set(SEARCH_PARAM, query);
    }

    if (url.href !== window.location.href) {
      if (push) {
        history.pushState({ category, query }, '', url);
      } else {
        history.replaceState({ category, query }, '', url);
      }
    }
  } catch (e) {}
}

function setCategory(category, options = {}) {
  const selectedCategory = isKnownCategory(category) ? category : 'all';
  const selectedButton = categoriesContainer.querySelector(
    '.category-btn[data-category="' + selectedCategory + '"]'
  );
  currentCategory = selectedButton ? selectedCategory : 'all';
  document.querySelectorAll('.category-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.category === currentCategory);
  });
  if (options.updateUrl) {
    updateUrlParams({ category: currentCategory, push: true });
  }
  if (currentCategory === 'recent') {
    return;
  }
  if (!fullCatalogLoaded && (currentCategory !== 'all' || searchInput.value.trim())) {
    ensureFullCatalog().then(() => filterTools());
    return;
  }
  filterTools();
}

// ==================== 主题管理 ====================
if (themeIcon) {
  const savedTheme = localStorage.getItem('theme');
  const prefersDark =
    window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const current = savedTheme || (prefersDark ? 'dark' : 'light');
  themeIcon.textContent = current === 'light' ? '☀️' : '🌙';
}

if (themeToggle) {
  themeToggle.addEventListener('click', () => {
    const isLight = htmlElement.getAttribute('data-theme') === 'light';
    const newTheme = isLight ? 'dark' : 'light';

    htmlElement.setAttribute('data-theme', newTheme);
    if (themeIcon) {
      themeIcon.textContent = newTheme === 'light' ? '☀️' : '🌙';
    }
    localStorage.setItem('theme', newTheme);
  });
}

// ==================== 收藏管理 ====================
const FAVORITES_KEY = 'html_tools_favorites_v1';
let favorites = [];

try {
  const stored = localStorage.getItem(FAVORITES_KEY);
  if (stored) {
    const parsed = JSON.parse(stored);
    favorites = Array.isArray(parsed) ? parsed : [];
  }
} catch (e) {
  console.warn('Could not load favorites:', e);
  favorites = [];
}

function saveFavorites() {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  } catch (e) {
    console.warn('Could not save favorites:', e);
  }
}

function isFavorite(url) {
  return favorites.includes(url);
}

function updateToolRenderOrder() {
  toolRenderOrder = TOOLS.map((_, index) => index).sort((a, b) => {
    const aFavorite = isFavorite(TOOLS[a].url);
    const bFavorite = isFavorite(TOOLS[b].url);
    if (aFavorite !== bFavorite) {
      return aFavorite ? -1 : 1;
    }
    return a - b;
  });
}

function refreshToolsAfterFavoriteChange() {
  updateToolRenderOrder();
  if (currentCategory === 'favorites') {
    filterTools();
  }
}

function toggleFavorite(url, btn, event) {
  event.preventDefault();
  event.stopPropagation();

  const index = favorites.indexOf(url);
  if (index > -1) {
    favorites.splice(index, 1);
    btn.classList.remove('active');
    btn.textContent = '☆';
  } else {
    favorites.push(url);
    btn.classList.add('active');
    btn.textContent = '★';
  }
  saveFavorites();
  refreshToolsAfterFavoriteChange();
}

// ==================== 渲染分类按钮 ====================
function getCategoryCounts() {
  if (!fullCatalogLoaded && typeof CATEGORY_COUNTS !== 'undefined' && CATEGORY_COUNTS) {
    return CATEGORY_COUNTS;
  }
  const counts = {};
  TOOLS.forEach((tool) => {
    counts[tool.category] = (counts[tool.category] || 0) + 1;
  });
  return counts;
}

function renderCategories() {
  categoriesContainer.replaceChildren();
  const categoryCounts = getCategoryCounts();

  const activeCategories = CATEGORIES.filter(
    (cat) => cat.id === 'all' || cat.id === 'favorites' || categoryCounts[cat.id]
  );

  if (currentCategory !== 'recent' && !activeCategories.some((cat) => cat.id === currentCategory)) {
    currentCategory = 'all';
  }

  const totalCount =
    !fullCatalogLoaded && typeof TOTAL_TOOL_COUNT !== 'undefined' ? TOTAL_TOOL_COUNT : TOOLS.length;
  const toolCountEl = document.getElementById('tool-count');
  const categoryCountEl = document.getElementById('category-count');
  if (toolCountEl) toolCountEl.textContent = totalCount;
  if (categoryCountEl) categoryCountEl.textContent = activeCategories.length - 2;

  activeCategories.forEach((cat) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'category-btn' + (cat.id === currentCategory ? ' active' : '');
    btn.dataset.category = cat.id;

    const icon = document.createElement('span');
    icon.className = 'cat-icon';
    icon.textContent = cat.icon;
    btn.appendChild(icon);

    const span = document.createElement('span');
    span.textContent = cat.name;
    btn.appendChild(span);

    if (cat.id !== 'all' && cat.id !== 'favorites' && categoryCounts[cat.id]) {
      const count = document.createElement('span');
      count.className = 'cat-count';
      count.textContent = categoryCounts[cat.id];
      btn.appendChild(count);
    }

    categoriesContainer.appendChild(btn);

    if (cat.id === 'favorites') {
      const recentBtn = document.createElement('button');
      recentBtn.type = 'button';
      recentBtn.className = 'category-btn' + (currentCategory === 'recent' ? ' active' : '');
      recentBtn.dataset.category = 'recent';
      const recentIcon = document.createElement('span');
      recentIcon.className = 'cat-icon';
      recentIcon.textContent = '🕐';
      recentBtn.appendChild(recentIcon);
      const recentLabel = document.createElement('span');
      recentLabel.textContent = '最近';
      recentBtn.appendChild(recentLabel);
      const recentCount = document.createElement('span');
      recentCount.className = 'cat-count';
      recentCount.hidden = true;
      recentBtn.appendChild(recentCount);
      categoriesContainer.appendChild(recentBtn);
    }
  });
}

// 分类按钮统一使用容器事件委托
categoriesContainer.addEventListener('click', (event) => {
  const btn = event.target.closest && event.target.closest('.category-btn');
  if (!btn || !categoriesContainer.contains(btn)) return;
  const category = btn.dataset.category;
  if (!category) return;
  if (category === 'recent') {
    currentCategory = 'recent';
    return;
  }
  setCategory(category, { updateUrl: true });
});

// ==================== 渲染工具卡片（按需增量渲染） ====================
const CLEAN_URL_HOSTS = new Set(['tools.realtime-ai.chat', 'localhost', '127.0.0.1']);
const CLEAN_URL_HOST_SUFFIXES = ['.vercel.app', '.netlify.app', '.pages.dev'];

function hostSupportsCleanUrls() {
  const hostname = (window.location.hostname || '').toLowerCase();
  return (
    CLEAN_URL_HOSTS.has(hostname) ||
    CLEAN_URL_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  );
}

function publicToolUrl(filePath) {
  if (!hostSupportsCleanUrls()) return filePath;
  if (filePath === 'index.html') return './';
  if (filePath.endsWith('/index.html')) return filePath.slice(0, -'index.html'.length);
  if (filePath.endsWith('.html')) return filePath.slice(0, -'.html'.length);
  return filePath;
}

function createToolCard(tool, index, positionInBatch) {
  const card = document.createElement('a');
  card.href = publicToolUrl(tool.url);
  card.className = 'tool-card';
  card.dataset.category = tool.category;
  card.dataset.keywords = tool.keywords;
  card.dataset.index = index;
  card.dataset.url = tool.url;
  if (positionInBatch < 16) {
    card.style.animationDelay = positionInBatch * 0.015 + 's';
  }

  const header = document.createElement('div');
  header.className = 'tool-card-header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'tool-title-group';

  const iconDiv = document.createElement('div');
  iconDiv.className = 'tool-icon';
  iconDiv.textContent = tool.icon;

  const h3 = document.createElement('h3');
  h3.textContent = tool.name;

  titleGroup.appendChild(iconDiv);
  titleGroup.appendChild(h3);

  const favBtn = document.createElement('button');
  favBtn.className = 'favorite-btn' + (isFavorite(tool.url) ? ' active' : '');
  favBtn.type = 'button';
  favBtn.setAttribute('aria-label', '收藏');
  favBtn.tabIndex = 0;
  favBtn.textContent = isFavorite(tool.url) ? '★' : '☆';
  favBtn.addEventListener('click', (e) => toggleFavorite(tool.url, favBtn, e));
  favBtn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      toggleFavorite(tool.url, favBtn, e);
    }
  });

  header.appendChild(titleGroup);
  header.appendChild(favBtn);

  const desc = document.createElement('p');
  desc.textContent = tool.desc;

  const footer = document.createElement('div');
  footer.className = 'tool-card-footer';

  const tag = document.createElement('span');
  tag.className = 'tool-tag';
  tag.textContent = tool.category;

  const arrow = document.createElement('span');
  arrow.className = 'tool-arrow';
  arrow.textContent = '→';

  footer.appendChild(tag);
  footer.appendChild(arrow);

  card.appendChild(header);
  card.appendChild(desc);
  card.appendChild(footer);

  return card;
}

function getOrCreateLoadMoreContainer() {
  let container = document.getElementById('load-more-container');
  if (!container && toolsGrid.parentNode) {
    container = document.createElement('div');
    container.id = 'load-more-container';
    container.className = 'load-more-container';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'load-more-btn';
    btn.addEventListener('click', () => {
      if (!fullCatalogLoaded) {
        ensureFullCatalog().then(() => {
          if (currentCategory === 'all' && !searchInput.value.trim()) {
            syncAllToolsViewAfterCatalogLoad(true);
          } else {
            renderMatchedSlice(false);
          }
        });
      } else {
        renderMatchedSlice(false);
      }
    });
    container.appendChild(btn);
    toolsGrid.parentNode.insertBefore(container, noResults);
  }
  return container;
}

function disconnectLoadMoreObserver() {
  if (loadMoreObserver) {
    loadMoreObserver.disconnect();
    loadMoreObserver = null;
  }
}

function updateLoadMoreUI() {
  const container = getOrCreateLoadMoreContainer();
  if (!container) return;

  const totalAvailable =
    !fullCatalogLoaded && currentCategory === 'all' && !searchInput.value.trim()
      ? Math.max(
          currentMatchedIndices.length,
          typeof TOTAL_TOOL_COUNT !== 'undefined' ? TOTAL_TOOL_COUNT : 0
        )
      : currentMatchedIndices.length;

  const hasMore = renderedMatchedCount < totalAvailable;
  container.hidden = !hasMore;
  container.style.display = hasMore ? 'flex' : 'none';

  const btn = container.querySelector('.load-more-btn');
  if (btn && hasMore) {
    const remaining = totalAvailable - renderedMatchedCount;
    btn.textContent = '加载更多工具（剩余 ' + remaining + ' 个）';
  }

  disconnectLoadMoreObserver();
  if (hasMore && typeof IntersectionObserver !== 'undefined') {
    loadMoreObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          if (!fullCatalogLoaded) {
            ensureFullCatalog().then(() => {
              if (currentCategory === 'all' && !searchInput.value.trim()) {
                syncAllToolsViewAfterCatalogLoad(true);
              } else {
                renderMatchedSlice(false);
              }
            });
          } else {
            renderMatchedSlice(false);
          }
        }
      },
      { rootMargin: '320px 0px' }
    );
    loadMoreObserver.observe(container);
  }
}

function renderMatchedSlice(reset = true) {
  if (reset) {
    toolsGrid.replaceChildren();
    renderedMatchedCount = 0;
  }

  const nextEnd = Math.min(renderedMatchedCount + PAGE_SIZE, currentMatchedIndices.length);
  if (nextEnd > renderedMatchedCount) {
    const fragment = document.createDocumentFragment();
    for (let i = renderedMatchedCount; i < nextEnd; i++) {
      const toolIndex = currentMatchedIndices[i];
      const tool = TOOLS[toolIndex];
      if (tool) {
        fragment.appendChild(createToolCard(tool, toolIndex, i - renderedMatchedCount));
      }
    }
    toolsGrid.appendChild(fragment);
    renderedMatchedCount = nextEnd;
  }

  updateLoadMoreUI();
}

function renderTools() {
  currentMatchedIndices = toolRenderOrder.slice();
  renderMatchedSlice(true);
}

// ==================== 增强搜索功能 ====================
const SYNONYMS = {
  format: ['格式化', 'beautify', 'pretty'],
  格式化: ['format', 'beautify', 'pretty'],
  compress: ['压缩', 'minify'],
  压缩: ['compress', 'minify'],
  convert: ['转换', 'transform'],
  转换: ['convert', 'transform'],
  encode: ['编码', '加密'],
  decode: ['解码', '解密'],
  编码: ['encode'],
  解码: ['decode'],
  generate: ['生成', 'create'],
  生成: ['generate', 'create'],
  calc: ['计算', 'calculate'],
  计算: ['calc', 'calculate'],
  color: ['颜色', 'colour'],
  颜色: ['color', 'colour'],
  image: ['图片', 'img'],
  图片: ['image', 'img'],
  time: ['时间', 'timestamp'],
  时间: ['time', 'timestamp'],
  regex: ['正则', 'regexp'],
  正则: ['regex', 'regexp'],
  qr: ['二维码', 'qrcode'],
  二维码: ['qr', 'qrcode']
};

let pinyinProLoader = null;
function loadPinyinPro() {
  if (typeof pinyinPro !== 'undefined' && pinyinPro.pinyin) {
    return Promise.resolve();
  }
  if (!pinyinProLoader) {
    pinyinProLoader = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/pinyin-pro@3/dist/index.js';
      script.async = true;
      script.onload = () => {
        pinyinCacheBuilt = false;
        searchIndexCache.forEach((entry) => {
          entry.namePinyin = null;
          entry.nameInitials = null;
          entry.keywordsPinyin = null;
        });
        resolve();
        if (searchInput.value.trim() && currentCategory !== 'recent') {
          filterTools();
        }
      };
      script.onerror = () => {
        pinyinProLoader = null;
        resolve();
      };
      document.head.appendChild(script);
    });
  }
  return pinyinProLoader;
}

function getPinyin(str) {
  if (typeof pinyinPro !== 'undefined' && pinyinPro.pinyin) {
    return pinyinPro.pinyin(str, { toneType: 'none' }).replace(/\s+/g, '').toLowerCase();
  }
  return String(str || '').toLowerCase();
}

function getInitials(str) {
  let initials = '';
  const words = String(str || '').split(/[\s\-_]+/);

  for (const word of words) {
    if (!word) continue;

    const isAllEnglish = /^[a-zA-Z]+$/.test(word);
    const isAllUpperCase = isAllEnglish && word === word.toUpperCase();

    if (isAllUpperCase) {
      initials += word[0].toLowerCase();
    } else if (isAllEnglish) {
      for (let i = 0; i < word.length; i++) {
        const char = word[i];
        if (i === 0 || char === char.toUpperCase()) {
          initials += char.toLowerCase();
        }
      }
    } else if (typeof pinyinPro !== 'undefined' && pinyinPro.pinyin) {
      initials += pinyinPro
        .pinyin(word, { pattern: 'first', toneType: 'none' })
        .replace(/\s+/g, '')
        .toLowerCase();
    } else {
      for (const char of word) {
        if (/[a-zA-Z]/.test(char)) {
          initials += char.toLowerCase();
        }
      }
    }
  }
  return initials;
}

function expandQuery(query) {
  const q = query.toLowerCase();
  const expanded = new Set([q]);

  if (SYNONYMS[q]) {
    SYNONYMS[q].forEach((s) => expanded.add(s.toLowerCase()));
  }

  for (const [key, values] of Object.entries(SYNONYMS)) {
    const lowerKey = key.toLowerCase();
    if (lowerKey.includes(q) || q.includes(lowerKey)) {
      expanded.add(lowerKey);
      values.forEach((v) => expanded.add(v.toLowerCase()));
    }
  }

  return Array.from(expanded);
}

function isDegenerateRepeatedQuery(query) {
  if (query.length < 3) return false;
  const first = query[0];
  for (let i = 1; i < query.length; i++) {
    if (query[i] !== first) return false;
  }
  return true;
}

// 容错匹配（允许轻微拼写重复如 jsoon -> json，禁止把 850 个 A 折叠成单个 a）
function fuzzyMatchWithTolerance(text, query) {
  text = text.toLowerCase();
  query = query.toLowerCase();

  if (query.length > 40 || isDegenerateRepeatedQuery(query)) {
    return { matched: false, score: 0 };
  }

  const normalizedQuery = query.replace(/(.)\1+/g, '$1');
  if (
    normalizedQuery !== query &&
    normalizedQuery.length >= 2 &&
    query.length - normalizedQuery.length <= 2 &&
    text.includes(normalizedQuery)
  ) {
    return { matched: true, score: 15 };
  }

  let ti = 0;
  let qi = 0;
  let skipped = 0;
  while (ti < text.length && qi < query.length) {
    if (text[ti] === query[qi]) {
      ti++;
      qi++;
    } else {
      ti++;
      if (qi > 0) {
        skipped++;
        if (skipped > 1) break;
      }
    }
  }

  if (qi === query.length) {
    return { matched: true, score: 10 - skipped * 2 };
  }

  return { matched: false, score: 0 };
}

function getSearchScore(tool, query, toolIndex) {
  const q = query.toLowerCase();
  const indexed = typeof toolIndex === 'number' ? getIndexedTool(toolIndex) : null;
  const name = indexed ? indexed.name : tool.name.toLowerCase();
  const desc = indexed ? indexed.desc : tool.desc.toLowerCase();
  const keywords = indexed ? indexed.keywords : tool.keywords.toLowerCase();
  const keywordsNoSpace = indexed ? indexed.keywordsNoSpace : keywords.replace(/\s+/g, '');

  let score = 0;

  // ===== 1. 原始查询匹配 =====
  if (name === q) return 1000;
  if (name.startsWith(q)) score += 100;
  if (name.includes(q)) score += 50;
  if (keywords.includes(q) || keywordsNoSpace.includes(q)) score += 30;
  if (desc.includes(q)) score += 20;

  // ===== 2. 拼音搜索 =====
  if (score === 0) {
    const namePinyin = indexed ? indexed.namePinyin : getPinyin(tool.name).replace(/\s+/g, '');
    const keywordsPinyin = indexed
      ? indexed.keywordsPinyin
      : getPinyin(tool.keywords).replace(/\s+/g, '');
    if (namePinyin === q) score += 80;
    else if (namePinyin.startsWith(q)) score += 60;
    else if (namePinyin.includes(q)) score += 40;
    else if (keywordsPinyin.includes(q)) score += 25;
  }

  // ===== 3. 首字母搜索 =====
  if (score === 0) {
    const nameInitials = indexed ? indexed.nameInitials : getInitials(tool.name);
    if (nameInitials === q) score += 70;
    else if (nameInitials.startsWith(q)) score += 55;
    else if (nameInitials.includes(q)) score += 35;
  }

  // ===== 4. 同义词搜索 =====
  if (score === 0 && q.length <= 24) {
    const expandedQueries = expandQuery(q);
    for (const eq of expandedQueries) {
      if (eq === q) continue;
      if (name.includes(eq)) {
        score += 45;
        break;
      }
      if (keywords.includes(eq)) {
        score += 28;
        break;
      }
      if (desc.includes(eq)) {
        score += 18;
        break;
      }
    }
  }

  // ===== 5. 容错匹配 =====
  if (score === 0 && !isDegenerateRepeatedQuery(q) && q.length <= 40) {
    const nameResult = fuzzyMatchWithTolerance(name, q);
    if (nameResult.matched) {
      score += nameResult.score;
    } else {
      const namePinyin = indexed ? indexed.namePinyin : getPinyin(tool.name).replace(/\s+/g, '');
      const pinyinResult = fuzzyMatchWithTolerance(namePinyin, q);
      if (pinyinResult.matched) {
        score += pinyinResult.score - 2;
      }
    }
  }

  // ===== 6. 子序列模糊匹配（仅限合理长度且非单字符重复查询） =====
  if (score === 0 && q.length >= 2 && q.length <= 32 && !isDegenerateRepeatedQuery(q)) {
    let fuzzyScore = 0;
    let nameIdx = -1;
    let kwIdx = -1;
    let matched = true;

    for (const char of q) {
      const foundInName = name.indexOf(char, nameIdx + 1);
      if (foundInName !== -1) {
        fuzzyScore += foundInName === nameIdx + 1 ? 3 : 2;
        nameIdx = foundInName;
      } else {
        const foundInKw = keywords.indexOf(char, kwIdx + 1);
        if (foundInKw !== -1) {
          fuzzyScore += 1;
          kwIdx = foundInKw;
        } else {
          matched = false;
          break;
        }
      }
    }

    if (matched) score = fuzzyScore;
  }

  return score;
}

// ==================== 过滤工具 ====================
function filterTools() {
  if (currentCategory === 'recent') return;

  const query = searchInput.value.toLowerCase().trim();
  const hasPinyinLib = typeof pinyinPro !== 'undefined' && Boolean(pinyinPro.pinyin);

  if (query) {
    const scored = [];
    for (let i = 0; i < toolRenderOrder.length; i++) {
      const toolIndex = toolRenderOrder[i];
      const tool = TOOLS[toolIndex];
      const matchesCategory =
        currentCategory === 'all' ||
        (currentCategory === 'favorites' && isFavorite(tool.url)) ||
        tool.category === currentCategory;
      if (!matchesCategory) continue;

      const searchScore = getSearchScore(tool, query, toolIndex);
      if (searchScore > 0) {
        scored.push({
          toolIndex,
          score: searchScore,
          isFav: isFavorite(tool.url)
        });
      }
    }

    if (hasPinyinLib) pinyinCacheBuilt = true;

    scored.sort((a, b) => {
      if (a.isFav !== b.isFav) return a.isFav ? -1 : 1;
      if (a.score !== b.score) return b.score - a.score;
      return a.toolIndex - b.toolIndex;
    });

    currentMatchedIndices = scored.map((item) => item.toolIndex);
  } else {
    currentMatchedIndices = [];
    for (let i = 0; i < toolRenderOrder.length; i++) {
      const toolIndex = toolRenderOrder[i];
      const tool = TOOLS[toolIndex];
      const matchesCategory =
        currentCategory === 'all' ||
        (currentCategory === 'favorites' && isFavorite(tool.url)) ||
        tool.category === currentCategory;
      if (matchesCategory) {
        currentMatchedIndices.push(toolIndex);
      }
    }
  }

  renderMatchedSlice(true);

  const visibleCount = currentMatchedIndices.length;
  const noResultsIcon = noResults.querySelector('.no-results-icon');
  const noResultsText = noResults.querySelector('p');

  if (visibleCount === 0) {
    if (currentCategory === 'favorites' && !query) {
      noResultsIcon.textContent = '⭐';
      noResultsText.textContent = '还没有收藏的工具';
    } else {
      noResultsIcon.textContent = '∅';
      noResultsText.textContent = '没有找到匹配的工具';
    }
    noResults.classList.add('show');
  } else {
    noResults.classList.remove('show');
  }

  if (query || currentCategory !== 'all') {
    searchResultsCount.textContent = visibleCount > 0 ? '找到 ' + visibleCount + ' 个工具' : '';
  } else {
    searchResultsCount.textContent = '';
  }
}

function handleSearchInput() {
  const rawQuery = searchInput.value.trim();
  updateUrlParams({ category: currentCategory, query: rawQuery, push: false });

  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }

  const runFilter = () => {
    if (currentCategory === 'recent') return;
    if (!fullCatalogLoaded && rawQuery) {
      ensureFullCatalog().then(() => filterTools());
      return;
    }
    filterTools();
  };

  if (!rawQuery) {
    runFilter();
  } else {
    searchDebounceTimer = setTimeout(runFilter, SEARCH_DEBOUNCE_MS);
  }
}

// ==================== 供 recent-tools.js 协作的首页桥接 API ====================
window.WebUtilsHome = {
  ensureFullCatalog,
  renderRecentTools(recentPaths, query) {
    currentCategory = 'recent';
    const rank = new Map();
    recentPaths.forEach((path, idx) => {
      if (!rank.has(path)) rank.set(path, idx);
    });

    const q = String(query || '')
      .toLowerCase()
      .trim();
    const matched = [];
    const validRecentPaths = new Set();

    for (let i = 0; i < TOOLS.length; i++) {
      const tool = TOOLS[i];
      if (!rank.has(tool.url)) continue;
      validRecentPaths.add(tool.url);
      if (!q || getSearchScore(tool, q, i) > 0) {
        matched.push({ toolIndex: i, rank: rank.get(tool.url) });
      }
    }

    matched.sort((a, b) => a.rank - b.rank);
    currentMatchedIndices = matched.map((item) => item.toolIndex);
    renderMatchedSlice(true);

    return {
      visibleCount: matched.length,
      validCount: validRecentPaths.size
    };
  }
};

// ==================== 事件绑定 ====================
searchInput.addEventListener('input', handleSearchInput);
searchInput.addEventListener('focus', loadPinyinPro, { once: true });
searchInput.addEventListener(
  'focus',
  () => {
    ensureFullCatalog();
  },
  { once: true }
);
searchInput.addEventListener('input', loadPinyinPro);

window.addEventListener('popstate', () => {
  const urlQuery = getQueryFromUrl();
  if (searchInput.value !== urlQuery) {
    searchInput.value = urlQuery;
  }
  setCategory(getCategoryFromUrl());
});

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput) {
    e.preventDefault();
    searchInput.focus();
  }
  if (e.key === 'Escape' && document.activeElement === searchInput) {
    searchInput.blur();
  }
});

// ==================== 分类展开/收起 ====================
function setupCategoriesExpand() {
  const wrapper = document.getElementById('categories-wrapper');
  const categories = document.getElementById('categories');
  const expandBtn = document.getElementById('categories-expand-btn');
  const expandBtnDesktop = document.getElementById('categories-expand-btn-desktop');
  if (!wrapper || !categories) return;

  if (expandBtnDesktop) {
    expandBtnDesktop.addEventListener('click', () => {
      const isExpanded = wrapper.classList.toggle('expanded');
      expandBtnDesktop.querySelector('.expand-text').textContent = isExpanded
        ? '收起分类'
        : '更多分类';
    });
  }

  if (expandBtn) {
    const checkOverflow = () => {
      if (window.innerWidth > 640) {
        expandBtn.style.display = 'none';
        return;
      }

      const isExpanded = wrapper.classList.contains('expanded');
      if (isExpanded) {
        expandBtn.style.display = 'flex';
        return;
      }

      const isOverflowing = categories.scrollHeight > categories.clientHeight + 5;
      expandBtn.style.display = isOverflowing ? 'flex' : 'none';
    };

    expandBtn.addEventListener('click', () => {
      const isExpanded = wrapper.classList.toggle('expanded');
      expandBtn.querySelector('.expand-text').textContent = isExpanded ? '收起' : '更多分类';
      if (expandBtnDesktop) {
        expandBtnDesktop.querySelector('.expand-text').textContent = isExpanded
          ? '收起分类'
          : '更多分类';
      }
    });

    setTimeout(checkOverflow, 100);
    window.addEventListener('resize', checkOverflow);
  }
}

// ==================== 初始化 ====================
currentCategory = getCategoryFromUrl();
const initialQuery = getQueryFromUrl();
if (initialQuery && searchInput) {
  searchInput.value = initialQuery;
}
rebuildSearchIndex();
updateToolRenderOrder();
renderCategories();
renderTools();
toolsGrid.style.minHeight = '0';

if (currentCategory !== 'recent' && (currentCategory !== 'all' || initialQuery)) {
  if (!fullCatalogLoaded) {
    ensureFullCatalog().then(() => filterTools());
  } else {
    filterTools();
  }
} else {
  scheduleIdleCatalogLoad();
}
setupCategoriesExpand();
