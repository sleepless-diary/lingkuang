/** 灵框 · 沙箱里跑一段"定制算法"（第三百一十八轮）
 *
 *  用途：AI 写的**纯函数**脚本（比如"按设定规则在网格上扩散"）在**独立线程**里跑，
 *  拿回一张网格给上层画/存。见 `docs/SIMULATION-2026-12-08.md`。
 *
 *  安全边界（这里只做得到的事，别指望它挡得住一切）：
 *   · 新 `vm` 上下文，context 里**只给** Math / 若干 TypedArray / JSON 等纯计算的东西；
 *   · **不给** require / process / fetch / fs / setTimeout；
 *   · 主线程侧有时限（默认 8 秒），超了 `worker.terminate()`；
 *   · 只认 `run(input)` 一个出口，返回值必须是 `{ grid: number[] , legend? }`，长度 = width*height。
 *
 *  ⚠️ 输出**不回整张网格**：只回统计量 + 一块缩略网格（≤ 64×64），几千×几千的数组别往 IPC 里塞。
 */
'use strict';
const { parentPort, workerData } = require('worker_threads');
const vm = require('vm');

const MAX_SIDE = 64;     /* 回给上层的缩略网格边长上限 */

function fail(message) {
  parentPort.postMessage({ ok: false, error: String(message || '脚本出错') });
}

function downsample(grid, w, h) {
  const sw = Math.min(w, MAX_SIDE);
  const sh = Math.max(1, Math.round((h / w) * sw));
  const out = new Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor((x * w) / sw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / sw));
      const y0 = Math.floor((y * h) / sh);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / sh));
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) { sum += grid[yy * w + xx]; n++; }
      }
      out[y * sw + x] = n ? sum / n : 0;
    }
  }
  return { grid: out, width: sw, height: sh };
}

try {
  const job = workerData || {};
  const input = job.input || {};
  const w = Math.max(1, Math.min(4096, Number(input.width) || 64));
  const h = Math.max(1, Math.min(4096, Number(input.height) || 64));

  /* 只给纯计算的东西 —— 没有 require / process / fetch / 计时器 */
  const sandbox = {
    Math, JSON, Number, String, Boolean, Array, Object, isFinite, isNaN,
    Float32Array, Float64Array, Int32Array, Uint8Array, Uint32Array,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    width: w, height: h, seed: Number(input.seed) || 1, params: input.params || {},
  };
  vm.createContext(sandbox);

  const code = String(job.code || '');
  if (!code.trim()) fail('脚本是空的');

  /* 编译也算在时限里 */
  const t0 = Date.now();
  const script = new vm.Script(code, { filename: 'sim.js' });
  script.runInContext(sandbox, { timeout: Number(job.timeoutMs) || 8000 });

  if (typeof sandbox.run !== 'function') fail('脚本里没有 `function run(input)`');

  const res = sandbox.run({ width: w, height: h, seed: sandbox.seed, params: sandbox.params });
  const grid = res && res.grid;
  if (!grid || typeof grid.length !== 'number') fail('run() 要返回 { grid: 数字数组 }');
  if (grid.length !== w * h) fail(`grid 长度不对：${grid.length}，应该是 ${w}×${h}=${w * h}`);

  let min = Infinity, max = -Infinity, sum = 0, bad = 0;
  const nums = new Float64Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    const v = Number(grid[i]);
    if (!Number.isFinite(v)) { bad++; continue; }
    nums[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  if (bad) fail(`grid 里有 ${bad} 个非数字/NaN`);

  const small = downsample(nums, w, h);
  parentPort.postMessage({
    ok: true,
    ms: Date.now() - t0,
    width: w,
    height: h,
    min, max, mean: sum / grid.length,
    legend: (res && res.legend) || null,
    preview: small,
  });
} catch (e) {
  fail(e && e.message ? e.message : String(e));
}
