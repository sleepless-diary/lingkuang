import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 1) 去掉轮数上限：改成「不限轮数，但有三道闸」
old_head = """/* 工具循环上限。
 * 第三百四十六轮：6 轮太紧（用户实测撞到过「调了 12 次工具还在要」），放到 20。
 * 但光放开轮数会纵容它绕圈 —— 所以同时加两道闸：
 *   · 连续两次「同一个工具 + 同样参数」= 死循环，立刻停
 *   · 工具结果累计超过 TOOL_CHAR_BUDGET 字 = 上下文要爆了，停
 * 这样「想翻十层目录」能翻，但「原地打转」绕不出去。 */
const MAX_ROUND = 20;
const TOOL_CHAR_BUDGET = 90000;   /* 第三百八十四轮：世界大，一次多给点（deepseek-chat 上下文够） */"""
new_head = """/* 工具循环：**不设轮数上限**（第三百九十七轮，用户要求「别限制调用次数」）。
 * 但完全不设闸会卡死，所以留三道闸：
 *   · 连续两次「同一个工具 + 同样参数」= 死循环，立刻停
 *   · 工具结果累计超过 TOOL_CHAR_BUDGET 字 = 上下文要爆了，停
 *   · 整轮超过 TOOL_DEADLINE_MS（10 分钟）= 停（防模型无意义地刷小工具）
 * 用户要的是「想翻二十层就翻二十层」，这三道闸只在真失控时触发。 */
const TOOL_CHAR_BUDGET = 90000;   /* 第三百八十四轮：世界大，一次多给点（deepseek-chat 上下文够） */
const TOOL_DEADLINE_MS = 10 * 60 * 1000;"""
assert old_head in s
s = s.replace(old_head, new_head, 1)

# 2) 循环条件
s = s.replace("  for (let round = 0; round < MAX_ROUND; round++) {",
              "  const loopStart = Date.now();\n  for (let round = 0; ; round += 1) {", 1)

# 3) 原来的「最后一轮」判断 → 换成时间闸
s = s.replace("      if (round === MAX_ROUND - 1) break;",
              "      /* 时间闸：整轮跑太久就收（不限轮数之后，这是唯一防失控的硬边界） */\n"
              "      if (Date.now() - loopStart > TOOL_DEADLINE_MS) {\n"
              "        msgs.push({ role: 'user', content: '（已经查了十分钟，别再调工具了：直接用上面拿到的内容回答。）' });\n"
              "        break;\n"
              "      }", 1)

p.write_text(s, encoding="utf-8")
print("轮数上限已去掉")
