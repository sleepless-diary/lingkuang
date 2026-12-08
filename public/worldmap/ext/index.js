/**
 * 地图扩展（灵框手机端 · 作者自用）
 *
 * 这个文件是给 AI 写的。地图页每次打开会 import 它；
 * 写坏了也不会把地图搞崩（加载失败就静默跳过，底图照常显示）。
 *
 * 约定：
 *   export const ext = {
 *     name: '扩展名',
 *     buttons: [{ label: '按钮文字', run(ctx, api) { ... } }],   // 可选：顶上多几个按钮
 *     onDraw(ctx, api) { ... },                                   // 可选：每次重绘后调用
 *     onTap(x, y, api) { ... },                                   // 可选：点地图（归一化坐标）
 *   }
 *
 * api 里有什么（实现见 src/mobile.ts 的 loadMapExt）：
 *   api.layer      当前图层 tag
 *   api.zoom       当前缩放
 *   api.width/height  地图容器的像素尺寸
 *   api.draw       一个已经对好坐标的 2D context（x∈[0,2], y∈[0,1] 归一化，
 *                  用 api.toPx(x, y) 换算成像素）
 *   api.toPx(x, y) 归一化 → 像素
 *   api.markers / api.paths / api.regions  从 maps 里读出来的图形
 *   api.setMarkers(list) 等  写回去（会存进 worldbuilding.json）
 *   api.toast(msg) 在顶上一行提示
 */
export const ext = {
  name: '示例扩展',
  buttons: [
    {
      label: '打个招呼',
      run(ctx, api) {
        api.toast(`示例扩展在工作：当前图层 ${api.layer}，缩放 ${api.zoom.toFixed(1)}x`);
      },
    },
  ],
  // onDraw(ctx, api) { /* 想往图上加东西就在这里画 */ },
  // onTap(x, y, api) { api.toast(`点到了 ${x.toFixed(3)}, ${y.toFixed(3)}`); },
};
