/** 生成 release 签名用的 keystore（第三百六十七轮）
 *
 *  跑法：`npm run apk:keystore`
 *
 *  产出（都不进仓库）：
 *   · `.tools/keys/lingkuang-release.jks`   —— 密钥本体
 *   · `android/keystore.properties`         —— 口令 + 别名，gradle 读它
 *
 *  ⚠️ 这两个文件要自己备份。密钥丢了以后：老用户装不上新版本（只能卸载重装，数据全没）。
 *  别名固定 `lingkuang`，口令是随机生成的 24 位（写进 properties 里，不打印到控制台）。
 */
'use strict';
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, '.tools');
const KEY_DIR = path.join(TOOLS, 'keys');
const KS = path.join(KEY_DIR, 'lingkuang-release.jks');
const PROPS = path.join(ROOT, 'android', 'app', 'keystore.properties');

function pickJdk() {
  const base = path.join(TOOLS, 'jdk');
  if (!fs.existsSync(base)) return '';
  const dirs = fs.readdirSync(base).filter((d) => /^jdk-?17/.test(d) || /^jdk-?1[7-9]/.test(d));
  return dirs.length ? path.join(base, dirs[0]) : '';
}

const JAVA_HOME = pickJdk();
const keytool = JAVA_HOME ? path.join(JAVA_HOME, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool') : 'keytool';
if (JAVA_HOME && !fs.existsSync(keytool)) {
  console.error('没找到 keytool：' + keytool);
  process.exit(1);
}

if (fs.existsSync(KS)) {
  console.log('密钥已经存在：' + KS);
  console.log('（要重新生成就先把它删掉 —— 注意：换了密钥，老用户装不上这个新包）');
  process.exit(0);
}

fs.mkdirSync(KEY_DIR, { recursive: true });
const pass = crypto.randomBytes(18).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
const alias = 'lingkuang';

const r = spawnSync(keytool, [
  '-genkeypair',
  '-keystore', KS,
  '-alias', alias,
  '-keyalg', 'RSA',
  '-keysize', '2048',
  '-validity', '10000',
  '-storepass', pass,
  '-keypass', pass,
  '-dname', 'CN=LingKuang, OU=LingKuang, O=LingKuang, L=Fuzhou, ST=Fujian, C=CN',
], { stdio: 'inherit' });

if (r.status !== 0 || !fs.existsSync(KS)) {
  console.error('\nkeytool 失败，退出码 ' + r.status);
  process.exit(1);
}

fs.writeFileSync(PROPS, [
  '# release 签名（第三百六十七轮由 tools/apk-keystore.cjs 生成，不进仓库）',
  '# ⚠️ 连同 .tools/keys/lingkuang-release.jks 一起备份：丢了就没法给老用户发更新',
  'storeFile=' + KS.replace(/\\/g, '/'),
  'storePassword=' + pass,
  'keyAlias=' + alias,
  'keyPassword=' + pass,
  '',
].join('\n'));

console.log('\nOK  密钥：' + KS);
console.log('    口令：' + PROPS + '（不在控制台打印）');
console.log('\n下一步：npm run apk:release');
console.log('⚠️ 记得把 .tools/keys/ 和 android/keystore.properties 备份到别的地方。');
