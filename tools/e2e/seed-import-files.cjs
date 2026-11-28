/* 前置：造一个**外部文件夹**（不在 vault 里），里面是"桌面上那几个 txt"的形状：
 *
 *   world.txt    `# 世界观：灰港` + 若干节 + 一段年份块
 *   people.txt   `## 灰港`（容器）+ 三个 `# 人名`（各带裸 `键：值` 字段）
 *   story.txt    `## 主线` + `## 第一话`（分镜）
 *
 * 用法：`node tools/e2e/seed-import-files.cjs`（它在 $TEMP/lk-import-src 造目录，并打印路径） */
const fs = require('fs');
const path = require('path');
const os = require('os');

const dir = path.join(os.tmpdir(), 'lk-import-src');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

fs.writeFileSync(path.join(dir, 'world.txt'), `# 世界观：灰港

力量体系：潮汐、火器
种族：人类、礁民

# 时间线

80年：灰港建成
312年：第一次封港

# 城墙

三道环墙，最外一道在涨潮时会被淹到膝盖。

# 船坞

能造两百吨级的船，但需要外海引航员。
`, 'utf8');

fs.writeFileSync(path.join(dir, 'people.txt'), `## 灰港

# 阿岚

种族：人类
身高：172cm
职业：引航员

在雾里也能摸到航道。

# 老陶

种族：礁民
身高：201cm
职业：守灯人

据说他见过海底的城。

# 小雨

种族：人类
年龄：12
职业：学徒
`, 'utf8');

fs.writeFileSync(path.join(dir, 'story.txt'), `## 主线

从一次封港开始，阿岚带着小雨去找灰港的旧航道。

## 第一话

开场是雾，先给灯，再给人。
`, 'utf8');

console.log('已播种外部文件夹：' + dir);
console.log('  world.txt / people.txt / story.txt');
