import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 1) 工具定义：放在 map_export 之前
anchor_export = "      name: 'map_export',"
idx = s.index(anchor_export)
head = s[:idx]
close = head.rindex("    function: {")
insert_at = head.rindex("  {", 0, close)
tool = """  {
    type: 'function',
    function: {
      name: 'map_gen',
      description: '给地图生成一片大陆轮廓（确定性，同 seed 同形状）：写进该地图的矢量线 + 地形参数，手机和电脑都会画出来。'
        + '地图本来没有地理内容时用它；已有内容就别乱调（会覆盖矢量线）。',
      parameters: {
        type: 'object',
        properties: {
          world: { type: 'string', description: '哪个世界，空 = 当前世界' },
          name: { type: 'string', description: '地图名；空 = 该世界第一张图' },
          seed: { type: 'number', description: '随机种子（同种子同形状），默认 7' },
          continents: { type: 'number', description: '几块大陆，默认 1，最多 3' },
          style: { type: 'string', enum: ['continent', 'islands'], description: '大陆 / 群岛，默认 continent' },
        },
        required: [],
      },
    },
  },
"""
s = s[:insert_at] + tool + s[insert_at:]

# 2) handler：放在 map_export 实现之前
anchor_h = "  if (name === 'map_export') {"
handler = """  if (name === 'map_gen') {
    const wname = String(args.world || '').trim() || curWorldName();
    const world = ensureWorld(wname);
    const wantName = String(args.name || '').trim();
    const seed = Number(args.seed) || 7;
    const n = Math.min(3, Math.max(1, Number(args.continents) || 1));
    const islands = String(args.style || 'continent') === 'islands';
    /* 确定性 PRNG（mulberry32）：同一个 seed 一定给出同一片大陆 */
    const rnd = (() => {
      let t = seed >>> 0;
      return () => {
        t += 0x6D2B79F5;
        let x = t;
        x = Math.imul(x ^ (x >>> 15), x | 1);
        x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
      };
    })();
    const pick = (a: number, b: number): number => a + (b - a) * rnd();
    const r2 = (v: number): number => Math.round(v * 10000) / 10000;
    const blobs: { kind: string; points: [number, number][] }[] = [];
    for (let k = 0; k < n; k += 1) {
      const cx = n === 1 ? 0.5 : pick(0.28, 0.72);
      const cy = n === 1 ? 0.5 : pick(0.32, 0.68);
      const rad = n === 1 ? pick(0.30, 0.38) : pick(0.16, 0.24);
      const h1 = { a: pick(0.03, 0.09), f: pick(2, 4), p: pick(0, Math.PI * 2) };
      const h2 = { a: pick(0.015, 0.05), f: pick(5, 8), p: pick(0, Math.PI * 2) };
      const steps = 72;
      const pts: [number, number][] = [];
      for (let i = 0; i < steps; i += 1) {
        const a = (Math.PI * 2 * i) / steps;
        const rr = rad + h1.a * Math.sin(h1.f * a + h1.p) + h2.a * Math.cos(h2.f * a + h2.p);
        pts.push([r2(cx + rr * Math.cos(a) * 1.15), r2(cy + rr * Math.sin(a) * 0.85)]);
      }
      pts.push([pts[0][0], pts[0][1]]);
      blobs.push({ kind: 'coast', points: pts });
      if (islands) {
        const isl = 3 + Math.floor(rnd() * 4);
        for (let j = 0; j < isl; j += 1) {
          const ix = pick(0.12, 0.88);
          const iy = pick(0.12, 0.88);
          const ir = pick(0.015, 0.045);
          const ip: [number, number][] = [];
          for (let i = 0; i < 18; i += 1) {
            const a = (Math.PI * 2 * i) / 18;
            const rr = ir * (0.75 + 0.5 * rnd());
            ip.push([r2(ix + rr * Math.cos(a)), r2(iy + rr * Math.sin(a))]);
          }
          ip.push([ip[0][0], ip[0][1]]);
          blobs.push({ kind: 'island', points: ip });
        }
      }
    }
    const maps = world.maps || (world.maps = []);
    let m = wantName ? maps.find((x) => x.name === wantName) : maps[0];
    if (!m) {
      m = {
        id: 'map' + Date.now().toString(36),
        name: wantName || (islands ? '群岛' : '大陆图'),
        width: 900,
        height: 500,
        markers: [],
        regions: [],
        paths: [],
        lines: [],
      };
      maps.push(m);
    }
    m.lines = blobs;
    m.terrain = { style: islands ? 'islands' : 'island', form: 'ridge', seed };
    beforeWrite();
    afterWrite();
    return `已给「${w.name} / ${m.name}」生成 ${blobs.length} 条轮廓（每条 ${blobs[0].points.length} 点左右），`
      + `地形 island · ridge · 种子 ${seed}。手机上打开地图就能看到。`;
  }
"""
assert anchor_h in s
s = s.replace(anchor_h, handler + anchor_h, 1)
p.write_text(s, encoding="utf-8")
print("map_gen 已加")
