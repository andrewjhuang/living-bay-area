import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineAdapter } from '../../core/adapter.ts';
import { tilesDir } from '../../core/load.ts';
import { inBounds, type Entity, type EntityKind } from '../../../../shared/model.ts';
import { CITY } from '../../../../shared/city.ts';
import { gtfsRoutes, vehiclePositions, type GtfsRoute } from './_gtfs.ts';

/**
 * Buses, trains and trams from any agency that publishes GTFS-realtime vehicle positions. A city lists its agencies in
 * city.json ("transit") and each becomes a feed, transit-<id>. Route names, colours and kinds come from the agency's
 * static GTFS, fetched once a day; without it vehicles are drawn as buses and labelled with the route id.
 *
 * `props.route` matches the keys tools/bake/shapes.py writes (route_id for rail, the short name for buses), so vehicles
 * follow their baked lines. An agency with a richer API of its own deserves its own feed in the city's folder.
 */
const OCC = ['EMPTY', 'MANY_SEATS_AVAILABLE', 'FEW_SEATS_AVAILABLE', 'STANDING_ROOM_ONLY', 'CRUSHED_STANDING_ROOM_ONLY', 'FULL', 'NOT_ACCEPTING_PASSENGERS'];
/** GTFS route_type, basic and extended, to the kind of vehicle drawn. */
export function kindOf(t: number | undefined): EntityKind {
  if (t == null) return 'bus';
  if (t === 0 || t === 5 || t === 12 || (t >= 900 && t < 1000)) return 'lightrail';
  if (t === 1 || (t >= 400 && t < 500)) return 'subway';
  if (t === 2 || (t >= 100 && t < 200)) return 'commuter';
  if (t === 4 || (t >= 1000 && t < 1100)) return 'ferry';
  return 'bus';
}

/** `{NAME}` in a feed address, filled from the environment so a key stays out of city.json. */
const KEYS = /\{([A-Z][A-Z0-9_]*)\}/g;
export const keysIn = (...u: (string | undefined)[]) => [...new Set(u.flatMap((x) => [...(x ?? '').matchAll(KEYS)].map((m) => m[1])))];
const fill = (u: string, key: (n: string) => string | undefined) => u.replace(KEYS, (_, n) => encodeURIComponent(key(n) ?? ''));

export interface BakedLine { key: string; short: string; agency: string; type: string; name: string; color: string }
/** The baked rail lines (shapes.json), for a regional feed without its own static GTFS. */
export function bakedLines(shapes: { rail?: Record<string, any> }): BakedLine[] {
  return Object.entries(shapes.rail ?? {}).map(([key, r]) => ({ key, short: r.short ?? '', agency: r.agency ?? '', type: r.type, name: r.name, color: r.color }));
}
/** The line a vehicle of `agency` (its name in agency.txt) reporting `route` rides: by route_id, then by short name. */
export function lineFor(lines: BakedLine[], agency: string | undefined, route: string): BakedLine | undefined {
  if (!agency) return undefined;
  const mine = lines.filter((l) => l.agency === agency);
  return mine.find((l) => l.key === route) ?? mine.find((l) => l.short === route);
}
const KIND: Record<string, EntityKind> = { subway: 'subway', lightrail: 'lightrail', commuter: 'commuter' };

export default (CITY.transit ?? []).map((f) => {
  const id = 'transit-' + f.id, every = Math.max(15, f.everyS ?? 15) * 1e3, keys = keysIn(f.vehicles, f.gtfs);
  let routes: { at: number; r: Record<string, GtfsRoute> } | undefined, lines: BakedLine[] | undefined;
  return defineAdapter({
    id,
    intervalMs: every,
    staleAfterMs: Math.max(120e3, every * 3),
    requires: keys.length ? keys : undefined,
    async poll(ctx) {
      const d = vehiclePositions(await ctx.buffer(fill(f.vehicles, ctx.secret), { timeoutMs: 12e3 })), now = Date.now();
      if (f.gtfs && (!routes || now - routes.at > 24 * 3600e3)) {
        // a failed download keeps yesterday's names and is tried again in an hour
        const r = await ctx.buffer(fill(f.gtfs, ctx.secret), { timeoutMs: 60e3 }).then(gtfsRoutes).catch(() => undefined);
        routes = r ? { at: now, r } : { at: now - 23 * 3600e3, r: routes?.r ?? {} };
      }
      if (f.agencies && !lines) { try { lines = bakedLines(JSON.parse(readFileSync(join(tilesDir(), 'shapes.json'), 'utf8'))); } catch { lines = []; } }
      const out: Entity[] = [];
      for (const v of d.vehicles) {
        if (!v.id || !inBounds(v.lat, v.lon, 0.05)) continue;
        const t = v.t ?? d.t ?? now; if (now - t > 10 * 60e3) continue;
        // a regional feed: ids read AGENCY:id, and only the agencies the city lists are kept
        let ag: { name: string; lines?: string } | undefined, route = v.route, vid = v.id;
        if (f.agencies) {
          const code = (v.route || v.trip || '').split(':')[0]; ag = f.agencies[code]; if (!ag) continue;
          route = v.route ? v.route.slice(code.length + 1) : undefined; vid = `${code}-${v.id}`;
        }
        const baked = ag && route ? lineFor(lines ?? [], ag.lines, route) : undefined;
        const r = !ag && v.route ? routes?.r[v.route] : undefined;
        const kind = baked ? KIND[baked.type] ?? 'bus' : kindOf(r?.type), rail = kind !== 'bus';
        const short = baked?.short || r?.short || route || '', name = baked?.name || r?.name || short, agency = ag?.name ?? f.name;
        out.push({
          id: `${id}:${vid}`, kind, source: id, basis: 'observed', label: rail ? name || agency : short ? `${short}` : agency,
          lat: v.lat, lon: v.lon, heading: v.bearing, speed: v.speed, t, expires: now + Math.max(90e3, every * 2.5),
          props: {
            route: baked ? baked.key : rail ? route : short || route, routeName: name || undefined, agency, vehicle: v.label ?? v.id, color: baked?.color ?? r?.color, trip: v.trip,
            occupancy: v.occupancy == null ? undefined : OCC[v.occupancy]?.toLowerCase().replace(/_/g, ' '),
          },
        });
      }
      ctx.setEntities(out);
    },
  });
});
