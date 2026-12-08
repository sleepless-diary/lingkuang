/** 打安卓 APK（第三百三十轮）
 *
 *  环境都是**仓库内自带**的，不依赖系统装没装 JDK / Android SDK：
 *   · JDK 17：`.tools/jdk/jdk-17*`（Temurin 解压版）
 *   · Android SDK：`.tools/android-sdk`（cmdline-tools + platform-tools + platforms;android-34 + build-tools;34.0.0）
 *  两个目录都不进仓库（`.gitignore`），换机器时按 docs/BUILD-APK.md 重新装一次。
 *
 *  跑法：`npm run apk`（会先 vite build + 准备 cap-web + cap sync）
 */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, '.tools');

function pickJdk() {
  const base = path.join(TOOLS, 'jdk');
  if (!fs.existsSync(base)) return '';
  const dirs = fs.readdirSync(base).filter((d) => /^jdk-?17/.test(d) || /^jdk-?1[7-9]/.test(d));
  return dirs.length ? path.join(base, dirs[0]) : '';
}

const JAVA_HOME = pickJdk();
const SDK = path.join(TOOLS, 'android-sdk');

if (!JAVA_HOME) {
  console.error('没找到 JDK：把 Temurin 17 解压到 .tools/jdk/ 下（见 docs/BUILD-APK.md）');
  process.exit(1);
}
if (!fs.existsSync(path.join(SDK, 'platforms', 'android-34'))) {
  console.error('没找到 Android SDK：按 docs/BUILD-APK.md 装到 .tools/android-sdk/');
  process.exit(1);
}

const env = { ...process.env, JAVA_HOME, ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK };
const androidDir = path.join(ROOT, 'android');
fs.writeFileSync(path.join(androidDir, 'local.properties'), `sdk.dir=${SDK.replace(/\\/g, '/')}\n`);

const r = spawnSync('cmd.exe', ['/c', 'gradlew.bat', 'assembleDebug', '--no-daemon'], {
  cwd: androidDir,
  env,
  stdio: 'inherit',
});

const apk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
if (r.status === 0 && fs.existsSync(apk)) {
  const mb = (fs.statSync(apk).size / 1024 / 1024).toFixed(1);
  console.log(`\nOK  ${apk}  (${mb} MB)`);
} else {
  console.error('\n构建失败，退出码 ' + r.status);
  process.exit(1);
}
