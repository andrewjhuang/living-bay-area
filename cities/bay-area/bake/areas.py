"""Named areas for the Bay Area from the OpenStreetMap extract: city and town limits (admin_level 8; San Francisco, a city and county, is level 6), with
San Francisco's neighborhoods (admin_level 10, where mapped) in place of the one city polygon.

  .geo/venv-world/bin/python cities/bay-area/bake/areas.py .geo/bay-area/osm/region.osm.pbf cities/bay-area/areas.geojson [--survey]

--survey prints what the extract holds and writes nothing."""
import sys, json, collections, osmium, shapely, shapely.wkb
from shapely.geometry import box, mapping

src, out = sys.argv[1], sys.argv[2]
survey = '--survey' in sys.argv
city = json.load(open('cities/bay-area/city.json'))
b = city['bounds']; FRAME = box(b['west'], b['south'], b['east'], b['north'])
wkb = osmium.geom.WKBFactory()
found = []
fp = osmium.FileProcessor(src).with_areas().with_filter(osmium.filter.KeyFilter('boundary', 'place'))
for o in fp:
    if not o.is_area(): continue
    t = o.tags
    lvl = t.get('admin_level', '') if t.get('boundary') == 'administrative' else ''
    kind = 'admin' + lvl if lvl else ('place-' + t.get('place', '') if t.get('place') else '')
    if kind == 'admin6' and t.get('name') in ('San Francisco', 'City and County of San Francisco'): kind = 'admin8'
    if kind not in ('admin8', 'admin9', 'admin10', 'place-neighbourhood', 'place-suburb', 'place-quarter'): continue
    name = t.get('name')
    if not name: continue
    try: g = shapely.wkb.loads(wkb.create_multipolygon(o), hex=True)
    except Exception: continue
    if not g.intersects(FRAME): continue
    found.append((kind, name, g, t.get('is_in:city') or ''))
cnt = collections.Counter(k for k, *_ in found)
print('found', dict(cnt), flush=True)
if survey:
    sf = [g for k, n, g, _ in found if k == 'admin8' and n == 'San Francisco']
    for k in ('admin9', 'admin10', 'place-neighbourhood', 'place-suburb', 'place-quarter'):
        names = sorted({n for kk, n, g, _ in found if kk == k and sf and sf[0].contains(g.representative_point())})
        print(k, 'inside SF:', len(names), names[:25])
    sys.exit()

# One feature per city or town, clipped to the frame. OpenStreetMap holds no outlines for San Francisco's
# neighborhoods (only label points, which the bake already draws), so San Francisco is one area.
best = {}
for k, n, g, _ in found:
    if k != 'admin8' or n.startswith('Unincorporated'): continue
    n = 'San Francisco' if n == 'City and County of San Francisco' else n
    g = g if g.is_valid else g.buffer(0)
    c = g.intersection(FRAME)
    if c.is_empty or c.area < 1e-6: continue
    if n not in best or c.area > best[n].area: best[n] = c
feats = [{'type': 'Feature', 'properties': {'name': n}, 'geometry': mapping(shapely.set_precision(g.simplify(0.0001), 1e-5))} for n, g in sorted(best.items())]
json.dump({'type': 'FeatureCollection', 'features': feats}, open(out, 'w'), separators=(',', ':'))
print(len(feats), 'areas written to', out, ':', ', '.join(sorted(best)))
