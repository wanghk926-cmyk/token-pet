import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { collectCodexAccount } from '../lib/collector.mjs';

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
