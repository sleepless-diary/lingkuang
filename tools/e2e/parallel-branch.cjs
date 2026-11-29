/* 灵框 · 并列视图里的分支泳道（第一百六十八轮 · P3 收尾）
 *
 *  用户要的是：分支在并列里也是"一条泳道"，能看出它从谁分出来的、哪些是继承来的、哪段被改写过。
 *
 *    ★1 分支泳道缩进一级 + `├─` 前缀（一眼看出它是从主线分出来的）
 *    ★2 分支泳道里：分叉点之前的父线事件以**暗色只读**画着（继承），自有事件正常显示
 *    ★3 改写段：自有事件比分叉点早 ⇒ 区间里铺一条淡色带（"这段被改写了"）
 *    ★4 主线泳道不受影响（没有继承节点）
 *    ★5 无未捕获异常
 *
 *  前置：node tools/e2e/parallel-branch.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/parallel-branch.cjs
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const DATA = process.env.LINGKUANG_TEST_DATA;
const PORT = process.env.LK_CDP_PORT || '9362';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

function seed(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const mk = (tl, id, title, year) => {
    const dir = path.join(root, '星海', tl, '事件');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${title}.md`), `---
id: ${id}
title: ${title}
year: ${year}
precision: year
type: world_event
---
#描述：
${title}

#正文：
夹具

`, 'utf8');
  };
  mk('主线', 'n8000000000001', '甲', -500);
  mk('主线', 'n8000000000002', '乙', 0);
  mk('主线', 'n8000000000003', '丙', 500);
  /* 分支：分叉点在「乙」（0 年），但它自己写了一个 -300 的事件（= 回到过去改写） */
  mk('分支1', 'n8000000000011', '回到过去', -300);

  if (DATA) {
    fs.mkdirSync(path.dirname(DATA), { recursive: true });
    fs.writeFileSync(DATA, JSON.stringify({
      worldsets: {
        星海: {
          name: '星海', order: [], docs: {},
          timelines: {
            'tl-分支1': {
              id: 'tl-分支1', name: '分支1', absOffset: 0, nodes: [], loops: [], storylines: [],
              fork: { tlId: 'tl-主线', tlName: '主线', nodeId: 'n8000000000002', inherit: true, atIteration: 2 },
            },
          },
        },
      },
    }, null, 2), 'utf8');
  }
  console.log('seeded ' + root);
}

async function main() {
  if (process.argv[2] === 'seed') { seed(process.argv[3] || VAULT || ''); return; }
  if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

  let target = null;
  for (let i = 0; i < 120; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  if (!target) { console.log(`FAIL 无法连接 CDP ${PORT}`); process.exit(1); }

  const w = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; });
  let id = 0; const pending = new Map();
  w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); w.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result?.result?.value;
  };
  const waitFor = async (fn, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(150); } return false; };

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl__n').length`)) >= 1);

  /* 打开并列（默认泳道 = 当前世界里有节点的时间线：主线 + 分支1） */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-lane').length`)) >= 2);
  await sleep(600);

  const shape = await ev(`(() => {
    const lanes = [...document.querySelectorAll('.lk-lane')];
    const info = lanes.map((l) => ({
      name: l.querySelector('.lk-lane__name')?.textContent ?? '',
      branch: l.classList.contains('is-branch'),
      prefix: l.querySelector('.lk-lane__branch')?.textContent ?? '',
      inherited: l.querySelectorAll('.tl__n.is-inherited').length,
      own: l.querySelectorAll('.tl__n:not(.is-inherited)').length,
      rewrite: l.querySelectorAll('.lk-lane__rewrite').length,
      rewriteW: Math.round(parseFloat(l.querySelector('.lk-lane__rewrite')?.style.width || '0')),
      names: [...l.querySelectorAll('.tl__name')].map((x) => x.textContent.trim()),
      meta: l.querySelector('.lk-lane__meta')?.textContent ?? '',
    }));
    return { n: lanes.length, info, rewriteBandsInBody: document.querySelectorAll('.lk-lane__body .lk-lane__rewrite').length };
  })()`);

  const main = shape.info.find((x) => x.name === '主线');
  const br = shape.info.find((x) => x.name === '分支1');

  check('★1 两条泳道；分支那条缩进一级并带 `├─` 前缀',
    shape.n === 2 && !!br && br.branch === true && String(br.prefix).includes('├') && main && main.branch === false,
    shape.info.map((x) => ({ name: x.name, branch: x.branch, prefix: x.prefix })));

  check('★2 分支泳道里：继承来的父线事件是暗色只读（甲、乙），自有事件正常（回到过去）',
    !!br && br.inherited === 2 && br.own === 1 && br.names.some((t) => t.includes('甲')) && br.names.some((t) => t.includes('乙')) && br.names.some((t) => t.includes('回到过去')),
    br);

  check('★3 改写段：自有事件比分叉点早 ⇒ 铺一条淡色带',
    !!br && br.rewrite === 1 && br.rewriteW > 4, { rewrite: br?.rewrite, width: br?.rewriteW });

  check('★1b 「钉在第几轮」：分支泳道标出第 2 轮（分支不会自动增殖，只标注轮次）',
    !!br && String(br.meta).includes('第 2 轮'), { meta: br?.meta });

  check('★4 主线泳道不受影响（没有继承节点、没有改写段）',
    !!main && main.inherited === 0 && main.rewrite === 0, main);

  const errs = await ev(`window.__errs ?? []`);
  check('★5 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
