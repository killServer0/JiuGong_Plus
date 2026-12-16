#!/usr/bin/env node
/**
 * 把纯 TS 包同步到 Cocos 项目。
 *
 * 为什么要复制而不是引用：
 *   Cocos 的脚本编译器不认 workspace 包名（`@jiugong/rules-core` not found），
 *   只能把源码放进 assets 目录。
 *
 * 复制时要做两件事：
 *   1. 把**所有** workspace 包名 import 换成相对路径（含跨包依赖）
 *   2. 去掉相对 import 的 `.js` 后缀（Node ESM 要求，Cocos 不要）
 *
 * ⚠️ 第 1 点容易漏：只替换「本包自己的名字」不够 ——
 *    `ai` 包引用的是 `@jiugong/rules-core`（另一个包），
 *    必须按全局映射一起换掉。这个 bug 实际踩过。
 *
 * 用法：node scripts/sync-core.mjs
 */

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPTS = join(ROOT, 'apps', 'cocos', 'assets', 'scripts');

/**
 * 包名 → Cocos 内的目录名。
 *
 * 每个包都同步到 `assets/scripts/<dir>`，
 * 所以 import 路径可以统一按「scripts 下的相对目录」算。
 */
const PACKAGES = [
  { name: '@jiugong/rules-core', dir: 'core', src: join(ROOT, 'packages', 'rules-core', 'src') },
  { name: '@jiugong/ai', dir: 'ai', src: join(ROOT, 'packages', 'ai', 'src') },
];

/** 包名 → 在 scripts 下的目标目录（用于翻译 import） */
const NAME_TO_DIR = new Map(PACKAGES.map((p) => [p.name, p.dir]));

/**
 * 把一个文件里的 workspace 包名 import 换成相对路径。
 *
 * @param code 源码
 * @param fromDir 该文件所在目录（相对 scripts）
 */
function rewritePackageImports(code, fromDir) {
  let out = code;

  for (const [name, targetDir] of NAME_TO_DIR) {
    // 算出从这个文件到目标目录的相对路径（POSIX 分隔符，Cocos 能处理）
    let rel = posix.relative(fromDir, targetDir);
    if (!rel.startsWith('.')) rel = './' + rel;
    const spec = `${rel}/index`;

    // 单引号与双引号两种写法
    out = out.split(`from '${name}'`).join(`from '${spec}'`);
    out = out.split(`from "${name}"`).join(`from "${spec}"`);
  }

  return out;
}

/** 去掉相对 import 的 .js 后缀 */
function stripJsExt(code) {
  return code.replace(/(from\s+['"]\.\/[\w-]+)\.js(['"])/g, '$1$2');
}

async function syncPackage(pkg) {
  await mkdir(join(SCRIPTS, pkg.dir), { recursive: true });

  const files = (await readdir(pkg.src)).filter((f) => f.endsWith('.ts'));
  if (files.length === 0) {
    console.error(`  没有找到 .ts 文件：${pkg.src}`);
    return 0;
  }

  let copied = 0;
  for (const file of files) {
    const raw = await readFile(join(pkg.src, file), 'utf8');
    let out = stripJsExt(raw);
    out = rewritePackageImports(out, pkg.dir);

    await writeFile(join(SCRIPTS, pkg.dir, file), out, 'utf8');
    copied++;
    console.log(`    ${file}`);
  }

  return copied;
}

async function main() {
  let total = 0;

  for (const pkg of PACKAGES) {
    console.log(`\n${pkg.name}  →  assets/scripts/${pkg.dir}`);
    const n = await syncPackage(pkg);
    total += n;
  }

  console.log(`\n同步完成：共 ${total} 个文件`);

  // 顺手检查有没有漏网的包名引用
  console.log('\n检查残留的 workspace 包名引用...');
  let bad = 0;
  for (const pkg of PACKAGES) {
    const dir = join(SCRIPTS, pkg.dir);
    for (const file of await readdir(dir)) {
      if (!file.endsWith('.ts')) continue;
      const text = await readFile(join(dir, file), 'utf8');
      for (const line of text.split('\n')) {
        if (/from\s+['"]@jiugong\//.test(line)) {
          console.error(`  ✗ ${pkg.dir}/${file}: ${line.trim().slice(0, 80)}`);
          bad++;
        }
      }
    }
  }
  if (bad === 0) console.log('  ✓ 无残留');
}

await main();
