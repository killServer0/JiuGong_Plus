## Android 打包

### 前置：安装工具链

Cocos Creator 只自带引擎的 native 代码，打包 APK 还需要 **JDK** 与 **Android SDK**。

```bash
# 建个目录放工具链（路径随意，下面的命令按这个示例写）
mkdir D:\android-toolchain
cd D:\android-toolchain

# 1) JDK 17（Cocos 3.8 要求 JDK 17，不要用 21）
curl -L -o jdk17.zip ^
  "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.13%2B11/OpenJDK17U-jdk_x64_windows_hotspot_17.0.13_11.zip"
# 解压 → D:\android-toolchain\jdk-17.0.13+11\

# 2) Android SDK 命令行工具
curl -L -o cmdline-tools.zip ^
  "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
mkdir android-sdk\cmdline-tools
# 解压 zip 到 android-sdk\cmdline-tools\，并把里面的 cmdline-tools 目录改名成 latest
# 最终结构：android-sdk\cmdline-tools\latest\bin\sdkmanager.bat
```

安装 SDK 组件（**注意要装 36，Cocos 默认 compileSdk=36**）：

```bash
set JAVA_HOME=D:\android-toolchain\jdk-17.0.13+11
set ANDROID_HOME=D:\android-toolchain\android-sdk

D:\android-toolchain\android-sdk\cmdline-tools\latest\bin\sdkmanager.bat ^
  "platform-tools" ^
  "platforms;android-34" ^
  "platforms;android-36" ^
  "build-tools;34.0.0" ^
  "build-tools;36.0.0" ^
  "ndk;26.1.10909125"

# 接受许可（一路 y）
D:\android-toolchain\android-sdk\cmdline-tools\latest\bin\sdkmanager.bat --licenses
```

占用约 3 GB。

### 构建

```bash
# 一键构建（生成 Gradle 工程 + 编译 APK）
node scripts/build-android.mjs

# release 版
node scripts/build-android.mjs --release
```

产物：

```
apps/cocos/build/android/proj/build/jiugong-cocos/outputs/apk/debug/jiugong-cocos-debug.apk
```

约 22 MB，arm64-v8a，minSdk 21（Android 5.0+）。

### 安装到手机

```bash
# USB 连手机，开启「开发者选项 → USB 调试」
D:\android-toolchain\android-sdk\platform-tools\adb.exe install -r ^
  apps\cocos\build\android\proj\build\jiugong-cocos\outputs\apk\debug\jiugong-cocos-debug.apk
```

### 踩过的四个坑

| 现象 | 根因 | 解法 |
|---|---|---|
| `This option is required and cannot be empty` | 没传 `packageName` | 构建参数里给 `packageName=com.jiugong.plus` |
| `Can't find the Android NDK/SDK path` | Cocos **不读** `ANDROID_HOME` 环境变量 | 必须显式传 `sdkPath` / `ndkPath` / `javaHome` |
| `project name must not contain '/'` | `package.json` 的 `name` 是 `@jiugong/cocos`，Cocos 直接写进 `rootProject.name` | 改成 `jiugong-cocos`（不含 `/`） |
| Gradle 返回 `status=null` | Node 用 `cmd /c gradlew.bat` 拿不到退出码 | 直接 `spawnSync(gradlew, ..., { shell: true })` |

### 关键参数说明

Android 参数必须通过 `--build` 的 `packages` 字段传（序列化的 JSON 字符串）：

```js
const androidOptions = {
  packageName: 'com.jiugong.plus',   // 必填
  apiLevel: 34,                       // 注意是 number，不是 "android-34"
  appABIs: ['arm64-v8a'],
  sdkPath: SDK,                       // 必填，不能靠环境变量
  ndkPath: NDK,                       // 必填
  javaHome: JDK,                      // 必填
  orientation: { portrait: true, landscapeLeft: false, landscapeRight: false, upsideDown: false },
  useDebugKeystore: true,             // debug 版用默认密钥库
  renderBackEnd: { vulkan: false, gles3: true, gles2: false },
};
```

Cocos 的退出码：**36 = 成功**，32 = 参数不合法，34 = 构建过程出错。

### 改应用名

改 `apps/cocos/native/engine/android/res/values/strings.xml`：

```xml
<resources>
    <string name="app_name">九宫 Plus</string>
</resources>
```

⚠️ `build/` 目录里的同名文件是**生成物**，每次构建会被覆盖 —— 要改源模板。

### 改图标

替换 `apps/cocos/native/engine/android/res/mipmap-*/ic_launcher.png`。
需要 mipmap-mdpi / hdpi / xhdpi / xxhdpi / xxxhdpi 五档。

### 没做的事

- **release 签名**：`--release` 会用默认密钥库，正式发布需要自己的 keystore
- **Google Play 要求的 AAB**：当前出的是 APK，上架需 `appBundle: true`
- **多 ABI**：只出 arm64-v8a（覆盖现代手机），需要兼容老设备要加 armeabi-v7a
- **真机测试**：APK 验证到了「结构正确、权限齐全、可解析」，没在真手机上装过
