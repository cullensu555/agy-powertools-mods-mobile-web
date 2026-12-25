import test from 'node:test';
import assert from 'node:assert/strict';
import { readWebSessionViewOptions, WEB_SESSION_LIMITS, webSessionView } from '../lib/web-session-view.mjs';

test('长会话明细裁剪必须返回完整数量与截断标记', () => {
  const result = webSessionView({ turns: Array.from({ length: 101 }, () => ({})), requests: Array.from({ length: 501 }, () => ({})) });
  assert.equal(result.totalTurnCount, 101);
  assert.equal(result.totalRequestCount, 501);
  assert.equal(result.turnsTruncated, true);
  assert.equal(result.requestsTruncated, true);
  assert.equal(result.turns.length, 100);
  assert.equal(result.requests.length, 500);
  assert.deepEqual(result.turnRange, { start: 1, end: 101 });
  assert.deepEqual(result.requestRange, { start: 1, end: 501 });
});

test('明细支持明确的半开索引页及原 UI stepIndex 单轮定位，不泄漏正文', () => {
  const value = {
    turns: Array.from({ length: 120 }, (_, i) => ({ turnNumber: i + 1, stepIndexStart: i * 3, stepIndexEnd: i * 3 + 2, prompt: 'private prompt' })),
    requests: Array.from({ length: 600 }, (_, i) => ({ id: `req-${i}`, outputPreview: 'private output' }))
  };
  const first = webSessionView(value, 10000, { turnRange: { start: 0, end: 20 }, requestRange: { start: 0, end: 100 } });
  assert.deepEqual(first.turns.map(turn => turn.turnNumber), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(first.requests[0].id, 'req-0');
  assert.equal(first.requests.at(-1).id, 'req-99');
  assert.deepEqual(first.detailLimits, WEB_SESSION_LIMITS);
  assert.equal(first.turnsTruncated, true);
  assert.equal(first.requestsTruncated, true);
  assert.doesNotMatch(JSON.stringify(first), /private/);

  const single = webSessionView(value, 10000, { turnStepIndex: 4 });
  assert.equal(single.turns.length, 1);
  assert.equal(single.turns[0].turnNumber, 2);
  assert.deepEqual(single.turnRange, { start: 1, end: 2 });

  const missing = webSessionView(value, 10000, { turnStepIndex: 1000 });
  assert.deepEqual(missing.turns, []);

  const beyond = webSessionView(value, 10000, { turnRange: { start: 150, end: 160 } });
  assert.deepEqual(beyond.turnRange, { start: 120, end: 120 });
  assert.deepEqual(beyond.turns, []);
  assert.equal(value.turns.length, 120);
  assert.equal(value.requests.length, 600);
});

test('范围契约拒绝超限、类型混淆、额外字段和混合单轮定位', () => {
  for (const range of [null, [], {}, { start: -1, end: 1 }, { start: 0, end: 0 }, { start: 2, end: 1 },
    { start: '0', end: 1 }, { start: 0.5, end: 1 }, { start: 0, end: 101 },
    { start: 0, end: Number.MAX_SAFE_INTEGER + 1 }, { start: 0, end: 1, path: 'private' }]) {
    assert.throws(() => readWebSessionViewOptions({ turnRange: range }), /范围无效/);
    assert.throws(() => webSessionView({}, 10000, { turnRange: range }), /范围无效/);
  }
  assert.throws(() => readWebSessionViewOptions({ requestRange: { start: 0, end: 501 } }), /范围无效/);
  for (const turnStepIndex of [-1, '0', 0.5, null]) assert.throws(() => readWebSessionViewOptions({ turnStepIndex }), /索引无效/);
  assert.throws(() => readWebSessionViewOptions({ turnStepIndex: 0, turnRange: { start: 0, end: 1 } }), /索引无效/);
});
