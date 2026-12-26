import { defineAdapter, localDate, localTime } from '../../../../server/src/core/adapter.ts';
import type { Entity } from '../../../../shared/model.ts';
import { tripDelays } from '../../../../server/src/adapters/transit/_gtfs.ts';
import { activeServices, parseFeed, place, type Feed } from '../../../../server/src/adapters/transit/_timetable.ts';

/**
 * BART publishes no train positions. Each train is drawn where its timetable puts it, moved back by the delay BART's
 * live trip updates give for it: "estimated" when BART reports on the trip, "scheduled" when it does not.
 */
const GTFS = 'https://www.bart.gov/dev/schedules/google_transit.zip';
const PAGE = 'https://www.bart.gov/schedules/developers/gtfs';
const UPDATES = 'https://api.bart.gov/gtfsrt/tripupdate.aspx';
let tt: { at: number; feed: Feed } | undefined;

/** BART's plain link moves to the next timetable weeks before it starts. Its developer page also links each timetable
 * by its dates (google_transit_20260810-20270108_v06.zip): take the newest that covers `ymd`, else the plain link. */
export function timetableFor(html: string, ymd: string): string {
  const d = ymd.replace(/-/g, ''), all = [...html.matchAll(/href="([^"]*google_transit_(\d{8})-(\d{8})_v(\d+)\.zip)"/g)];
  const ok = all.filter((m) => m[2] <= d && d <= m[3]).sort((a, b) => +b[4] - +a[4] || b[2].localeCompare(a[2]))[0];
  return ok ? new URL(ok[1], PAGE).href : GTFS;
}

export default defineAdapter({
  id: 'bart-schedule',
  intervalMs: 30e3,
  async poll(ctx) {
    const now = Date.now();
    if (!tt || now - tt.at > 24 * 3600e3) {
      // a failed download keeps yesterday's timetable and is tried again in an hour
      try {
        const url = timetableFor(await ctx.text(PAGE, { timeoutMs: 20e3 }).catch(() => ''), localDate(now));
        tt = { at: now, feed: parseFeed(await ctx.buffer(url, { timeoutMs: 60e3 })) };
      } catch (e: any) { if (!tt) throw e; ctx.log('timetable: ' + e.message); tt.at = now - 23 * 3600e3; }
    }
    const late = await ctx.buffer(UPDATES, { timeoutMs: 12e3 }).then(tripDelays).catch(() => new Map<string, number>());
    const today = localDate(now), yesterday = localDate(now - 864e5), midnight = localTime(today + ' 12:00')! - 12 * 3600e3, secs = (now - midnight) / 1000;
    // a trip after midnight belongs to yesterday's service, with times past 24:00
    const days = [{ on: activeServices(tt.feed, today), secs }, { on: activeServices(tt.feed, yesterday), secs: secs + 86400 }];
    const out: Entity[] = [], seen = new Set<string>();
    for (const t of tt.feed.trips) {
      for (const d of days) {
        if (!d.on.has(t.service) || seen.has(t.id)) continue;
        const delay = late.get(t.id), p = place(t, d.secs - (delay ?? 0)); if (!p) continue;
        seen.add(t.id);
        out.push({
          id: `bart-schedule:${t.id}`, kind: 'subway', source: 'bart-schedule', basis: delay == null ? 'scheduled' : 'estimated', label: t.route || 'BART',
          lat: p.lat, lon: p.lon, heading: p.heading, speed: p.speed, t: now, expires: now + 90e3,
          props: { route: t.routeId, routeName: t.route || undefined, agency: 'BART', to: t.to, stop: p.next, color: t.color, delay: delay && delay >= 60 ? Math.round(delay / 60) + ' min late' : undefined },
        });
      }
    }
    if (!out.length && days.every((d) => !d.on.size)) throw new Error('no BART service in the timetable today');
    ctx.setEntities(out);
  },
});
