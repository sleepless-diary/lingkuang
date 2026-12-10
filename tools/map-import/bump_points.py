import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\map-import\extract_sim_map.py")
s = p.read_text(encoding="utf-8")
s = s.replace("MAX_POINTS = 120          # 每条轮廓最多保留多少点", "MAX_POINTS = 400          # 每条轮廓最多保留多少点（120 太糙，放港口不够用）")
s = s.replace("MAX_COAST = 10            # 最多保留几条海岸线", "MAX_COAST = 14            # 最多保留几条海岸线")
p.write_text(s, encoding="utf-8")
print("提高轮廓精度到 400 点")
