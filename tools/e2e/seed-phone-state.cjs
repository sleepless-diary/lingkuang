/* 造一份「手机推过来的对账快照」，给 tools/e2e/phone-recon.cjs 用。

   用法：LK_TEST_USERDATA=<隔离的 userData 目录> node tools/e2e/seed-phone-state.cjs
   写到 <userData>/phone-state.json —— 跟手机真推过来时落的是同一个文件。 */
'use strict';
const fs = require('fs');
const path = require('path');

const ud = process.env.LK_TEST_USERDATA || process.env.LINGKUANG_TEST_USERDATA || '';
if (!ud) {
  console.error('缺 LK_TEST_USERDATA（要指到隔离的 userData 目录）');
  process.exit(1);
}

const fp = (t) => {
  const s = String(t || '').replace(/^\s*#正文[：:]\s*/, '').replace(/\r\n/g, '\n').trim();
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36) + ':' + s.length;
};

const snap = {
  at: Date.now(),
  rows: [
    { id: '第一世界\u0000entity\u0000手机新加的设定', name: '手机新加的设定', tag: 'add', kind: 'entry' },
    { id: '第一世界\u0000entity\u0000教育', name: '教育', tag: 'change', kind: 'entry' },
  ],
  base: [
    /* 电脑上不存在 ⇒ 会算成「只有电脑变了 · 删掉」 */
    { k: '第一世界\u0000entity\u0000只在基线里的条目', n: '只在基线里的条目', kd: 'entity', fp: fp('基线正文') },
    /* 已经删掉的那条不在 base 里 —— 手机上删了它 */
  ],
};

fs.mkdirSync(ud, { recursive: true });
fs.writeFileSync(path.join(ud, 'phone-state.json'), JSON.stringify(snap));
console.log('seed OK  ' + path.join(ud, 'phone-state.json'));
console.log('  phone rows = ' + snap.rows.length + '，base = ' + snap.base.length);
