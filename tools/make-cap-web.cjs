/** 把 app-dist 变成 Capacitor 的 webDir（第三百三十轮）
 *
 *  Capacitor 只认 `index.html`，而我们要装进 APK 的是**手机页**（app-dist/mobile.html），
 *  不是桌面那份 index.html。所以这里复制一份、把 mobile.html 改名成 index.html。
 *
 *  跑法：node tools/make-cap-web.cjs（`npm run apk` 里会自动调）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'app-dist');
const DST = path.join(ROOT, 'cap-web');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const d of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, d.name);
    const b = path.join(to, d.name);
    if (d.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

if (!fs.existsSync(path.join(SRC, 'mobile.html'))) {
  console.error('app-dist/mobile.html 不在 —— 先 npm run build');
  process.exit(1);
}
fs.rmSync(DST, { recursive: true, force: true });
copyDir(SRC, DST);
fs.copyFileSync(path.join(DST, 'mobile.html'), path.join(DST, 'index.html'));
fs.rmSync(path.join(DST, 'mobile.html'));
/* 桌面那份 index.html 已经被手机页覆盖，其余（assets/worldmap）照留 */
console.log('cap-web 好了：', fs.readdirSync(DST).join(', '));
