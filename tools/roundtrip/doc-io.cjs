/** 灵框 · 文档契约的参考实现 —— **真身在项目根的 `md-doc.js`**（第一百四十八轮起）
 *
 *  原来这里是应用外的一份实现，主进程另有一份「整文件重写」的序列化器，两边口径迟早分叉。
 *  现在只有一份：`F:\Projects\lingkuang-v3\md-doc.js`（主进程 `require('./md-doc.js')` 用的就是它），
 *  守卫也 require 同一份 ⇒ 守卫测到的就是线上跑的那段代码。
 *
 *  ⚠️ 别在这里再加实现。要改契约就改 `md-doc.js`，改完跑：
 *     npm run guard:roundtrip   （226 个真实 md 的往返）
 *     npm run guard:timeline    （索引笔记 = 一行一条）
 *     npm run guard:merge       （合并写盘：只改变了的那一处）
 */

'use strict';

module.exports = require('../../md-doc.js');
