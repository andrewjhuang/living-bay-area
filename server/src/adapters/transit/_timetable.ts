import { bearing, csv, distM } from '../../core/adapter.ts';
import { unzip } from './_gtfs.ts';

/** A static GTFS timetable, read whole: each trip's stops in time order and the shape it follows. Shared by the
 * timetable feeds (Boston's harbor ferries, BART), which draw vehicles where the timetable puts them. */
export interface Trip { id: string; routeId: string; route: string; to: string; color?: string; service: string; stops: { t: number; lat: number; lon: number; name: string }[]; path: [number, number][] }
export interface Feed { trips: Trip[]; cal: Record<string, string>[]; dates: Record<string, string>[]; from?: string; until?: string }
export function parseFeed(zip: Buffer): Feed {
  const f = unzip(zip, ['routes.txt', 'trips.txt', 'stops.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt', 'shapes.txt', 'feed_info.txt']);
  const rows = (n: string) => csv((f[n] ?? '').replace(/^﻿/, ''));
  const by = (l: Record<string, string>[], k: string) => new Map(l.map((x) => [x[k], x]));
  const routes = by(rows('routes.txt'), 'route_id'), stops = by(rows('stops.txt'), 'stop_id'), shapes = new Map<string, [number, number, number][]>(), times = new Map<string, Record<string, string>[]>();
  for (const s of rows('shapes.txt')) (shapes.get(s.shape_id) ?? shapes.set(s.shape_id, []).get(s.shape_id)!).push([+s.shape_pt_sequence, +s.shape_pt_lat, +s.shape_pt_lon]);
  for (const s of rows('stop_times.txt')) (times.get(s.trip_id) ?? times.set(s.trip_id, []).get(s.trip_id)!).push(s);
  const sec = (x: string) => { const [h, m, s] = x.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
  const trips = rows('trips.txt').map((t): Trip => {
    const r = routes.get(t.route_id), st = (times.get(t.trip_id) ?? []).sort((a, b) => +a.stop_sequence - +b.stop_sequence).filter((x) => x.departure_time || x.arrival_time);
    const ss = st.flatMap((x) => { const s = stops.get(x.stop_id)!, p = { lat: +s.stop_lat, lon: +s.stop_lon, name: s.stop_name.replace(/\s*\([A-Z]+\)$/, '') }, a = sec(x.arrival_time || x.departure_time), d = sec(x.departure_time || x.arrival_time); return d > a ? [{ t: a, ...p }, { t: d, ...p }] : [{ t: a, ...p }]; });
    return { id: t.trip_id, routeId: t.route_id, route: r?.route_long_name || r?.route_short_name || '', color: /^[0-9a-f]{6}$/i.test(r?.route_color ?? '') ? '#' + r!.route_color : undefined, to: t.trip_headsign || ss.at(-1)?.name || '', service: t.service_id, stops: ss, path: (shapes.get(t.shape_id) ?? []).sort((a, b) => a[0] - b[0]).map((x): [number, number] => [x[1], x[2]]) };
  }).filter((t) => t.stops.length > 1);
  const info = rows('feed_info.txt')[0];
  return { trips, cal: rows('calendar.txt'), dates: rows('calendar_dates.txt'), from: info?.feed_start_date, until: info?.feed_end_date };
}
export function activeServices(f: Feed, ymd: string): Set<string> {
  const day = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date(ymd + 'T12:00Z').getUTCDay()], d = ymd.replace(/-/g, '');
  const on = new Set(f.cal.filter((c) => c[day] === '1' && c.start_date <= d && d <= c.end_date).map((c) => c.service_id));
  for (const x of f.dates) if (x.date === d) x.exception_type === '1' ? on.add(x.service_id) : on.delete(x.service_id);
  return on;
}
/** Where the timetable puts a trip `now`, following the published shape between the two stops. */
export function place(t: Trip, secs: number): { lat: number; lon: number; heading?: number; next: string; speed: number; dock: boolean } | undefined {
  const i = t.stops.findIndex((s, k) => k + 1 < t.stops.length && secs >= s.t && secs < t.stops[k + 1].t); if (i < 0) return;
  const a = t.stops[i], b = t.stops[i + 1], f = (secs - a.t) / (b.t - a.t);
  if (a.lat === b.lat && a.lon === b.lon) return { lat: a.lat, lon: a.lon, next: b.name, speed: 0, dock: true };
  const near = (s: { lat: number; lon: number }, from = 0) => { let best = from, d = Infinity; for (let k = from; k < t.path.length; k++) { const x = distM(s.lat, s.lon, t.path[k][0], t.path[k][1]); if (x < d) { d = x; best = k; } } return best; };
  let line: [number, number][] = [[a.lat, a.lon]];
  if (t.path.length > 1) { const s = near(a), e = near(b, s); line.push(...t.path.slice(s, e + 1)); }
  line.push([b.lat, b.lon]);
  const seg = line.slice(1).map((p, k) => distM(...line[k], ...p)), total = seg.reduce((x, y) => x + y, 0); let left = total * f;
  for (let k = 0; k < seg.length; k++) {
    if (left > seg[k]) { left -= seg[k]; continue; }
    const [p, q] = [line[k], line[k + 1]], u = seg[k] ? left / seg[k] : 0;
    return { lat: p[0] + (q[0] - p[0]) * u, lon: p[1] + (q[1] - p[1]) * u, heading: seg[k] > 1 ? bearing(...p, ...q) : undefined, next: b.name, speed: total / (b.t - a.t), dock: false };
  }
  return;
}
