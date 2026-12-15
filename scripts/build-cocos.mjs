#!/usr/bin/env node
/**
 * 用 Cocos Creator CLI 构建指定平台。
 *
 * 用法：
 *   node scripts/build-cocos.mjs [platform]
 *
 * platform 默认 web-mobile。可选：web-mobile / web-desktop / android / wechatgame
 *
 * 退出码透传 Cocos 的约定：36 成功，32 参数错，34 构建失败。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROJECT = join(ROOT, 'apps', 'cocos');

/** Cocos Creator 可执行文件位置（可用环境变量覆盖） */
const EXE =
  process.env['COCOS_CREATOR_EXE'] ??
  join('D:\\', 'CocosCreator-3.8.8', 'CocosCreator.exe');

const platform = process.argv[2] ?? 'web-mobile';

if (!existsSync(EXE)) {
  console.error(`找不到 Cocos Creator：${EXE}`);
  console.error('请安装后设置环境变量 COCOS_CREATOR_EXE 指向 CocosCreator.exe');
  process.exit(1);
}

/*
 * ⚠️ 必须清除 ELECTRON_RUN_AS_NODE。
 *
 * 如果它为 1，CocosCreator.exe 会退化成纯 Node 进程，
 * 所有 Electron 参数（--project / --build）都会被拒绝：
 *   CocosCreator.exe: bad option: --project
 *
 * 这个变量常被其他工具（如某些编辑器插件）设置，所以每次构建都主动清掉。
 */
const env = { ...process.env };
delete env['ELECTRON_RUN_AS_NODE'];

const args = [
  '--project',
  PROJECT,
  '--build',
  `platform=${platform};debug=false;md5Cache=true`,
];

console.log(`Cocos Creator : ${EXE}`);
console.log(`项目         : ${PROJECT}`);
console.log(`平台         : ${platform}`);
console.log(`命令         : "${EXE}" ${args.join(' ')}`);
console.log('');

const child = spawn(EXE, args, {
  env,
  stdio: 'inherit',
  windowsHide: true,
});

child.on('exit', (code) => {
  // Cocos 约定：36 = 成功
  if (code === 36 || code === 0) {
    console.log(`\n构建成功：apps/cocos/build/${platform}/`);
    process.exit(0);
  }

  const meaning =
    code === 32
      ? '构建参数不合法'
      : code === 34
        ? '构建过程出错（看上面的日志）'
        : `未知退出码 ${String(code)}`;

  console.error(`\n构建失败：${meaning}`);
  process.exit(code ?? 1);
});

child.on('error', (err) => {
  console.error(`启动 Cocos Creator 失败：${err.message}`);
  process.exit(1);
});
