import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { collectCodexAccount, parseCodexSessionFile } from '../lib/collector.mjs';

test('Codex 按最新有效额度事件选择窗口，忽略旧会话后续无额度记录和文件修改时间', t => {
  const codexHome = fs.mkdtempSync(path.join(import.meta.dirname, 'quota-'));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
  const dir = path.join(codexHome, 'sessions');
  fs.mkdirSync(dir);
  const now = Date.now();
  const event = (offset, used) => JSON.stringify({
    type: 'event_msg', timestamp: new Date(now + offset).toISOString(),
    payload: { type: 'token_count', rate_limits: used == null ? null : {
      primary: { used_percent: used, window_minutes: 300, resets_at: Math.floor(now / 1000) + 600 }
    }}
  }) + '\n';
  const main = path.join(dir, 'main.jsonl');
  fs.writeFileSync(main, event(-2000, 52));
  fs.utimesSync(main, new Date(now - 60000), new Date(now - 60000));
  fs.writeFileSync(path.join(dir, 'child.jsonl'), event(-3000, 4) + event(-1000, null));
  const read = () => collectCodexAccount({ codexHome }, now).window5h.usedPercent;
  assert.equal(read(), 52);
  fs.appendFileSync(main, event(0, 55));
  assert.equal(read(), 55);
});

test('parseCodexSessionFile 倒序分块读取：跳过超大非额度行并正确拼接跨块多字节 token_count 行', t => {
  const tmpDir = fs.mkdtempSync(path.join(import.meta.dirname, 'chunk-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const file = path.join(tmpDir, 'huge.jsonl');
  const now = Date.now();
  const validLine = JSON.stringify({
    type: 'event_msg',
    timestamp: new Date(now - 2000).toISOString(),
    payload: {
      type: 'token_count',
      note: '跨块多字节中文校验字段'.repeat(8),
      info: {
        total_token_usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 200, total_tokens: 1200 },
        model_context_window: 258400
      },
      rate_limits: {
        limit_id: 'codex',
        primary: { used_percent: 96, window_minutes: 300, resets_at: Math.floor(now / 1000) + 1800 },
        secondary: { used_percent: 15, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 86400 }
      }
    }
  });
  const nullLimitLine = JSON.stringify({
    type: 'event_msg',
    timestamp: new Date(now - 1000).toISOString(),
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 200, total_tokens: 1200 } },
      rate_limits: { limit_id: 'premium', primary: null, secondary: null }
    }
  });
  const hugePayload = JSON.stringify({ type: 'response_item', note: '中文前缀', blob: 'A'.repeat(4000) });
  // 模拟：前有超大图片行、中间是有效额度行、末尾夹杂另一条超大行和一条 primary:null 的 premium 事件
  fs.writeFileSync(file, `${hugePayload}\n${validLine}\r\n${hugePayload}\n${nullLimitLine}\n`, 'utf8');

  const parsed = parseCodexSessionFile(file, { chunkSize: 128, maxLineBytes: 2048 });
  assert.ok(parsed);
  assert.equal(parsed.rateLimits.primary.used_percent, 96);
  assert.equal(parsed.rateLimits.secondary.used_percent, 15);
  assert.equal(parsed.tokenUsage.total_tokens, 1200);
  assert.equal(parsed.modelContextWindow, 258400);
});
