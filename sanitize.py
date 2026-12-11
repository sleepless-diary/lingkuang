import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

helper = """/** 去掉「循环内部提示」——那些是给模型看的括号话，不是正文。
 *  第三百九十七轮事故：模型把「这轮调用的工具已经够多了」这类话写进了 set_doc/append_doc，
 *  用户正文里就多了这么一句。凡是这类句子写库时一律剔除。
 *  返回 [清洗后的文本, 剔除的条数]。 */
const HINT_RE = /^[（(【]\\s*(?:[^）)】]{0,40}(?:工具|轮次|不要再调用|系统提示|已经够多|资料已经够多|十分钟|直接基于|直接根据))[^）)】]{0,20}[）)】]?\\s*$/;
function stripInternalHints(text: string): [string, number] {
  const lines = String(text || '').split('\\n');
  let dropped = 0;
  const kept = lines.filter((ln) => {
    const t = ln.trim();
    if (!t) return true;
    if (t.startsWith('【工具 ') || t.startsWith('【tool ')) { dropped += 1; return false; }
    if (HINT_RE.test(t)) { dropped += 1; return false; }
    return true;
  });
  return [kept.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trim(), dropped];
}

"""
anchor = "function runTool(name: string, args: Record<string, unknown>): string | Promise<string> {"
assert anchor in s
s = s.replace(anchor, helper + anchor, 1)

# set_doc
s = s.replace("""    ref.e.text = String(args.text || '');
    afterWrite();
    return `已整篇替换「${ref.e.name}」（${ref.e.text.length} 字）。现在开头是：${ref.e.text.slice(0, 40)}`;""",
"""    const [clean, dropped] = stripInternalHints(String(args.text || ''));
    if (!clean) return '正文是空的（或只剩系统提示），没改。';
    ref.e.text = clean;
    afterWrite();
    return `已整篇替换「${ref.e.name}」（${ref.e.text.length} 字${dropped ? `，剔掉 ${dropped} 句系统提示` : ''}）。现在开头是：${ref.e.text.slice(0, 40)}`;""", 1)

# append_doc
s = s.replace("""    const add = String(args.text || '').trim();
    if (!add) return '要追加的内容是空的。';
    ref.e.text = (String(ref.e.text || '').trim() + '\\n\\n' + add).trim();
    afterWrite();
    return `已在「${ref.e.name}」末尾追加 ${add.length} 字。现在末尾是：${ref.e.text.slice(-40)}`;""",
"""    const [add, dropped] = stripInternalHints(String(args.text || '').trim());
    if (!add) return '要追加的内容是空的（或只剩系统提示），没写。';
    ref.e.text = (String(ref.e.text || '').trim() + '\\n\\n' + add).trim();
    afterWrite();
    return `已在「${ref.e.name}」末尾追加 ${add.length} 字${dropped ? `（剔掉 ${dropped} 句系统提示）` : ''}。现在末尾是：${ref.e.text.slice(-40)}`;""", 1)
p.write_text(s, encoding="utf-8")
print("写库前清提示已加")
