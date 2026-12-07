/** 灵框 · 手机独立服务（2026-12-07，第一百八十一轮）
 *
 *  为什么要独立：手机连不上 —— 因为监听的是 **electron.exe**，而 Windows 防火墙里放行的是
 *  node.exe（装机时就被各种脚本放行了）。把对外那一层挪到一个 node 进程上，问题就没了。
 *
 *  分工：
 *    · 这个进程（node）对外：`0.0.0.0:8787`，发手机页 + 把 `/api/*` 原样转给桌面应用。
 *    · 桌面应用（electron）对内：只监听 `127.0.0.1:8788`，干活、读写数据、跑 AI。
 *  手机永远只跟这个进程说话；它挂了，桌面照常。
 *
 *  跑法：`npm run remote`（或 node remote-service.js）
 *  日志里没有敏感信息；配对码在 `%APPDATA%\lingkuang\remote.json` 里，由桌面应用生成。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PUBLIC_PORT = Number(process.env.LK_REMOTE_PORT || 8789);
const APP_PORT = Number(process.env.LK_APP_PORT || 8788);
const APP = `http://127.0.0.1:${APP_PORT}`;
const WEB = path.join(__dirname, 'app-dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/mobile.html';
  const abs = path.normalize(path.join(WEB, rel));
  if (!abs.startsWith(path.normalize(WEB))) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(abs, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(abs)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
}

function proxy(req, res, url) {
  const target = new URL(APP + url.pathname + url.search);
  const opts = {
    hostname: target.hostname,
    port: target.port,
    path: target.pathname + target.search,
    method: req.method,
    headers: { ...req.headers, host: target.host },
  };
  const up = http.request(opts, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => {
    if (res.headersSent) { res.end(); return; }
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '桌面应用没开着（或没在 ' + APP_PORT + ' 上监听）：' + e.code }));
  });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url || '/', 'http://localhost'); } catch (e) { res.writeHead(400); res.end(); return; }
  if (url.pathname.startsWith('/api/')) proxy(req, res, url);
  else serveStatic(req, res, url);
});

function lanUrls(port) {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (!ni || ni.family !== 'IPv4' || ni.internal) continue;
      out.push(`http://${ni.address}:${port}/`);
    }
  }
  return out;
}

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') console.error(`端口 ${PUBLIC_PORT} 已被占用（服务是不是已经在跑了？）`);
  else console.error('服务起不来：', e && e.message);
});
server.listen(PUBLIC_PORT, '0.0.0.0', () => {
  console.log(`灵框手机服务：${PUBLIC_PORT} → 桌面应用 127.0.0.1:${APP_PORT}`);
  for (const u of lanUrls(PUBLIC_PORT)) console.log('  ' + u);
});

/* 桌面应用没开着时也别退出：手机页还能打开（只是 /api 会回 502，页面会提示连不上） */
