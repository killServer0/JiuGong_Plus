#!/usr/bin/env node
/**
 * 打包成可分发的单文件 exe（Node SEA 方案）。
 *
 * ## 产物
 *
 * 一个 exe 同时是「客户端 + 服务器」：
 *   双击 → 本地起 HTTP(静态) + WebSocket(游戏) → 自动开浏览器
 *
 * ## 为什么用 Node SEA 而不是 pkg
 *
 * pkg 需要预编译好的 Node 二进制缓存；`node20-win-x64` 在远程缓存里 404，
 * 回退到从源码编译又要求本机有 `patch` 命令（Windows 默认没有）。
 *
 * Node 24 自带 SEA 是官方方案：
 *   1. `node --experimental-sea-config` 生成 blob
 *   2. 把 node.exe 复制一份
 *   3. `postject` 把 blob 注进去
 * 不需要额外下载二进制，也不会因为缓存缺失而失败。
 *
 * ## 流程
 *
 *   vite build → 内嵌资源 → esbuild 单文件 → SEA blob → 注入 node.exe → exe
 *
 * 用法：node scripts/build-exe.mjs
 */

import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import {
  mkdirSync,
  rmSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  copyFileSync,
  existsSync,
} from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(ROOT, 'dist-exe');

/** SEA 的固定哨兵值，postject 与 node 内部约定，不能改 */
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const EXE_NAME = '九宫Plus.exe';

/* ================================================================== *
 * 入口源码
 * ================================================================== */

