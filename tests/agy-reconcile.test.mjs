import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAgyUsageJson,
  refreshParsedAgyForNow,
  extractSnapshotFromAgyParsed,
  reconcileLiveAgyUsage,
  checkSyncCliConflict
} from '../lib/collector.mjs';

const NOW = Date.parse('2026-12-25T15:00:00.000Z'); // 2026-12-25 23:00:00 +08:00

function makeLiveParsed({
  rem5h = 0,
  reset5h = '2026-12-25T19:50:00.000Z',
  rem7d = 70,
  reset7d = '2026-12-27T13:28:03.000Z',
  claudeRem5h = 100,
  claudeReset5h = null,
  claudeRem7d = 82,
  claudeReset7d = '2026-12-29T13:20:06.000Z'
} = {}) {
  return parseAgyUsageJson(
    JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  window: '5h',
                  remaining_fraction: rem5h / 100,
                  ...(reset5h ? { reset_time: reset5h } : {})
                },
                {
                  window: '7d',
                  remaining_fraction: rem7d / 100,
                  ...(reset7d ? { reset_time: reset7d } : {})
                }
              ]
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  window: '5h',
                  remaining_fraction: claudeRem5h / 100,
                  ...(claudeReset5h ? { reset_time: claudeReset5h } : {})
                },
                {
                  window: '7d',
                  remaining_fraction: claudeRem7d / 100,
                  ...(claudeReset7d ? { reset_time: claudeReset7d } : {})
                }
              ]
            }
          ]
        }
      }
    }),
    NOW
  );
}

function makeTwoAccountConfig() {
  return {
    accounts: [
      {
        id: 'agy-he',
        provider: 'antigravity',
        name: 'he***26@gmail.com',
        enabled: true,
        useAgyCli: false,
        snapshot: {
          remaining5h: 97,
          resetsAt5h: '2026-12-25T19:50:00.000Z',
          remainingWeekly: 82,
          resetsAtWeekly: '2026-12-31T02:30:31.000Z',
          claudeRemaining5h: 100,
          claudeResetsAt5h: null,
          claudeRemainingWeekly: 50,
          claudeResetsAtWeekly: '2026-12-31T06:17:33.000Z',
          updatedAt: '2026-12-25T14:50:00.000Z'
        }
      },
      {
        id: 'agy-wa',
        provider: 'antigravity',
        name: 'wa***26@gmail.com',
        enabled: true,
        useAgyCli: true,
        snapshot: {
          remaining5h: 15,
          resetsAt5h: '2026-12-25T19:40:00.000Z',
          remainingWeekly: 76,
          resetsAtWeekly: '2026-12-27T13:28:03.000Z',
          claudeRemaining5h: 100,
          claudeResetsAt5h: null,
          claudeRemainingWeekly: 82,
          claudeResetsAtWeekly: '2026-12-29T13:20:06.000Z',
          updatedAt: '2026-12-25T14:20:00.000Z'
        }
      }
    ]
  };
}

test('protobuf3 zero-omission parses active reset_time without remaining_fraction as 0%', () => {
  const parsed = parseAgyUsageJson(
    JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { window: '5h', reset_time: '2026-12-25T19:30:00.000Z' },
                { window: '7d', remaining_fraction: 0.72, reset_time: '2026-12-27T13:28:03.000Z' }
              ]
            }
          ]
        }
      }
    }),
    NOW
  );
  assert.equal(parsed.window5h.remainingPercent, 0);
  assert.equal(parsed.window5h.usedPercent, 100);
  assert.equal(parsed.window5h.resetsAt, '2026-12-25T19:30:00.000Z');
  assert.equal(parsed.window5h.resetElapsed, false);
});

test('live polling auto-updates bound account snapshot when 5h depletes to 0%', () => {
  const cfg = makeTwoAccountConfig();
  const parsedWaZero = makeLiveParsed({
    rem5h: 0,
    reset5h: '2026-12-25T19:40:00.000Z',
    rem7d: 71,
    reset7d: '2026-12-27T13:28:03.000Z'
  });

  const res = reconcileLiveAgyUsage(cfg, parsedWaZero, NOW, { persist: false });
  assert.equal(res.status, 'matched');
  assert.equal(res.activeAccountId, 'agy-wa');
  assert.equal(res.switched, false);

  const wa = cfg.accounts.find((a) => a.id === 'agy-wa');
  assert.equal(wa.snapshot.remaining5h, 0);
  assert.equal(wa.snapshot.resetsAt5h, '2026-12-25T19:40:00.000Z');
  assert.equal(wa.snapshot.remainingWeekly, 71);
});

