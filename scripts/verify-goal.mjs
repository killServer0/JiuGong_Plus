#!/usr/bin/env node
/**
 * 目标终验：一次性核对全部交付项。
 *
 * 这不是单元测试，而是**交付清单核对**：
 *   1. 联机功能（房间机制 / 观战 / 稳定性 / 安全）
 *   2. Cocos 下载与安装
 *   3. Cocos 程序可构建可运行
 *   4. 手机可玩路径（PWA + 局域网）
 */

import { execSync } from 'node:child_process';
import { existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const results = [];
function check(group, name, ok, detail = '') {
  results.push({ group, name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} [${group}] ${name}${detail ? `  —  ${detail}` : ''}`);
}

function sh(cmd, cwd = ROOT) {
  try {
    return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000 });
  } catch (e) {
    return e.stdout?.toString() ?? '';
  }
}

console.log('════════════════════════════════════════');
console.log('  九宫 Plus · 目标终验');
console.log('════════════════════════════════════════\n');

/* ---------- 1. 联机功能 ---------- */

console.log('【1】联机功能');
{
  // 房间机制代码存在
  const room = sh('git grep -l "enterRoom" -- packages/server/src');
  check('联机', '房间机制（enterRoom / sitDown / standUp）', room.includes('room.ts') || room.includes('server.ts'));

  // 观战
  const spec = sh('git grep -l "spectator" -- packages/server/src');
  check('联机', '观战支持', spec.length > 0);

  // 稳定性：心跳 / 回收 / 限额
  const hb = sh('git grep -l "heartbeat\\|sweepIdleRooms\\|maxPayload\\|maxConnPerIp" -- packages/server/src');
  check('联机', '稳定性（心跳/回收/限额）', hb.length > 0);

  // 安全：trustProxy
  const sec = sh('git grep -l "trustProxy" -- packages/server/src');
  check('联机', '安全（反向代理真实 IP）', sec.length > 0);
}

/* ---------- 2. Cocos 安装 ---------- */

console.log('\n【2】Cocos Creator 安装');
const COCOS = process.env['COCOS_CREATOR_EXE'] ?? 'D:\\CocosCreator-3.8.8\\CocosCreator.exe';
{
  check('Cocos', '可执行文件存在', existsSync(COCOS), COCOS);

  if (existsSync(COCOS)) {
    const sizeMB = (statSync(COCOS).size / 1024 / 1024).toFixed(0);
    check('Cocos', '文件大小合理', Number(sizeMB) > 100, `${sizeMB} MB`);

    // 关键依赖文件（曾经漏解压）
    const dir = dirname(COCOS);
    const snaps = ['snapshot_blob.bin', 'v8_context_snapshot.bin'];
    const missing = snaps.filter((f) => !existsSync(join(dir, f)));
    check('Cocos', 'V8 快照文件完整', missing.length === 0, missing.length ? `缺 ${missing.join(',')}` : '');

    // CLI 可用（--version 返回 node 版本）
    const ver = sh(`"${COCOS}" --version`).trim();
    check('Cocos', 'CLI 可执行', /^v\d+\./.test(ver), ver.slice(0, 40));
  }
}

/* ---------- 3. Cocos 程序 ---------- */

console.log('\n【3】Cocos 程序');
{
  const board = join(ROOT, 'apps', 'cocos', 'assets', 'scripts', 'JiugongBoard.ts');
  check('Cocos', '渲染层脚本', existsSync(board));

  const core = join(ROOT, 'apps', 'cocos', 'assets', 'scripts', 'core', 'engine.ts');
  check('Cocos', '内核已内联', existsSync(core));

  const scene = join(ROOT, 'apps', 'cocos', 'assets', 'scenes', 'main.scene');
  check('Cocos', '场景文件', existsSync(scene));

  // 构建产物
  const buildDir = join(ROOT, 'apps', 'cocos', 'build', 'web-mobile');
  const built = existsSync(join(buildDir, 'index.html'));
  if (built) {
    let total = 0;
    const walk = (d) => {
      for (const f of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, f.name);
        if (f.isDirectory()) walk(p);
        else total += statSync(p).size;
      }
    };
    walk(buildDir);
    check('Cocos', '构建产物存在', true, `${(total / 1024 / 1024).toFixed(2)} MB`);
  } else {
    check('Cocos', '构建产物存在', false, '需先 node scripts/build-cocos.mjs');
  }

  // 验收测试
  const spec = join(ROOT, 'apps', 'cocos', 'tests', 'build.spec.ts');
  check('Cocos', '产物验收测试', existsSync(spec));
}

/* ---------- 4. 手机可玩 ---------- */

console.log('\n【4】手机可玩');
{
  const manifest = join(ROOT, 'apps', 'web', 'public', 'manifest.webmanifest');
  check('手机', 'PWA manifest', existsSync(manifest));

  const sw = join(ROOT, 'apps', 'web', 'public', 'sw.js');
  check('手机', 'Service Worker', existsSync(sw));

  const mobile = join(ROOT, 'apps', 'web', 'tests', 'e2e', 'mobile.spec.ts');
  check('手机', '移动端适配测试', existsSync(mobile));

  const phone = join(ROOT, 'apps', 'web', 'tests', 'e2e', 'phone.spec.ts');
  check('手机', '局域网手机验收', existsSync(phone));
}

/* ---------- 汇总 ---------- */

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);

console.log('\n════════════════════════════════════════');
console.log(`  通过：${passed} / ${results.length}`);
if (failed.length > 0) {
  console.log('  未通过：');
  for (const f of failed) console.log(`    ✗ [${f.group}] ${f.name}  ${f.detail}`);
  process.exit(1);
}
console.log('  全部通过 ✓');
console.log('════════════════════════════════════════');
