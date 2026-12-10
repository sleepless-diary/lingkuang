/** 灵框 · 手机远端服务（2026-12-07，第一百七十四轮）
 *
 *  一句话：**手机不开第二份灵框，它只是这台电脑的遥控器**。
 *  数据、AI、工具执行全在桌面发生；手机只负责"读"和"说"，改由桌面那份现成的助手去做。
 *
 *  为什么这么切（用户 2026-12-07 定的方向）：
 *    · 手机上复刻沙盘（拖时间线、缩地图）等于重做交互层，几个月，手指上还别扭；
 *    · 而"读 + 让 AI 改"这件事，桌面已经全有了 —— 手机只要一条信道。
 *  所以这一层的全部职责就是：鉴权、喂状态、把一句话转给渲染进程里的助手、把结果流回去。
 *
 *  ⚠️ 三条边界：
 *    · 所有 `/api/*` 都要 token（`userData/remote.json`，首启生成）。没有 token 只能拿到登录页。
 *    · 这里**不碰 vault、不写任何文件** —— 写盘仍由渲染进程那套（store → actions → IPC）负责，
 *      否则就会有两条写入口、两套冲突规则。
 *    · 启动失败（端口被占）只记一条日志，绝不影响灵框本身。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function newToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function readBody(req, limit = 200 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(new Error('请求体太大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {object} opts
 * @param {string} opts.root        app-dist 的绝对路径（静态文件从这儿出）
 * @param {string} opts.token       鉴权 token
 * @param {number} opts.port
 * @param {() => object} opts.getState         状态快照（同步；由 main.js 组装）
 * @param {(world: string) => object} opts.getGraph     关系图（点 + 双链边）
 * @param {(text: string, emit: (ev: string, data: object) => void) => Promise<void>} opts.onSay
 *        「帮我改/查」—— 转发给渲染进程里的助手，边跑边 emit
 * @returns {{ server: import('http').Server, close: () => void }}
 */
