import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import crypto from 'node:crypto';
import {
  loadConfig,
  saveConfig,
  collectCodexAccount,
  detectAgyCli,
  CONFIG_PATH,
  DATA_DIR
} from './lib/collector.mjs';

function clean(s) {
  return String(s || '').trim().replace(/^["']|["']$/g, '');
}

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('\n==================================================');
    console.log('  AI 配额悬浮看板 · 多账号交互配置向导');
    console.log('==================================================');
    console.log(`配置文件：${CONFIG_PATH}\n`);

    const cfg = loadConfig();

    const printAccounts = () => {
      console.log('当前已配置账号：');
      if (cfg.accounts.length === 0) {
        console.log('  （暂无账号）');
      } else {
        cfg.accounts.forEach((a, i) => {
          const detail = a.provider === 'codex'
            ? `CODEX_HOME=${a.codexHome || '未设置'}`
            : `5h剩余=${a.snapshot?.remaining5h ?? '--'}%, 7d剩余=${a.snapshot?.remainingWeekly ?? '--'}%`;
          console.log(`  [${i + 1}] (${a.provider}) ${a.name} [${a.planLabel || '-'}] | ${detail}`);
        });
      }
      console.log('');
    };

    printAccounts();

    // Global settings quick check
    const agyDetected = await detectAgyCli(cfg.agyCliPath);
    console.log(`agy CLI 状态：${agyDetected.available ? `已检测到 (${agyDetected.path})` : '未检测到（Antigravity 默认走快照模式）'}`);
    const newAgyPath = clean(await rl.question(`设置 agy CLI 路径（直接回车保留当前 "${cfg.agyCliPath || '自动检测'}"）: `));
    if (newAgyPath) cfg.agyCliPath = newAgyPath;

    const newThreshold = clean(await rl.question(`低配额预警阈值 %（直接回车保留 ${cfg.lowQuotaThreshold}）: `));
    if (newThreshold && Number.isFinite(Number(newThreshold))) {
      cfg.lowQuotaThreshold = Math.max(5, Math.min(80, Math.round(Number(newThreshold))));
    }

    while (true) {
      console.log('\n请选择操作：');
      console.log('  1) 添加 Codex 账号（通过独立 CODEX_HOME 目录）');
      console.log('  2) 添加 Antigravity 账号（支持多号快照与倒计时）');
      console.log('  3) 更新已有 Antigravity 账号配额快照');
      console.log('  4) 删除某个账号');
      console.log('  0) 保存配置并自动校验\n');

      const choice = clean(await rl.question('输入序号 [0-4] (默认 0): ')) || '0';

      if (choice === '1') {
        const name = clean(await rl.question('  账号名称（如：Codex 工作号）: ')) || 'Codex 账号';
        const plan = clean(await rl.question('  订阅套餐（直接回车默认 Plus）: ')) || 'Plus';
        const defaultDir = path.join(DATA_DIR, 'codex-profiles', name.replace(/[\\/:*?"<>|\s]+/g, '-'));
        const codexHome = clean(await rl.question(`  CODEX_HOME 路径（直接回车使用 ${defaultDir}）: `)) || defaultDir;
        if (!fs.existsSync(codexHome)) {
          const createAns = clean(await rl.question('  目录不存在，是否自动创建该目录？(Y/n): ')).toLowerCase();
          if (createAns !== 'n') {
            fs.mkdirSync(codexHome, { recursive: true });
            console.log(`  已创建目录：${codexHome}`);
            console.log(`  后续登录该账号命令：$env:CODEX_HOME="${codexHome}"; codex login`);
          }
        }
        cfg.accounts.push({
          id: `codex-${crypto.randomBytes(4).toString('hex')}`,
          provider: 'codex',
          name,
          planLabel: plan,
          codexHome,
          enabled: true,
          sourceMode: 'sessions_log'
        });
        console.log(`  已添加 Codex 账号：${name}`);
      } else if (choice === '2') {
        const name = clean(await rl.question('  账号名称（如：Antigravity 副号）: ')) || 'Antigravity 账号';
        const plan = clean(await rl.question('  订阅套餐（直接回车默认 AI Pro）: ')) || 'AI Pro';
        const r5 = clean(await rl.question('  当前 5h 剩余百分比（0-100，可留空）: '));
        const h5 = clean(await rl.question('  距 5h 重置还有几小时（如 3.5，可留空）: '));
        const r7 = clean(await rl.question('  当前 7d 剩余百分比（0-100，可留空）: '));
        const h7 = clean(await rl.question('  距 7d 重置还有几小时（如 72，可留空）: '));
        const credits = clean(await rl.question('  AI Credits 余额（可留空）: '));
        const now = Date.now();
        cfg.accounts.push({
          id: `agy-${crypto.randomBytes(4).toString('hex')}`,
          provider: 'antigravity',
          name,
          planLabel: plan,
          enabled: true,
          sourceMode: 'cli_or_snapshot',
          useAgyCli: false,
          snapshot: {
            remaining5h: r5 !== '' ? Number(r5) : null,
            resetsAt5h: h5 !== '' ? new Date(now + Number(h5) * 3600 * 1000).toISOString() : null,
            remainingWeekly: r7 !== '' ? Number(r7) : null,
            resetsAtWeekly: h7 !== '' ? new Date(now + Number(h7) * 3600 * 1000).toISOString() : null,
            aiCredits: credits || null,
            updatedAt: new Date(now).toISOString()
          }
        });
        console.log(`  已添加 Antigravity 账号：${name}`);
      } else if (choice === '3') {
        const agyList = cfg.accounts.filter((a) => a.provider === 'antigravity');
        if (agyList.length === 0) {
          console.log('  当前没有 Antigravity 账号。');
          continue;
        }
        agyList.forEach((a, i) => console.log(`  [${i + 1}] ${a.name}`));
        const idx = Number(clean(await rl.question('  选择序号: '))) - 1;
        const target = agyList[idx];
        if (!target) {
          console.log('  序号无效。');
          continue;
        }
        const r5 = clean(await rl.question(`  5h 剩余 %（回车保留 ${target.snapshot?.remaining5h ?? '--'}）: `));
        const h5 = clean(await rl.question('  距 5h 重置还有几小时（回车不变）: '));
        const r7 = clean(await rl.question(`  7d 剩余 %（回车保留 ${target.snapshot?.remainingWeekly ?? '--'}）: `));
        const h7 = clean(await rl.question('  距 7d 重置还有几小时（回车不变）: '));
        const now = Date.now();
        target.snapshot = target.snapshot || {};
        if (r5 !== '') target.snapshot.remaining5h = Number(r5);
        if (h5 !== '') target.snapshot.resetsAt5h = new Date(now + Number(h5) * 3600 * 1000).toISOString();
        if (r7 !== '') target.snapshot.remainingWeekly = Number(r7);
        if (h7 !== '') target.snapshot.resetsAtWeekly = new Date(now + Number(h7) * 3600 * 1000).toISOString();
        target.snapshot.updatedAt = new Date(now).toISOString();
        console.log(`  已更新快照：${target.name}`);
      } else if (choice === '4') {
        printAccounts();
        const idx = Number(clean(await rl.question('  输入要删除的账号序号: '))) - 1;
        if (idx >= 0 && idx < cfg.accounts.length) {
          const [removed] = cfg.accounts.splice(idx, 1);
          console.log(`  已删除：${removed.name}`);
        }
      } else if (choice === '0') {
        break;
      }
    }

    saveConfig(cfg);
    console.log('\n[校验结果]');
    const agyCheck = await detectAgyCli(cfg.agyCliPath);
    console.log(`- agy CLI: ${agyCheck.available ? '可用 (' + agyCheck.path + ')' : '未安装（使用快照模式）'}`);
    for (const acc of cfg.accounts) {
      if (acc.provider === 'codex') {
        const res = collectCodexAccount(acc);
        const w5 = res.window5h ? `5h剩余 ${res.window5h.remainingPercent}%` : '无5h记录';
        const w7 = res.windowWeekly ? `7d剩余 ${res.windowWeekly.remainingPercent}%` : '无7d记录';
        console.log(`- [Codex] ${acc.name}: ${res.statusText} (${w5}, ${w7})`);
      } else {
        const w5 = acc.snapshot?.remaining5h ?? '--';
        const w7 = acc.snapshot?.remainingWeekly ?? '--';
        console.log(`- [Antigravity] ${acc.name}: 配置有效 (5h=${w5}%, 7d=${w7}%)`);
      }
    }
    console.log('\n配置已保存并验证完成！\n');
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('配置失败:', err.message);
  process.exit(1);
});
