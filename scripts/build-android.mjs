#!/usr/bin/env node
/**
 * 构建 Android APK。
 *
 * 两步：
 *   1. Cocos CLI 生成 Gradle 工程（build/android/proj/）
 *   2. Gradle 编译出 APK
 *
 * 用法：
 *   node scripts/build-android.mjs [--release]
 *
 * 环境变量（可覆盖）：
 *   ANDROID_SDK_ROOT  Android SDK 路径
 *   JAVA_HOME         JDK 17 路径
 *   COCOS_CREATOR_EXE CocosCreator.exe 路径
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROJECT = join(ROOT, 'apps', 'cocos');

const EXE = process.env['COCOS_CREATOR_EXE'] ?? 'D:\\CocosCreator-3.8.8\\CocosCreator.exe';
const SDK = process.env['ANDROID_SDK_ROOT'] ?? 'D:\\android-toolchain\\android-sdk';
const JDK = process.env['JAVA_HOME'] ?? 'D:\\android-toolchain\\jdk-17.0.13+11';
const NDK = join(SDK, 'ndk', '26.1.10909125');

/** 是否构建 release */
const isRelease = process.argv.includes('--release');

/* ---------------- 前置检查 ---------------- */

function check(label, path, isDir = true) {
  const ok = existsSync(path);
  console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(12)} ${path}`);
  return ok;
}

console.log('=== 环境检查 ===');
const ok =
  check('Cocos', EXE) &&
  check('Android SDK', SDK) &&
  check('NDK', NDK) &&
  check('JDK', JDK);

if (!ok) {
  console.error('\n缺少必需组件，无法构建。');
  console.error('安装说明见 apps/cocos/README.md 的「Android 打包」章节。');
  process.exit(1);
}

/* ---------------- 环境变量 ---------------- */

const env = { ...process.env };
// ⚠️ 必须清除，否则 Cocos 退化成纯 Node 进程
delete env['ELECTRON_RUN_AS_NODE'];

env['ANDROID_HOME'] = SDK;
env['ANDROID_SDK_ROOT'] = SDK;
env['JAVA_HOME'] = JDK;
env['PATH'] = [join(JDK, 'bin'), join(SDK, 'platform-tools'), env['PATH'] ?? ''].join(';');

/* ---------------- 第一步：Cocos 生成工程 ---------------- */

/*
 * Android 参数必须走 packages 字段（序列化的 JSON）。
 *
 * 关键点：
 *   - packageName 必填，不填会报 "This option is required"
 *   - sdkPath / ndkPath / javaHome 必须显式传 —— Cocos **不读** ANDROID_HOME
 *     环境变量（实测报 "Can't find the Android NDK/SDK path"）
 *   - apiLevel 是 number，不是 "android-34" 字符串
 */
const androidOptions = {
  packageName: 'com.jiugong.plus',
  orientation: {
    portrait: true,
    landscapeLeft: false,
    landscapeRight: false,
    upsideDown: false,
  },
  apiLevel: 34,
  appABIs: ['arm64-v8a'],
  sdkPath: SDK,
  ndkPath: NDK,
  javaHome: JDK,
  useDebugKeystore: !isRelease,
  appBundle: false,
  androidInstant: false,
  inputSDK: false,
  swappy: false,
  renderBackEnd: { vulkan: false, gles3: true, gles2: false },
};

const buildParam = [
  'platform=android',
  `debug=${!isRelease}`,
  'md5Cache=false',
  `packages=${JSON.stringify({ android: androidOptions })}`,
].join(';');

console.log('\n=== 第一步：Cocos 生成 Gradle 工程 ===');
console.log(`  包名    : ${androidOptions.packageName}`);
console.log(`  ABI     : ${androidOptions.appABIs.join(', ')}`);
console.log(`  apiLevel: ${androidOptions.apiLevel}`);
console.log(`  模式    : ${isRelease ? 'release' : 'debug'}`);

const cocosResult = spawnSync(EXE, ['--project', PROJECT, '--build', buildParam], {
  env,
  stdio: 'inherit',
  windowsHide: true,
  timeout: 30 * 60 * 1000,
});

// Cocos 约定：36 = 成功
if (cocosResult.status !== 36 && cocosResult.status !== 0) {
  console.error(`\nCocos 构建失败，退出码 ${cocosResult.status}`);
  console.error('  32 = 参数不合法，34 = 构建过程出错');
  process.exit(cocosResult.status ?? 1);
}
console.log('\n  ✓ 工程已生成');

/* ---------------- 第二步：Gradle 编译 APK ---------------- */

const gradleProj = join(PROJECT, 'build', 'android', 'proj');
if (!existsSync(gradleProj)) {
  console.error(`\n找不到 Gradle 工程：${gradleProj}`);
  process.exit(1);
}

const gradleTask = isRelease ? 'assembleRelease' : 'assembleDebug';

console.log('\n=== 第二步：Gradle 编译 APK ===');
console.log(`  任务: ${gradleTask}`);
console.log('  （首次会下载 Gradle 与依赖，约 10-20 分钟）\n');

/*
 * 直接调 gradlew.bat，不要包一层 `cmd /c`。
 *
 * 踩过的坑：`spawnSync('cmd', ['/c', 'gradlew.bat', ...])` 会返回 status=null
 * （进程句柄拿不到退出码），看起来像「构建失败」但没有错误输出。
 * 直接 spawn .bat 反而正常。
 */
const gradlew = join(gradleProj, 'gradlew.bat');
const gradleResult = spawnSync(gradlew, [gradleTask, '--no-daemon'], {
  cwd: gradleProj,
  env,
  stdio: 'inherit',
  shell: true,
  timeout: 60 * 60 * 1000,
});

if (gradleResult.status !== 0) {
  console.error(`\nGradle 构建失败，退出码 ${gradleResult.status}`);
  process.exit(gradleResult.status ?? 1);
}

/* ---------------- 结果 ---------------- */

console.log('\n=== APK 产物 ===');
const found = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (name.endsWith('.apk')) found.push([p, st.size / 1024 / 1024]);
  }
}
walk(gradleProj);

if (found.length === 0) {
  console.error('  ✗ 未找到 .apk');
  process.exit(1);
}

for (const [p, mb] of found) {
  console.log(`  ✓ ${p}`);
  console.log(`    ${mb.toFixed(1)} MB`);
}

console.log('\n安装到手机：');
console.log(`  ${join(SDK, 'platform-tools', 'adb.exe')} install -r <apk>`);
