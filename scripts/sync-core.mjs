#!/usr/bin/env node
/**
 * 把 packages/rules-core 的源码同步到 apps/cocos/assets/scripts/core。
 *
 * 为什么要复制而不是引用：
 *   Cocos 的脚本编译器不认 workspace 包名（`@jiugong/rules-core` not found），
 *   只能把源码放进 assets 目录。
 *
 * 复制时要做一件事：把 `from './xxx.js'` 的 `.js` 后缀去掉 ——
 * Node ESM 要求后缀，Cocos 不要。
 *
 * 用法：node scripts/sync-core.mjs
 */

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, 'packages', 'rules-core', 'src');
const DEST = join(ROOT, 'apps', 'cocos', 'assets', 'scripts', 'core');

/** 去掉相对 import 的 .js 后缀 */
function stripJsExt(code) {
  return code.replace(/(from\s+['"]\.\/[\w-]+)\.js(['"])/g, '$1$2');
}

async function main() {
  await mkdir(DEST, { recursive: true });

  const files = (await readdir(SRC)).filter((f) => f.endsWith('.ts'));
  if (files.length === 0) {
    console.error(`没有找到 .ts 文件：${SRC}`);
    process.exit(1);
  }

  let copied = 0;
  let rewritten = 0;

  for (const file of files) {
    const raw = await readFile(join(SRC, file), 'utf8');
    const out = stripJsExt(raw);
    if (out !== raw) rewritten++;

    await writeFile(join(DEST, file), out, 'utf8');
    copied++;
    console.log(`  ${file}`);
  }

  console.log(`\n同步完成：${copied} 个文件（其中 ${rewritten} 个修正了 import 后缀）`);
  console.log(`  ${SRC}`);
  console.log(`  → ${DEST}`);
}

await main();