const ENTRY_SOURCE = String.raw`
/**
 * 九宫 Plus · 单文件 exe 入口。
 *
 * 启动流程：
 *   1. 解内嵌资源（web + ZeroTier 安装包）到临时目录
 *   2. **接入 ZeroTier**：检测 / 安装 / join / 等授权
 *   3. 起 HTTP 静态服务 + WebSocket 游戏服务（同一端口）
 *   4. 打开浏览器
 *
 * 第 2 步是本版的重点：双击 exe 的人不需要懂 ZeroTier。
 * 唯一需要人工的是「房主在网页上勾选授权」——那是 ZeroTier 的服务端设计，
 * 客户端绕不过去。
 */

const { mkdirSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir, networkInterfaces } = require('node:os');
const { spawn } = require('node:child_process');

const { GameServer } = require('../packages/server/src/server.ts');
const assets = require('./web-assets.cjs');
const zt = require('../scripts/zerotier.mjs');

/** 把 base64 资源解到临时目录（已存在则跳过） */
function extractAssets() {
  const dir = join(tmpdir(), 'jiugong-plus-web');
  let written = 0;

  /*
   * ⚠️ 根目录本身要先建出来。
   *
   * 踩过的坑：只对「有子目录」的路径调 mkdirSync(parent)，
   * 而 apple-touch-icon.png 这类根级文件的 parts 为空，父目录没建，
   * writeFileSync 直接 ENOENT —— 表现为 exe 一闪就退出。
   */
  mkdirSync(dir, { recursive: true });

  for (const rel of Object.keys(assets)) {
    const target = join(dir, rel);
    const parts = rel.split('/');
    parts.pop();
    if (parts.length) mkdirSync(join(dir, ...parts), { recursive: true });
    if (!existsSync(target)) {
      writeFileSync(target, Buffer.from(assets[rel], 'base64'));
      written++;
    }
  }

  return { dir, written };
}

/**
 * 解内嵌的 ZeroTier 安装包。
 *
 * 单文件 exe 要求「一个文件搞定」，所以 msi 也 base64 内嵌。
 * 解到临时目录后交给 msiexec。
 */
function extractZeroTierMsi() {
  const { ztMsi } = require('./zt-msi.cjs');
  const target = join(tmpdir(), 'jiugong-zerotier.msi');

  // 已存在且大小一致就跳过（避免每次启动都写 11 MB）
  if (existsSync(target)) {
    try {
      const st = require('node:fs').statSync(target);
      if (st.size > 1_000_000) return target;
    } catch {
      /* 忽略，重新写 */
    }
  }

  writeFileSync(target, Buffer.from(ztMsi, 'base64'));
  return target;
}

/** 找本机所有非回环 IPv4，用于提示「对外地址」 */
function lanAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

/** 打印一行（统一缩进，便于阅读） */
function say(line) {
  console.log(line === '' ? '' : '  ' + line);
}

async function main() {
  const startPort = Number(process.env.JIUGONG_PORT || 5180);
  const { dir: webDir, written } = extractAssets();

  console.log('');
  console.log('  九宫 Plus');
  console.log('  ' + '='.repeat(54));
  console.log('  资源: ' + Object.keys(assets).length + ' 个文件（本次新解 ' + written + '）');
  console.log('  ' + '-'.repeat(54));

  /* ---------------- ZeroTier ---------------- */
  let ztIp = null;
  try {
    const msiPath = extractZeroTierMsi();
    ztIp = await zt.ensureZeroTier({
      msiPath,
      onProgress: say,
    });
  } catch (e) {
    say('ZeroTier 接入异常：' + (e && e.message ? e.message : e));
  }

  if (!ztIp) {
    console.log('');
    console.log('  ' + '-'.repeat(54));
    say('未连上 ZeroTier —— 只能本机或同一局域网联机。');
    say('要远程联机：让房主授权你的节点，然后重新打开本程序。');
    console.log('  ' + '-'.repeat(54));
  }

  /* ---------------- 起服务 ---------------- */
  const server = new GameServer(startPort, { webDir, maxSpectators: 10 });
  const port = await server.listen();

  console.log('');
  console.log('  ' + '-'.repeat(54));
  say('本机:   http://127.0.0.1:' + port);

  /*
   * 对外地址：优先显示 ZeroTier IP（那是朋友要用的），
   * 局域网 IP 作为备选。
   */
  if (ztIp) {
    say('联机:   http://' + ztIp + ':' + port);
    say('        ws://' + ztIp + ':' + port);
  }

  const lans = lanAddresses().filter((ip) => ip !== ztIp);
  if (lans.length > 0) {
    say('局域网: ' + lans.map((ip) => 'http://' + ip + ':' + port).join('  '));
  }

  console.log('  ' + '-'.repeat(54));
  say('怎么玩:');
  say('  1. 浏览器打开上面的地址');
  say('  2. 房间号填一个约定的（BD = 本地双人，AI = 人机，其他 = 联机）');
  say('  3. 联机：双方「准备」→ 房主「开始游戏」→ 猜拳定先后手');
  console.log('');
  if (ztIp) {
    say('给朋友: 把「联机」那行地址和房间号发给他。');
    say('        他要先双击本 exe（会自动接入 ZeroTier），');
    say('        然后由你在 my.zerotier.com 上授权他的节点。');
  } else {
    say('给朋友: 目前只能局域网联机（同一 WiFi）。');
  }
  console.log('  ' + '='.repeat(54));
  say('关闭本窗口即停止服务');
  console.log('');

  // 打开浏览器（打不开不影响服务）
  try {
    spawn('cmd', ['/c', 'start', '', 'http://127.0.0.1:' + port], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  } catch {
    /* 忽略 */
  }
}

main().catch((e) => {
  console.error('');
  console.error('  启动失败: ' + (e && e.message ? e.message : e));
  console.error('');
  process.exitCode = 1;
});
`;

/* ================================================================== *
 * 打包流程
 * ================================================================== */

/** 递归收集目录下所有文件 */
function collect(dir, base = dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collect(p, base, acc);
    else acc.push({ path: relative(base, p).split('\\').join('/'), file: p });
  }
  return acc;
}

function step(n, title) {
  console.log(`\n[${n}/5] ${title}`);
}

/* ---------------- 1. 构建前端 ---------------- */

step(1, '构建 Web 前端');
execSync('pnpm --filter @jiugong/web exec vite build', { cwd: ROOT, stdio: 'inherit' });

const webDist = join(ROOT, 'apps', 'web', 'dist');
if (readdirSync(webDist).length === 0) {
  console.error('web dist 为空，构建失败');
  process.exit(1);
}

/* ---------------- 2. 内嵌资源 ---------------- */

step(2, '内嵌 web 资源');

const files = collect(webDist);
const entries = files.map(({ path, file }) => {
  const b64 = readFileSync(file).toString('base64');
  return `  ${JSON.stringify(path)}: ${JSON.stringify(b64)},`;
});

const buildDir = join(ROOT, '.exe-build');
rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });

