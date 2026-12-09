/** 打安卓 APK（第三百三十轮；第三百六十七轮补：版本号自动同步 + release 签名）
 *
 *  环境都是**仓库内自带**的，不依赖系统装没装 JDK / Android SDK：
 *   · JDK 17：`.tools/jdk/jdk-17*`（Temurin 解压版）
 *   · Android SDK：`.tools/android-sdk`（cmdline-tools + platform-tools + platforms;android-34 + build-tools;34.0.0）
 *  两个目录都不进仓库（`.gitignore`），换机器时按 docs/BUILD-APK.md 重新装一次。
 *
 *  跑法：
 *   · `npm run apk`           → debug 签名（自己装，默认）
 *   · `npm run apk:release`   → release 签名（要发给别人才用；先 `npm run apk:keystore` 生成一次密钥）
 *
 *  版本号：**以 package.json 的 version 为准**，每次构建前写进 android/app/build.gradle
 *  （versionName "3.9.0" / versionCode 30900）。这样桌面安装包和 APK 永远同一个号。
 */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, '.tools');
const RELEASE = process.argv.includes('--release');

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

/* ── 版本号：从 package.json 同步进 gradle ──
   规矩：versionCode = major*10000 + minor*100 + patch（3.9.0 → 30900），只增不减。 */
const pkgVersion = String(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0');
const [maj = 0, min = 0, pat = 0] = pkgVersion.split('.').map((v) => parseInt(v, 10) || 0);
const versionCode = maj * 10000 + min * 100 + pat;
const gradlePath = path.join(androidDir, 'app', 'build.gradle');
const gradle = fs.readFileSync(gradlePath, 'utf8')
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${pkgVersion}"`);
fs.writeFileSync(gradlePath, gradle);
console.log(`版本 ${pkgVersion}（versionCode ${versionCode}）→ android/app/build.gradle`);

/* ── release 签名：没有 keystore.properties 就直接说清楚怎么弄 ── */
const ksProps = path.join(androidDir, 'app', 'keystore.properties');
if (RELEASE && !fs.existsSync(ksProps)) {
  console.error('\n没有 android/app/keystore.properties —— release 签名还没生成。');
  console.error('先跑一次：npm run apk:keystore');
  console.error('（会在 .tools/keys/ 下生成密钥，并把口令写进 android/app/keystore.properties）');
  console.error('⚠️ 这个密钥文件要自己备份：丢了以后老用户装不上新版本。');
  process.exit(1);
}

const task = RELEASE ? 'assembleRelease' : 'assembleDebug';
const r = spawnSync('cmd.exe', ['/c', 'gradlew.bat', task, '--no-daemon'], {
  cwd: androidDir,
  env,
  stdio: 'inherit',
});

const apk = path.join(androidDir, 'app', 'build', 'outputs', 'apk',
  RELEASE ? 'release' : 'debug', RELEASE ? 'app-release.apk' : 'app-debug.apk');
if (r.status === 0 && fs.existsSync(apk)) {
  const mb = (fs.statSync(apk).size / 1024 / 1024).toFixed(1);
  console.log(`\nOK  ${apk}  (${mb} MB, ${pkgVersion}, ${RELEASE ? 'release 签名' : 'debug 签名'})`);
} else {
  console.error('\n构建失败，退出码 ' + r.status);
  process.exit(1);
}
