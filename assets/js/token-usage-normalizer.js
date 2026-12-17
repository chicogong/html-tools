/* ==========================================================
 * token-usage-normalizer.js
 *
 * 原生 LLM API usage 口径核对核心逻辑（纯前端 / 离线可用）。
 * 支持协议：
 *   - responses : OpenAI Responses API
 *   - chat      : OpenAI Chat Completions API
 *   - messages  : Anthropic Messages API
 *
 * 口径与边界规则参考 MIT 许可项目 m8500321/token-bill-check (usage-normalizer)。
 * 全部整数运算采用 BigInt，避免超大累计计数丢失精度。
 * ========================================================== */

(function (globalScope) {
  'use strict';

  var FORMATS = {
    responses: {
      id: 'responses',
      label: 'OpenAI Responses',
      input: 'input_tokens',
      output: 'output_tokens',
      details: 'input_tokens_details',
      optionalCache: false,
      formula: '普通输入 = input_tokens - cached_tokens - cache_write_tokens'
    },
    chat: {
      id: 'chat',
      label: 'OpenAI Chat Completions',
      input: 'prompt_tokens',
      output: 'completion_tokens',
      details: 'prompt_tokens_details',
      optionalCache: true,
      formula: '普通输入 = prompt_tokens - cached_tokens - cache_write_tokens'
    },
    messages: {
      id: 'messages',
      label: 'Anthropic Messages',
      input: 'input_tokens',
      output: 'output_tokens',
      details: null,
      optionalCache: true,
      formula: '总输入 = input_tokens + cache_read_input_tokens + cache_creation_input_tokens'
    }
  };

  var SYNTHETIC_SAMPLES = {
    responses: {
      label: 'OpenAI Responses 合成样例',
      format: 'responses',
      assumeMissingCacheZero: false,
      note: '完整原生字段：9,036 总输入中含 8,960 缓存读取与 0 缓存写入，output_tokens_details 不重复累加。',
      payload: {
        id: 'resp_synthetic_001',
        object: 'response',
        model: 'gpt-4.1-mini',
        status: 'completed',
        usage: {
          input_tokens: 9036,
          input_tokens_details: {
            cached_tokens: 8960,
            cache_write_tokens: 0
          },
          output_tokens: 120,
          output_tokens_details: {
            reasoning_tokens: 74
          },
          total_tokens: 9156
        }
      }
    },
    chat: {
      label: 'OpenAI Chat Completions 合成样例',
      format: 'chat',
      assumeMissingCacheZero: false,
      note: '未返回 cache_write_tokens：默认标记待核，勾选「缺失的可选缓存字段按 0 处理」后可完成复算。',
      payload: {
        id: 'chatcmpl-synthetic-001',
        object: 'chat.completion',
        model: 'gpt-4o-mini',
        usage: {
          prompt_tokens: 9036,
          prompt_tokens_details: {
            cached_tokens: 8960
          },
          completion_tokens: 120,
          completion_tokens_details: {
            reasoning_tokens: 0
          },
          total_tokens: 9156
        }
      }
    },
    messages: {
      label: 'Anthropic Messages 合成样例',
      format: 'messages',
      assumeMissingCacheZero: false,
      note: 'Anthropic 的 input_tokens 仅为普通输入（76），需加上缓存读取（8,960）与写入（0）才得总输入 9,036。',
      payload: {
        id: 'msg_synthetic_001',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-20250514',
        usage: {
          input_tokens: 76,
          cache_read_input_tokens: 8960,
          cache_creation_input_tokens: 0,
          output_tokens: 120
        }
      }
    }
  };

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function readCount(value, field) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(field + ' 应为 JSON 安全范围内的非负整数。');
    }
    return BigInt(value);
  }

  function formatPercent(read, total) {
    if (total === 0n) return null;
    var scaled = (read * 10000n + total / 2n) / total;
    var integerPart = scaled / 100n;
    var fractionPart = (scaled % 100n).toString().padStart(2, '0');
    return integerPart.toString() + '.' + fractionPart + '%';
  }

  function formatGrouping(decimalString) {
    if (typeof decimalString !== 'string' || !/^\d+$/.test(decimalString)) {
      return String(decimalString == null ? '—' : decimalString);
    }
    return decimalString.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * 严格按指定原生接口口径标准化单次响应或 usage 对象。
   * 遇到缺失必需字段、非法数值、兼容层 billing_usage 或协议混用时抛出明确错误。
   */
  function normalizeUsage(report, formatName, options) {
    var opts = options || {};
    var assumeMissingCacheZero = Boolean(opts.assumeMissingCacheZero);
    var format = hasOwn(FORMATS, formatName) ? FORMATS[formatName] : null;

    if (!format) {
      throw new Error('请选择请求的原生接口。');
    }
    if (!isRecord(report)) {
      throw new Error('请传入单次最终响应或其中的 usage 对象。');
    }

    var usage = hasOwn(report, 'usage') ? report.usage : report;
    if (!isRecord(usage)) {
      throw new Error('usage 需要是有完整计数的对象。');
    }

    if (hasOwn(report, 'billing_usage') || hasOwn(usage, 'billing_usage')) {
      throw new Error('检测到 billing_usage。请先核实转换口径，再取独立的原生 usage。');
    }

    var hasAnthropicCacheField =
      hasOwn(usage, 'cache_read_input_tokens') || hasOwn(usage, 'cache_creation_input_tokens');

    if (
      (formatName === 'chat' && hasOwn(usage, 'input_tokens')) ||
      (formatName !== 'chat' && hasOwn(usage, 'prompt_tokens')) ||
      (formatName === 'messages' && hasOwn(usage, 'input_tokens_details')) ||
      (formatName !== 'messages' && hasAnthropicCacheField)
    ) {
      throw new Error('输入中出现与所选接口不一致的用量字段，请核对来源。');
    }

    var input = readCount(usage[format.input], format.input);
    var output = readCount(usage[format.output], format.output);
    var zeroAssumptions = [];

    function readCache(value, field) {
      if (value == null) {
        if (!format.optionalCache || !assumeMissingCacheZero) {
          throw new Error('缺少 ' + field + '，请核对原始字段。');
        }
        zeroAssumptions.push(field);
        return 0n;
      }
      return readCount(value, field);
    }

    var read;
    var write;
    var ordinary;
    var total;

    if (format.details) {
      var details = usage[format.details];
      if (details != null && !isRecord(details)) {
        throw new Error(format.details + ' 应为对象。');
      }
      read = readCache(
        details ? details.cached_tokens : undefined,
        format.details + '.cached_tokens'
      );
      write = readCache(
        details ? details.cache_write_tokens : undefined,
        format.details + '.cache_write_tokens'
      );
      total = input;
      ordinary = total - read - write;
      if (ordinary < 0n) {
        throw new Error('缓存读写之和大于该响应的输入总数。');
      }
    } else {
      read = readCache(usage.cache_read_input_tokens, 'cache_read_input_tokens');
      write = readCache(usage.cache_creation_input_tokens, 'cache_creation_input_tokens');
      ordinary = input;
      total = ordinary + read + write;
    }

    return {
      format: formatName,
      totalInputTokens: total.toString(),
      ordinaryInputTokens: ordinary.toString(),
      cacheReadTokens: read.toString(),
      cacheWriteTokens: write.toString(),
      outputTokens: output.toString(),
      cacheReadRate: formatPercent(read, total),
      zeroAssumptions: zeroAssumptions
    };
  }

  /**
   * 解析原始 JSON 文本并返回面向界面展示的结构化核对结果。
   */
  function analyzeUsageText(rawText, formatName, options) {
    var trimmed = typeof rawText === 'string' ? rawText.trim() : '';
    if (!trimmed) {
      return {
        ok: false,
        status: 'empty',
        reason: '请粘贴单次 API 最终响应 JSON 或其中的 usage 对象，或先加载上方内置合成样例。'
      };
    }

    var parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        ok: false,
        status: 'pending_review',
        reason: 'JSON 解析失败：' + (err && err.message ? err.message : '请检查语法格式。')
      };
    }

    try {
      var normalized = normalizeUsage(parsed, formatName, options);
      return {
        ok: true,
        status: 'verified',
        result: normalized,
        canConfirmZeroAssumption: false
      };
    } catch (err) {
      var reason = err && err.message ? err.message : '输入数据无法完成口径核对。';
      var format = hasOwn(FORMATS, formatName) ? FORMATS[formatName] : null;
      var assumeZero = Boolean(options && options.assumeMissingCacheZero);
      var canConfirmZero =
        Boolean(format && format.optionalCache && !assumeZero) &&
        /^缺少\s+/.test(reason) &&
        (reason.indexOf('cached_tokens') !== -1 ||
          reason.indexOf('cache_write_tokens') !== -1 ||
          reason.indexOf('cache_read_input_tokens') !== -1 ||
          reason.indexOf('cache_creation_input_tokens') !== -1);

      return {
        ok: false,
        status: 'pending_review',
        reason: reason,
        canConfirmZeroAssumption: canConfirmZero
      };
    }
  }

  var api = {
    FORMATS: FORMATS,
    SYNTHETIC_SAMPLES: SYNTHETIC_SAMPLES,
    normalizeUsage: normalizeUsage,
    analyzeUsageText: analyzeUsageText,
    formatGrouping: formatGrouping
  };

  if (globalScope) {
    globalScope.TokenUsageNormalizer = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
