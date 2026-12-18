"""Save a tiny colour grid of every Riftbound card that has more than one printing.

The scanner compares the snapped card with these grids to tell regular, alternate-art and
overnumbered printings apart when it can't read the small number. Run by
.github/workflows/riftbound-art.yml; writes riftbound-art.json.
"""
import base64, io, json, os, sys, time, urllib.request
from collections import Counter
from PIL import Image

W, H = 6, 8
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    src = open(os.path.join(ROOT, 'riftbound-data.js'), encoding='utf-8').read()
    data = json.loads(src[src.index('{'):src.rindex('}') + 1])
    count = Counter((c[3], c[4]) for c in data['cards'])
    wanted = [c for c in data['cards'] if count[(c[3], c[4])] > 1 and c[6]]
    out_path = os.path.join(ROOT, 'riftbound-art.json')
    old = {}
    if os.path.exists(out_path):
        old = json.load(open(out_path)).get('sig', {})
    sig, failed = {}, 0
    for c in wanted:
        key = c[6][:12]
        if key in old:
            sig[key] = old[key]
            continue
        try:
            req = urllib.request.Request(data['img'] + c[6], headers={'User-Agent': 'card-scanner-art/1.0'})
            raw = urllib.request.urlopen(req, timeout=30).read()
            im = Image.open(io.BytesIO(raw)).convert('RGB').resize((W * 10, H * 10), Image.BILINEAR)
            small = im.resize((W, H), Image.BOX)
            sig[key] = base64.b64encode(small.tobytes()).decode()
        except Exception as e:  # keep going; a missing grid only means that printing isn't compared
            failed += 1
            print('skip', c[0], c[1], e, file=sys.stderr)
        time.sleep(0.05)
    json.dump({'built': time.strftime('%Y-%m-%d'), 'w': W, 'h': H, 'sig': dict(sorted(sig.items()))},
              open(out_path, 'w'), separators=(',', ':'))
    print(f'{len(sig)} grids, {failed} failed')


if __name__ == '__main__':
    main()
