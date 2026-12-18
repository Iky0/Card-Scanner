#!/usr/bin/env python3
"""Stamp a new site version so open copies of the site offer a Refresh.

Run from the repo root before pushing a change to the site's code:
    python3 tools/bump_version.py
It hashes the site's own files and writes the result to version.json and to BUILT in update.js.
Data files that the Actions update (prices, name lists) are left out, so they don't trigger the pop-up.
"""
import hashlib, json, pathlib, re, datetime

root = pathlib.Path(__file__).resolve().parent.parent
skip = {'update.js', 'riftbound-prices.json'}
files = sorted(p for p in root.iterdir() if p.is_file() and p.suffix in {'.html', '.css', '.js'} and p.name not in skip)
h = hashlib.sha256()
for p in files:
    h.update(p.name.encode()); h.update(p.read_bytes())
version = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d') + '-' + h.hexdigest()[:10]

old = json.loads((root / 'version.json').read_text()).get('version', '') if (root / 'version.json').exists() else ''
if old.split('-')[-1] == version.split('-')[-1]:
    print('No code changes since', old); raise SystemExit
(root / 'version.json').write_text(json.dumps({'version': version}) + '\n')
u = root / 'update.js'
u.write_text(re.sub(r"const BUILT = '[^']*';", f"const BUILT = '{version}';", u.read_text(), count=1))
print('Version', version)
