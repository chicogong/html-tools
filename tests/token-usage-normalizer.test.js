/**
 * Token 用量口径核对台：核心口径计算、边界拒绝、内置合成样例与离线导出校验。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { execFileSync } from 'child_process';
import { section, test, assert, readText, ROOT } from './_harness.js';

section('Token 用量口径核对台');

const source = readText('assets/js/token-usage-normalizer.js');
const sandbox = {
  BigInt,
  Boolean,
  Error,
  JSON,
  Number,
  Object,
  RegExp,
  String,
  Array
};
sandbox.globalThis = sandbox;
vm.runInNewContext(source, sandbox, { filename: 'token-usage-normalizer.js' });

const api = sandbox.TokenUsageNormalizer;
const { normalizeUsage, analyzeUsageText, SYNTHETIC_SAMPLES } = api;

const responseUsage = {
  input_tokens: 9036,
  input_tokens_details: { cached_tokens: 8960, cache_write_tokens: 0 },
  output_tokens: 120,
  output_tokens_details: { reasoning_tokens: 74 }
};
const chatUsage = {
  prompt_tokens: 9036,
  prompt_tokens_details: { cached_tokens: 8960 },
  completion_tokens: 120
};
const messagesUsage = {
  input_tokens: 76,
  cache_read_input_tokens: 8960,
  cache_creation_input_tokens: 0,
  output_tokens: 120
};
const confirmed = { assumeMissingCacheZero: true };

function assertThrows(fn, pattern, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert(caught !== null, `${label}: 期望抛出错误，但未抛出`);
  assert(
    pattern.test(caught.message),
    `${label}: 错误信息不匹配 ${pattern}，实际为 "${caught.message}"`
  );
}

test('OpenAI Responses 扣除缓存读写，输出明细不重复累加', () => {
  const result = normalizeUsage({ usage: responseUsage }, 'responses');
  assert(
    JSON.stringify(result) ===
      JSON.stringify({
        format: 'responses',
        totalInputTokens: '9036',
        ordinaryInputTokens: '76',
        cacheReadTokens: '8960',
        cacheWriteTokens: '0',
        outputTokens: '120',
        cacheReadRate: '99.16%',
        zeroAssumptions: []
      }),
    `Responses 结果不符: ${JSON.stringify(result)}`
  );

  const writes = normalizeUsage(
    { ...responseUsage, input_tokens_details: { cached_tokens: 200, cache_write_tokens: 300 } },
    'responses'
  );
  assert(writes.ordinaryInputTokens === '8536', '含写缓存时普通输入应扣除读写之和');
  assert(writes.cacheWriteTokens === '300', '写缓存应记录为 300');
});

test('Anthropic Messages 普通输入与缓存读写相加得到总输入', () => {
  const result = normalizeUsage(messagesUsage, 'messages');
  assert(
    JSON.stringify(result) ===
      JSON.stringify({
        format: 'messages',
        totalInputTokens: '9036',
        ordinaryInputTokens: '76',
        cacheReadTokens: '8960',
        cacheWriteTokens: '0',
        outputTokens: '120',
        cacheReadRate: '99.16%',
        zeroAssumptions: []
      }),
    `Messages 结果不符: ${JSON.stringify(result)}`
  );
});

test('OpenAI Chat 缺失可选缓存字段默认待核，确认后补零并记录 zeroAssumptions', () => {
  assertThrows(() => normalizeUsage(chatUsage, 'chat'), /cache_write_tokens/, 'Chat 未确认补零');

  const result = normalizeUsage(chatUsage, 'chat', confirmed);
  assert(result.ordinaryInputTokens === '76', 'Chat 补零后普通输入应为 76');
  assert(result.cacheReadRate === '99.16%', 'Chat 补零后命中率应为 99.16%');
  assert(
    JSON.stringify(result.zeroAssumptions) ===
      JSON.stringify(['prompt_tokens_details.cache_write_tokens']),
    `zeroAssumptions 记录不符: ${JSON.stringify(result.zeroAssumptions)}`
  );

  const noDetails = normalizeUsage({ prompt_tokens: 2, completion_tokens: 1 }, 'chat', confirmed);
  assert(noDetails.zeroAssumptions.length === 2, '缺少整个 details 时应记录两项补零假设');
});

test('OpenAI Responses 缺失必需缓存字段时即使勾选补零仍标记待核', () => {
  assertThrows(
    () =>
      normalizeUsage(
        { ...responseUsage, input_tokens_details: { cached_tokens: 5 } },
        'responses',
        confirmed
      ),
    /cache_write_tokens/,
    'Responses 缺 cache_write_tokens'
  );
});

test('Anthropic 中 null 与明确 0 区分处理', () => {
  const absent = { ...messagesUsage, cache_creation_input_tokens: null };
  assertThrows(
    () => normalizeUsage(absent, 'messages'),
    /cache_creation_input_tokens/,
    'Anthropic null 未确认补零'
  );

  const result = normalizeUsage(absent, 'messages', confirmed);
  assert(
    JSON.stringify(result.zeroAssumptions) === JSON.stringify(['cache_creation_input_tokens']),
    'Anthropic null 补零应记入 zeroAssumptions'
  );
});

test('拒绝 billing_usage 及互斥协议字段', () => {
  assertThrows(
    () => normalizeUsage({ usage: responseUsage, billing_usage: {} }, 'responses'),
    /billing_usage/,
    '顶层 billing_usage'
  );
  assertThrows(
    () => normalizeUsage({ ...responseUsage, billing_usage: {} }, 'responses'),
    /billing_usage/,
    'usage 内 billing_usage'
  );
  assertThrows(
    () => normalizeUsage({ ...responseUsage, cache_read_input_tokens: 12 }, 'responses'),
    /不一致/,
    'Responses 混入 Anthropic 字段'
  );
  assertThrows(
    () => normalizeUsage({ ...messagesUsage, input_tokens_details: {} }, 'messages'),
    /不一致/,
    'Messages 混入 Responses 字段'
  );
  assertThrows(
    () => normalizeUsage({ ...chatUsage, input_tokens: 10 }, 'chat'),
    /不一致/,
    'Chat 混入 input_tokens'
  );
});

test('拒绝负数、小数、字符串、超安全整数、数组与过大缓存计数', () => {
  for (const invalid of [-1, 0.2, Number.MAX_SAFE_INTEGER + 1, '9036']) {
    assertThrows(
      () => normalizeUsage({ ...responseUsage, input_tokens: invalid }, 'responses'),
      /非负整数/,
      `非法值 ${String(invalid)}`
    );
  }
  assertThrows(
    () => normalizeUsage({ ...responseUsage, input_tokens: 100 }, 'responses'),
    /输入总数/,
    '缓存之和大于总输入'
  );
  assertThrows(() => normalizeUsage([responseUsage], 'responses'), /单次/, '拒绝数组输入');
});

test('零分母返回 null，超安全整数合计输出精确十进制字符串', () => {
  const empty = {
    input_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 1
  };
  assert(normalizeUsage(empty, 'messages').cacheReadRate === null, '总输入为 0 时命中率应为 null');

  const large = {
    ...messagesUsage,
    input_tokens: Number.MAX_SAFE_INTEGER,
    cache_read_input_tokens: 9
  };
  assert(
    normalizeUsage(large, 'messages').totalInputTokens === '9007199254741000',
    'BigInt 合计结果应精确到个位'
  );
});

test('三份内置合成样例口径与待核行为正确', () => {
  const resp = analyzeUsageText(JSON.stringify(SYNTHETIC_SAMPLES.responses.payload), 'responses');
  assert(resp.ok && resp.result.ordinaryInputTokens === '76', 'Responses 样例应直接核对通过');

  const chatPending = analyzeUsageText(JSON.stringify(SYNTHETIC_SAMPLES.chat.payload), 'chat');
  assert(
    !chatPending.ok &&
      chatPending.status === 'pending_review' &&
      chatPending.canConfirmZeroAssumption,
    'Chat 样例默认应标待核并提示可确认补零'
  );

  const chatConfirmed = analyzeUsageText(
    JSON.stringify(SYNTHETIC_SAMPLES.chat.payload),
    'chat',
    confirmed
  );
  assert(
    chatConfirmed.ok &&
      chatConfirmed.result.ordinaryInputTokens === '76' &&
      chatConfirmed.result.cacheReadRate === '99.16%',
    'Chat 样例勾选补零后应得出 76 / 99.16%'
  );

  const msg = analyzeUsageText(JSON.stringify(SYNTHETIC_SAMPLES.messages.payload), 'messages');
  assert(
    msg.ok && msg.result.totalInputTokens === '9036' && msg.result.cacheReadRate === '99.16%',
    'Messages 样例应得出 9036 / 99.16%'
  );
});

test('支持 standalone 离线导出且无外部脚本或字体外链', () => {
  const toolPath = 'tools/ai/token-usage-normalizer.html';
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webutils-tun-standalone-'));
  try {
    execFileSync('node', ['scripts/export-standalone.mjs', toolPath, outDir], {
      cwd: ROOT,
      stdio: 'pipe'
    });
    const exported = fs.readFileSync(path.join(outDir, toolPath), 'utf8');
    assert(
      exported.includes('data-standalone-inlined="assets/js/token-usage-normalizer.js"'),
      'standalone 导出应内联 token-usage-normalizer.js'
    );
    assert(
      exported.includes('data-standalone-inlined="assets/css/tool-base.css"'),
      'standalone 导出应内联 tool-base.css'
    );
    assert(
      exported.includes('data-standalone-inlined="assets/js/tool-chrome.js"'),
      'standalone 导出应内联 tool-chrome.js'
    );
    assert(!/fonts\.googleapis\.com/i.test(exported), '离线工具页不应包含外部字体外链');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
