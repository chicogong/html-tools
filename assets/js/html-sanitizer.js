/* ==========================================================
 * html-sanitizer.js
 *
 * 轻量级纯前端 HTML / SVG 净化模块（零外部 CDN 依赖，支持离线与 standalone 导出）。
 * 通过 DOMParser + 严格标签/属性/协议白名单防御 DOM-based XSS。
 * ========================================================== */
(function (root) {
  'use strict';

  var BLOCKED_HTML_TAGS = new Set([
    'script',
    'style',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'applet',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'optgroup',
    'meta',
    'link',
    'base',
    'noscript',
    'template',
    'math',
    'svg',
    'audio',
    'video',
    'source',
    'track',
    'canvas',
    'dialog',
    'portal'
  ]);

  var BLOCKED_SVG_TAGS = new Set([
    'script',
    'foreignobject',
    'iframe',
    'frame',
    'object',
    'embed',
    'applet',
    'audio',
    'video',
    'animate',
    'animatemotion',
    'animatetransform',
    'set',
    'handler',
    'listener'
  ]);

  var SAFE_HTML_ATTRS = new Set([
    'href',
    'src',
    'alt',
    'title',
    'class',
    'id',
    'name',
    'target',
    'rel',
    'width',
    'height',
    'colspan',
    'rowspan',
    'align',
    'valign',
    'start',
    'type',
    'checked',
    'disabled',
    'open',
    'dir',
    'lang',
    'role'
  ]);

  function normalizeScheme(rawValue) {
    // 移除所有控制字符和空白，防止 java\tscript: / &#x09; 等绕过
    return String(rawValue || '')
      .replace(/[\u0000-\u0020\u007f]+/g, '')
      .toLowerCase();
  }

  function isSafeUrl(value, allowDataImage) {
    var trimmed = String(value || '').trim();
    if (!trimmed) return true;
    var normalized = normalizeScheme(trimmed);
    if (
      normalized.startsWith('javascript:') ||
      normalized.startsWith('vbscript:') ||
      normalized.startsWith('file:')
    ) {
      return false;
    }
    if (normalized.startsWith('data:')) {
      if (!allowDataImage) return false;
      return /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(normalized);
    }
    if (
      normalized.startsWith('http://') ||
      normalized.startsWith('https://') ||
      normalized.startsWith('mailto:') ||
      normalized.startsWith('tel:') ||
      normalized.startsWith('#') ||
      normalized.startsWith('/') ||
      normalized.startsWith('./') ||
      normalized.startsWith('../')
    ) {
      return true;
    }
    // 允许不含冒号的相对路径
    return !normalized.includes(':');
  }

  function hasDangerousStyle(value) {
    var normalized = normalizeScheme(value);
    return (
      normalized.includes('expression(') ||
      normalized.includes('javascript:') ||
      normalized.includes('vbscript:') ||
      normalized.includes('@import') ||
      normalized.includes('behavior:') ||
      normalized.includes('-moz-binding')
    );
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cleanHtmlNode(node) {
    var children = Array.prototype.slice.call(node.childNodes);
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.nodeType === 8) {
        // 移除注释节点，防止条件注释/解析差异绕过
        node.removeChild(child);
        continue;
      }
      if (child.nodeType !== 1) continue;

      var tag = child.tagName.toLowerCase();
      if (BLOCKED_HTML_TAGS.has(tag)) {
        node.removeChild(child);
        continue;
      }

      var attrs = Array.prototype.slice.call(child.attributes || []);
      for (var j = 0; j < attrs.length; j++) {
        var attr = attrs[j];
        var attrName = attr.name.toLowerCase();
        var attrVal = attr.value;

        if (attrName.startsWith('on') || attrName === 'srcdoc' || attrName === 'formaction') {
          child.removeAttribute(attr.name);
          continue;
        }
        if (attrName === 'style') {
          if (hasDangerousStyle(attrVal)) {
            child.removeAttribute(attr.name);
          }
          continue;
        }
        if (
          !SAFE_HTML_ATTRS.has(attrName) &&
          !attrName.startsWith('aria-') &&
          !attrName.startsWith('data-')
        ) {
          child.removeAttribute(attr.name);
          continue;
        }
        if (attrName === 'href' && !isSafeUrl(attrVal, false)) {
          child.removeAttribute(attr.name);
          continue;
        }
        if (attrName === 'src' && !isSafeUrl(attrVal, true)) {
          child.removeAttribute(attr.name);
          continue;
        }
      }

      if (tag === 'a' && child.getAttribute('target') === '_blank') {
        child.setAttribute('rel', 'noopener noreferrer');
      }

      cleanHtmlNode(child);
    }
  }

  function sanitizeHtml(dirtyHtml) {
    var input = String(dirtyHtml || '');
    if (!input) return '';

    if (typeof DOMParser === 'undefined') {
      return escapeHtml(input);
    }

    var parser = new DOMParser();
    var doc = parser.parseFromString(input, 'text/html');
    if (!doc || !doc.body) return '';

    cleanHtmlNode(doc.body);
    return doc.body.innerHTML;
  }

  function cleanSvgNode(node) {
    var children = Array.prototype.slice.call(node.childNodes);
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.nodeType === 8) {
        node.removeChild(child);
        continue;
      }
      if (child.nodeType !== 1) continue;

      var tag = (child.localName || child.tagName || '').toLowerCase();
      if (BLOCKED_SVG_TAGS.has(tag)) {
        node.removeChild(child);
        continue;
      }

      var attrs = Array.prototype.slice.call(child.attributes || []);
      for (var j = 0; j < attrs.length; j++) {
        var attr = attrs[j];
        var attrName = attr.name.toLowerCase();
        var attrVal = attr.value;

        if (attrName.startsWith('on') || attrName === 'srcdoc') {
          child.removeAttribute(attr.name);
          continue;
        }
        if (attrName === 'style' && hasDangerousStyle(attrVal)) {
          child.removeAttribute(attr.name);
          continue;
        }
        if (attrName === 'href' || attrName === 'xlink:href') {
          var safeHref =
            tag === 'use'
              ? String(attrVal || '')
                  .trim()
                  .startsWith('#')
              : isSafeUrl(attrVal, false);
          if (!safeHref) {
            child.removeAttribute(attr.name);
            continue;
          }
        }
      }

      cleanSvgNode(child);
    }
  }

  function sanitizeSvg(dirtySvg) {
    var input = String(dirtySvg || '').trim();
    if (!input) return '';

    if (typeof DOMParser === 'undefined') {
      return '';
    }

    var parser = new DOMParser();
    var doc = parser.parseFromString(input, 'image/svg+xml');
    if (!doc || doc.querySelector('parsererror')) {
      return '';
    }

    var svgEl = doc.documentElement;
    if (!svgEl || (svgEl.localName || svgEl.tagName || '').toLowerCase() !== 'svg') {
      return '';
    }

    // 清洗根 <svg> 属性
    var rootAttrs = Array.prototype.slice.call(svgEl.attributes || []);
    for (var i = 0; i < rootAttrs.length; i++) {
      var attr = rootAttrs[i];
      var name = attr.name.toLowerCase();
      if (name.startsWith('on') || (name === 'style' && hasDangerousStyle(attr.value))) {
        svgEl.removeAttribute(attr.name);
      }
    }

    cleanSvgNode(svgEl);

    if (typeof XMLSerializer !== 'undefined') {
      return new XMLSerializer().serializeToString(svgEl);
    }
    return svgEl.outerHTML || '';
  }

  var api = {
    sanitizeHtml: sanitizeHtml,
    sanitizeSvg: sanitizeSvg,
    escapeHtml: escapeHtml
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.WebUtilsSanitizer = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
