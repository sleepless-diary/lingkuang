/* 前置：造一个**示例世界已经存在但被清空**的库（第一百五十九轮复现用）。
 *
 *  用户实测现场：「点看看示例事件后会创建一个示例世界，但是弹窗会再次出现，我现在都创建十多个示例事件了」。
 *  复现条件 = 库里已经有一个 `示例 · 白石大陆`，但它没有时间线（文件没写成功、回扫按"文件为源"清成了空世界）。
 *  这时再点「先看看示例世界」，正确行为是**切过去并把它补回来**，不是再造一个。
 *
 *  用法：`node tools/e2e/seed-sample-world.cjs`（写 LINGKUANG_TEST_DATA 指向的那份 JSON，并清空 vault） */
const fs = require('fs');
const path = require('path');

const DATA = process.env.LINGKUANG_TEST_DATA;
const VAULT = process.env.LINGKUANG_VAULT;
if (!DATA || !VAULT) { console.log('FAIL 需要 LINGKUANG_TEST_DATA / LINGKUANG_VAULT'); process.exit(1); }

fs.rmSync(VAULT, { recursive: true, force: true });
fs.mkdirSync(VAULT, { recursive: true });

const empty = (name) => ({ name, timelines: {}, order: [], docs: {} });
fs.writeFileSync(DATA, JSON.stringify({
  worldsets: {
    新世界: empty('新世界'),
    '示例 · 白石大陆': empty('示例 · 白石大陆'),
  },
}, null, 2), 'utf8');

console.log('已播种：新世界 + 一个**空的**「示例 · 白石大陆」（没有时间线）');