writeFileSync(
  join(buildDir, 'web-assets.cjs'),
  `// 自动生成 —— Web 静态资源（base64 内嵌）\nmodule.exports = {\n${entries.join('\n')}\n};\n`,
  'utf8',
);

const rawKb = files.reduce((s, f) => s + statSync(f.file).size, 0) / 1024;
console.log(`  ${files.length} 个文件，原始 ${rawKb.toFixed(0)} KB`);

/* ---------------- 3. esbuild 单文件 ---------------- */

/*
 * 内嵌 ZeroTier 安装包。
 *
 * 目标：朋友双击一个 exe 就够 —— 不需要另外下载 ZeroTier。
 * 代价：exe 从 89 MB 变成约 101 MB。
 */
step('2b', '内嵌 ZeroTier 安装包');

const ZT_MSI_CANDIDATES = [
  join(ROOT, 'vendor', 'ZeroTierOne.msi'),
  'D:\\tunnel-tools\\ZeroTierOne.msi',
];

let ztMsiPath = ZT_MSI_CANDIDATES.find((p) => existsSync(p));
if (!ztMsiPath) {
  console.log('  ✗ 找不到 ZeroTierOne.msi');
  console.log('    请下载后放到 vendor/ZeroTierOne.msi：');
  console.log('    https://download.zerotier.com/dist/ZeroTierOne.msi');
  console.log('    （缺少它不影响 exe 启动，只是朋友需要自己装 ZeroTier）');
  writeFileSync(
    join(buildDir, 'zt-msi.cjs'),
    '// 未内嵌 ZeroTier 安装包\nmodule.exports = { ztMsi: null };\n',
    'utf8',
  );
} else {
  const buf = readFileSync(ztMsiPath);
  writeFileSync(
    join(buildDir, 'zt-msi.cjs'),
    `// 自动生成 —— ZeroTier 安装包（base64 内嵌）\nmodule.exports = { ztMsi: ${JSON.stringify(buf.toString('base64'))} };\n`,
    'utf8',
  );
  console.log(`  ${ztMsiPath}`);
  console.log(`  ${(buf.length / 1024 / 1024).toFixed(2)} MB`);
}

step(3, 'esbuild 打包 server');

const entry = join(buildDir, 'entry.cjs');
writeFileSync(entry, ENTRY_SOURCE, 'utf8');

const bundle = join(buildDir, 'bundle.cjs');
await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: bundle,
  // ws 的可选原生加速模块，没有也能跑
  external: ['bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
});

console.log(`  单文件 ${(statSync(bundle).size / 1024).toFixed(0)} KB`);

/* ---------------- 4. 生成 SEA blob ---------------- */

step(4, '生成 SEA blob');

const seaConfig = join(buildDir, 'sea-config.json');
writeFileSync(
  seaConfig,
  JSON.stringify(
    {
      main: bundle,
      output: join(buildDir, 'sea.blob'),
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ),
  'utf8',
);

execSync(`node --experimental-sea-config "${seaConfig}"`, { cwd: ROOT, stdio: 'pipe' });

const blob = join(buildDir, 'sea.blob');
if (!existsSync(blob)) {
  console.error('blob 未生成');
  process.exit(1);
}
console.log(`  blob ${(statSync(blob).size / 1024).toFixed(0)} KB`);

/* ---------------- 5. 注入 node.exe ---------------- */

step(5, '注入 node.exe 生成 exe');

mkdirSync(OUT, { recursive: true });
const exePath = join(OUT, EXE_NAME);
rmSync(exePath, { force: true });

// 用当前运行的 node 作为基底 —— 版本必然匹配
copyFileSync(process.execPath, exePath);

execSync(
  `npx --yes postject "${exePath}" NODE_SEA_BLOB "${blob}" --sentinel-fuse ${SEA_FUSE}`,
  { cwd: ROOT, stdio: 'pipe' },
);

/* ---------------- 完成 ---------------- */

const exeSize = statSync(exePath).size / 1024 / 1024;

console.log('');
console.log('='.repeat(56));
console.log('  打包完成');
console.log('='.repeat(56));
console.log(`  ${exePath}`);
console.log(`  ${exeSize.toFixed(1)} MB`);
console.log('');
console.log('  分发：把这个 exe 发给朋友，双击即可启动。');
console.log('  注意：服务跑在启动者的机器上，朋友需要能访问到他的 IP。');
console.log('');
