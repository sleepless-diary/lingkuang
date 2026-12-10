import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\main.js")
s = p.read_text(encoding="utf-8")
old = "    onPhoneState: remotePhoneState,\n  });"
new = "    onPhoneState: remotePhoneState,\n    mapFieldPath: MAP_FIELD_FILE,\n  });"
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")
print("ok")