function createRemoteServer(opts) {
  const { root, token, port, getState, getGraph, getExtra, onSay, onUndo, onSessions, onApply, onPhoneState, mapFieldPath } = opts;
  const bind = String(opts.bind || '0.0.0.0');   /* 桌面应用只给回环；对外那一层交给 remote-service.js */

  const authed = (req, url) => {
    const h = String(req.headers['x-lk-token'] || '');
    const q = url.searchParams.get('t') || '';
    return h === token || q === token;
  };

  const serveStatic = (req, res, url) => {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/mobile.html';
    /* 只允许 app-dist 里的文件：`..` 一律拒（这是唯一的路径边界） */
    const abs = path.normalize(path.join(root, rel));
    if (!abs.startsWith(path.normalize(root))) { res.writeHead(403); res.end('forbidden'); return; }
    fs.readFile(abs, (err, buf) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(abs)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(buf);
    });
  };

  /* APK 里页面跑在 `http://localhost`（Capacitor 本地壳），请求 `http://<电脑IP>:8789/api/*`
     是**跨域**：不带 `Access-Control-Allow-Origin` 浏览器会直接拦掉（还因为自定义头 `x-lk-token`
     先发 OPTIONS 预检）。所以这里统一给 /api/* 打上 CORS 头，并放行 OPTIONS。 */
  const applyCors = (req, res) => {
    const origin = req.headers.origin || '*';
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'x-lk-token, content-type',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
    const wh = res.writeHead.bind(res);
    res.writeHead = (code, hdrs) => {
      const merged = { ...(hdrs && typeof hdrs === 'object' ? hdrs : {}), ...headers };
      return wh(code, merged);
    };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        applyCors(req, res);
        if (req.method === 'OPTIONS') {          /* 预检：不带配对码，直接放行 */
          res.writeHead(204);
          res.end();
          return;
        }
      }
      if (url.pathname === '/api/ping') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, name: '灵框', need: 'token' }));
        return;
      }
      if (!url.pathname.startsWith('/api/')) { serveStatic(req, res, url); return; }

      if (!authed(req, url)) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '没带配对码' }));
        return;
      }

      if (url.pathname === '/api/map-field') {
        /* 手机要「原始场」：把打好的 sim-field.bin 直接给它（0.4 MB），AI 用 js 本地算 */
        if (!mapFieldPath) { res.writeHead(404); res.end('no field'); return; }
        fs.readFile(mapFieldPath(), (err, buf) => {
          if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('no field'); return; }
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
          res.end(buf);
        });
        return;
      }

      if (url.pathname === '/api/state') {
        const state = getState();
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(state));
        return;
      }

      if (url.pathname === '/api/maps' || url.pathname === '/api/schema' || url.pathname === '/api/trash' || url.pathname === '/api/backups' || url.pathname === '/api/lib') {
        const kind = url.pathname.slice('/api/'.length);
        const out = getExtra ? getExtra(kind, url.searchParams.get('world') || '') : { ok: false, error: '没接' };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(out));
        return;
      }

      if (url.pathname === '/api/graph') {
        const graph = getGraph(url.searchParams.get('world') || '');
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(graph));
        return;
      }

      if (url.pathname === '/api/sessions') {
        let op = null;
        if (req.method === 'POST') {
          const raw = await readBody(req);
          try { op = JSON.parse(raw || '{}').op || null; } catch (e) { op = null; }
        }
        const r = onSessions ? await onSessions(op) : { ok: false, error: '没接' };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(r));
        return;
      }

      if (url.pathname === '/api/undo' && req.method === 'POST') {
        const raw = await readBody(req);
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }
        const r = onUndo ? await onUndo(String(body.id || '')) : { ok: false, error: '没接' };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(r));
        return;
      }

      /* 手机把「我这边改了哪些」推一份过来，好让电脑也能看对账（第三百六十八轮）。
         只存一份快照，不动 vault —— 跟 /api/apply 是两件事：那个是"把改动落盘"，这个是"报个账"。 */
      if (url.pathname === '/api/phone-state' && req.method === 'POST') {
        const raw = await readBody(req, 4 * 1024 * 1024);
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }
        const r = onPhoneState ? await onPhoneState(body) : { ok: false, error: '没接' };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(r));
        return;
      }

      if (url.pathname === '/api/apply' && req.method === 'POST') {
        /* 手机把「手机这边改过的条目」推给电脑（第三百一十四轮）。
           这里**不写文件** —— 跟 /api/say 一样转给渲染进程，由它走 store/actions 落盘。 */
        const raw = await readBody(req);
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }
        const items = Array.isArray(body.items) ? body.items : [];
        const maps = Array.isArray(body.maps) ? body.maps : [];
        if (!items.length && !maps.length) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: '没有要推的条目' }));
          return;
        }
        const r = onApply ? await onApply({ items, maps }) : { ok: false, error: '桌面版本太旧，没有接收通道' };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(r));
        return;
      }

      if (url.pathname === '/api/say' && req.method === 'POST') {
        const raw = await readBody(req);
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }
        const text = String(body.text || '').trim();
        if (!text) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: '空的' }));
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        const emit = (ev, data) => {
          try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) { /* 手机断了就算了 */ }
        };
        emit('start', { at: Date.now() });
        try { await onSay(text, emit, String(body.session || '')); } catch (e) {
          emit('error', { message: e && e.message ? e.message : String(e) });
        }
        emit('done', { at: Date.now() });
        res.end();
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: '没有这个接口' }));
    } catch (err) {
      try {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      } catch (e) { /* 头已经发出去了 */ }
    }
  });

  server.on('error', () => { /* 端口被占：起不来就起不来，不许影响灵框 */ });
  server.listen(port, bind);
  return { server, close: () => { try { server.close(); } catch (e) { /* 已经关了 */ } } };
}

/** 本机能被手机访问的地址（局域网 + Tailscale 都在这儿，挑第一个非回环 IPv4） */
function lanUrls(port) {
  const os = require('os');
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (!ni || ni.family !== 'IPv4' || ni.internal) continue;
      out.push(`http://${ni.address}:${port}/`);
    }
  }
  return out;
}

module.exports = { createRemoteServer, newToken, lanUrls };
