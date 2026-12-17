# Rebuild riftbound-data.js: python3 tools/build_riftbound_data.py cards.json riftbound-data.js
import json, sys
src, out = sys.argv[1], sys.argv[2]
d = json.load(open(src))
pre = 'https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/'
setnames = {}
rows = []
R = {'Common':'C','Uncommon':'U','Rare':'R','Epic':'E','Showcase':'S'}
for c in d:
    parts = c['cardCode'].split('-')
    st = parts[0]
    if len(parts) == 2: num, total = parts[1], ''
    else: num, total = '-'.join(parts[1:-1]), parts[-1]
    setnames[st] = c['cardSet']
    img = c['imageUrl'][len(pre):]
    rows.append([st, num, total, c['name'], c.get('subtitle') or '', R.get(c['rarity'], c['rarity'] or ''), img])
rows.sort(key=lambda r: (r[0], r[1]))
js = ('// Riftbound card list, built from the riftbound-cards project (MIT licence,\n'
      '// github.com/LouisCourrian/riftbound-cards), which collects the official card gallery.\n'
      '// Each row: set, number, total, name, subtitle, rarity (C U R E S), image file.\n'
      '(typeof window !== "undefined" ? window : globalThis).RIFTBOUND_DATA = ' + json.dumps({'built': d[0].get('scrapedAt','')[:10], 'sets': setnames,
      'img': pre, 'cards': rows}, separators=(',', ':'), ensure_ascii=False) + ';\n')
open(out, 'w').write(js)
print(len(rows), len(js))
