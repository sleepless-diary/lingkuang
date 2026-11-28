/** 索引笔记解析器的**旧入口**（第一百四十九轮起实现搬到项目根的 `md-index.js`）
 *
 *  为什么搬：主进程（`main.js`）现在要用它把 `时间线.md` 读成节点，而 `tools/` 不进打包。
 *  守卫与主进程必须吃同一份实现 —— 否则"守卫全绿、线上另一套"是迟早的事。
 */

'use strict';

module.exports = require('../../md-index.js');
