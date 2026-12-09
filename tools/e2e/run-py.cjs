#!/usr/bin/env node
/** 跑 `tools/e2e/*.py` 那些守卫：找一个「装了 playwright 的 python」，把参数透传过去。
 *
 *  为什么要有这层壳：机器上 PATH 里的 `python` 未必装了 playwright，
 *  而真正能跑的那个可能是个 runtime 自带的解释器。按顺序试：
 *    ① 环境变量 LINGKUANG_PYTHON
 *    ② `.tools/e2e-python.txt`（本地文件，已被 gitignore —— 每台机器自己填一行路径）
 *    ③ PATH 里的 python / python3 / py
 *
 *  用法：node tools/e2e/run-py.cjs ms-tree.py   （= npm run guard:mstree）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
const pinFile = path.join(root, '.tools', 'e2e-python.txt');
let pinned = '';
try { pinned = fs.readFileSync(pinFile, 'utf8').trim(); } catch (e) { /* 没配就用 PATH 里的 */ }

const candidates = [process.env.LINGKUANG_PYTHON, pinned, 'python', 'python3', 'py'].filter(Boolean);

for (const bin of candidates) {
  const probe = spawnSync(bin, ['-c', 'import playwright, PIL, numpy'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) continue;
  const args = process.argv.slice(2);
  /* 脚本名按 tools/e2e 解析（npm 脚本里写的是裸名字，cwd 是仓库根） */
  if (args[0] && !path.isAbsolute(args[0]) && fs.existsSync(path.join(__dirname, args[0]))) {
    args[0] = path.join(__dirname, args[0]);
  }
  const run = spawnSync(bin, args, { stdio: 'inherit', cwd: root });
  process.exit(run.status === null ? 1 : run.status);
}

console.error('[guard] 没找到装了 playwright + Pillow + numpy 的 python。');
console.error('        临时指定：$env:LINGKUANG_PYTHON="<python.exe>"');
console.error('        或者往 ' + path.relative(root, pinFile) + ' 写一行 python.exe 的路径。');
process.exit(1);