test('auto-switches CLI binding by 7d reset fingerprint and preserves old account 0% snapshot', () => {
  const cfg = makeTwoAccountConfig();
  // Step 1: wa***26 drops to 0% and is recorded into snapshot
  const parsedWaZero = makeLiveParsed({
    rem5h: 0,
    reset5h: '2026-12-25T19:40:00.000Z',
    rem7d: 71,
    reset7d: '2026-12-27T13:28:03.000Z'
  });
  reconcileLiveAgyUsage(cfg, parsedWaZero, NOW, { persist: false });

  // Step 2: user switches Antigravity login to he***26 without clicking sync-cli
  const parsedHe = makeLiveParsed({
    rem5h: 95,
    reset5h: '2026-12-25T19:50:00.000Z',
    rem7d: 81,
    reset7d: '2026-12-31T02:30:31.000Z',
    claudeRem5h: 100,
    claudeReset5h: null,
    claudeRem7d: 50,
    claudeReset7d: '2026-12-31T06:17:33.000Z'
  });
  const res = reconcileLiveAgyUsage(cfg, parsedHe, NOW + 60_000, { persist: false });

  assert.equal(res.status, 'switched');
  assert.equal(res.switched, true);
  assert.equal(res.activeAccountId, 'agy-he');

  const wa = cfg.accounts.find((a) => a.id === 'agy-wa');
  const he = cfg.accounts.find((a) => a.id === 'agy-he');
  assert.equal(wa.useAgyCli, false);
  assert.equal(he.useAgyCli, true);
  // Crucially: wa***26 retains its 0% and true future reset time!
  assert.equal(wa.snapshot.remaining5h, 0);
  assert.equal(wa.snapshot.resetsAt5h, '2026-12-25T19:40:00.000Z');
  // And he***26 receives its fresh live values
  assert.equal(he.snapshot.remaining5h, 95);
  assert.equal(he.snapshot.remainingWeekly, 81);
});

test('refuses to overwrite bound account when CLI returns unknown active 7d reset', () => {
  const cfg = makeTwoAccountConfig();
  const parsedUnknown = makeLiveParsed({
    rem5h: 100,
    reset5h: null,
    rem7d: 99,
    reset7d: '2027-01-01T09:00:00.000Z',
    claudeRem7d: 99,
    claudeReset7d: '2027-01-01T10:00:00.000Z'
  });

  const res = reconcileLiveAgyUsage(cfg, parsedUnknown, NOW, { persist: false });
  assert.equal(res.status, 'mismatch');
  assert.equal(res.activeAccountId, null);
  assert.equal(res.boundAccountId, 'agy-wa');

  // wa***26 must remain untouched
  const wa = cfg.accounts.find((a) => a.id === 'agy-wa');
  assert.equal(wa.snapshot.remaining5h, 15);
  assert.equal(wa.snapshot.resetsAtWeekly, '2026-12-27T13:28:03.000Z');
});

test('accepts new weekly reset on same account after old weekly window expires', () => {
  const cfg = makeTwoAccountConfig();
  const afterExpiry = Date.parse('2026-12-30T00:00:00.000Z');
  const parsedNewWeek = makeLiveParsed({
    rem5h: 88,
    reset5h: '2026-12-30T05:00:00.000Z',
    rem7d: 96,
    reset7d: '2027-01-06T00:00:00.000Z',
    claudeRem7d: 100,
    claudeReset7d: null
  });

  const res = reconcileLiveAgyUsage(cfg, parsedNewWeek, afterExpiry, { persist: false });
  assert.equal(res.status, 'matched');
  assert.equal(res.activeAccountId, 'agy-wa');
  const wa = cfg.accounts.find((a) => a.id === 'agy-wa');
  assert.equal(wa.snapshot.resetsAtWeekly, '2027-01-06T00:00:00.000Z');
});

test('checkSyncCliConflict blocks cross-account overwrite when CLI matches another account', () => {
  const cfg = makeTwoAccountConfig();
  const parsedHe = makeLiveParsed({
    rem5h: 97,
    reset5h: '2026-12-25T19:50:00.000Z',
    rem7d: 82,
    reset7d: '2026-12-31T02:30:31.000Z',
    claudeRem7d: 50,
    claudeReset7d: '2026-12-31T06:17:33.000Z'
  });

  // Trying to sync he***26's CLI onto wa***26 should conflict
  const conflict = checkSyncCliConflict(cfg, 'agy-wa', parsedHe, NOW);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.matchedAccount.id, 'agy-he');

  // Syncing he***26's CLI onto he***26 itself should succeed
  const ok = checkSyncCliConflict(cfg, 'agy-he', parsedHe, NOW);
  assert.equal(ok.conflict, false);
});

test('extractSnapshotFromAgyParsed clears stale resetsAt5h when live window is 100% idle (null reset)', () => {
  const parsedIdle = makeLiveParsed({ rem5h: 100, reset5h: null });
  const prev = { remaining5h: 2, resetsAt5h: '2026-12-25T07:46:30.000Z' };
  const next = extractSnapshotFromAgyParsed(parsedIdle, prev, NOW);
  assert.equal(next.remaining5h, 100);
  assert.equal(next.resetsAt5h, null);
});

test('refreshParsedAgyForNow recomputes countdown and expiry from resetsAt', () => {
  const parsed = makeLiveParsed({ rem5h: 10, reset5h: '2026-12-25T15:10:00.000Z' });
  assert.equal(parsed.window5h.resetsInSec, 600);
  const later = refreshParsedAgyForNow(parsed, NOW + 300_000);
  assert.equal(later.window5h.resetsInSec, 300);
  assert.equal(later.window5h.remainingPercent, 10);

  const afterReset = refreshParsedAgyForNow(parsed, NOW + 700_000);
  assert.equal(afterReset.window5h.resetElapsed, true);
  assert.equal(afterReset.window5h.remainingPercent, 100);
});
