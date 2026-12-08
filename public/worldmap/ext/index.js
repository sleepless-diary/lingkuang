/**
 * 地图扩展（灵框手机端 · 作者自用）
 *
 * 这个文件是给 AI 写的。地图页每次打开会 import 它；
 * 写坏了也不会把地图搞崩（加载失败就静默跳过，底图照常显示）。
 *
 * 约定：
 *   export const ext = {
 *     name: '扩展名',
 *     buttons: [{ label: '按钮文字', run(ctx, api) { ... } }],   // 可选：顶栏多几个按钮
 *     onDraw(ctx, api) { ... },                                   // 可选：每次重绘后调用
 *     onTap(x, y, api) { ... },                                   // 可选：点地图（归一化坐标）
 *   }
 *
 * api 里有什么（实现见 src/mobile.ts 的 loadMapExt）：
 *   api.layer      当前图层 tag
 *   api.zoom       当前缩放
 *   api.width/height  地图容器的像素尺寸
 *   api.toPx(x, y) 归一化坐标（x∈[0,2], y∈[0,1]）→ 像素
 *   api.toast(msg) 在顶上一行提示
 *
 * 现在这里是**空的** —— 矢量开关（区域描边 / 点 / 线 / 闭合区）已经是内置功能，
 * 不再放在扩展里。加新功能就在下面写。
 */
export const ext = {
  name: '地图扩展',
  buttons: [],
};
