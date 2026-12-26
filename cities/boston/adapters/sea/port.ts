import { localDate, localTime, defineAdapter } from '../../../../server/src/core/adapter.ts';
import type { CityEvent, Entity } from '../../../../shared/model.ts';
import { activeServices, parseFeed, place, type Feed } from '../../../../server/src/adapters/transit/_timetable.ts';
export { activeServices, parseFeed, place };

/** IMF PortWatch: satellite-AIS port calls per day for the Port of Boston. Published weekly, about a week behind. */
const PW = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Ports_Data/FeatureServer/0/query?f=json&where=';
const portwatch = defineAdapter({
  id: 'portwatch-boston',
  intervalMs: 3600e3, // data changes weekly; the query is slow and fails now and then, so retry hourly but fetch at most twice a day
  async poll(ctx) {
    const kept = ctx.cacheGet<Entity[]>('port'); if (kept) return ctx.setEntities(kept);
    const from = localDate(Date.now() - 45 * 864e5); // the layer rejects ORDER BY, so sort here
    const d = await ctx.json(`${PW}portid%3D%27port159%27+AND+date%3E%3D%27${from}%27&outFields=date,portcalls,portcalls_container,portcalls_tanker,portcalls_dry_bulk,portcalls_general_cargo,portcalls_roro`, { timeoutMs: 70e3 });
    const rows = (d.features ?? []).map((f: any) => f.attributes).sort((a: any, b: any) => a.date.localeCompare(b.date)).slice(-7);
    const last = rows.at(-1); if (!last) throw new Error('PortWatch: ' + (d.error?.message ?? 'no rows'));
    const t = localTime(last.date + ' 12:00')!; if (Date.now() - t > 40 * 864e5) throw new Error('PortWatch tail is stale: ' + last.date);
    const sum = (k: string) => rows.reduce((a: number, r: any) => a + (r[k] ?? 0), 0);
    const list: Entity[] = [{
      id: 'portwatch-boston:port159', kind: 'place', source: 'portwatch-boston', basis: 'historical', label: 'Port of Boston', lat: 42.3675, lon: -71.0365, t,
      props: {
        status: `${sum('portcalls')} cargo ship calls in the week to ${last.date}`, url: 'https://portwatch.imf.org/pages/583d158755a04ef0933fa070f66e6d42',
        readings: [['Tankers', 'portcalls_tanker'], ['Container ships', 'portcalls_container'], ['Vehicle carriers', 'portcalls_roro'], ['Bulk carriers', 'portcalls_dry_bulk'], ['General cargo', 'portcalls_general_cargo']].map(([name, k]) => ({ name, value: sum(k), unit: 'calls/week' })),
      },
    }];
    ctx.setEntities(list); ctx.cacheSet('port', list, 12 * 3600e3);
  },
});

/** Community Boating publishes its flag (the color flown at the dock) as a one-line script used by its own home page. */
const FLAGS: Record<string, [string, string]> = { G: ['Green flag: light wind, all sailors', '#2e9e4f'], Y: ['Yellow flag: moderate wind, qualified sailors', '#e8b923'], R: ['Red flag: strong wind, experienced sailors only', '#c8342b'], C: ['Closed', '#777777'] };
const flag = defineAdapter({
  id: 'charles-river-flag',
  intervalMs: 15 * 60e3,
  async poll(ctx) {
    const m = /FLAG_COLOR\s*=\s*"(\w)"/.exec(await ctx.text('https://api.community-boating.org/api/flag')), f = FLAGS[m?.[1] ?? ''];
    if (!f) throw new Error('unrecognized flag response');
    ctx.setEntities([{ id: 'charles-river-flag:cbi', kind: 'sign', source: 'charles-river-flag', basis: 'observed', label: 'Community Boating flag', lat: 42.35975, lon: -71.07313, t: Date.now(), expires: Date.now() + 3600e3, props: { status: f[0], color: f[1], url: 'https://www.community-boating.org/' } }]);
  },
});

/** Scheduled ferries outside the MBTA. Boats are drawn along the published route at their timetable position: scheduled, never observed. */
const FEEDS = [
  { key: 'bhi', name: 'Boston Harbor Islands ferry', url: 'https://www.nps.gov/external-resources/gtfs/boha/boston-harbor-islands-ferry.zip' },
  { key: 'csi', name: 'Cathleen Stone Island ferry', url: 'https://www.nps.gov/external-resources/gtfs/boha/cathleen-stone-island-ferry.zip' },
  { key: 'ptown', name: 'Boston–Provincetown fast ferry', url: 'https://data.trilliumtransit.com/gtfs/baystatecruisecompany-ma-us/baystatecruisecompany-ma-us.zip' },
];
const feeds = new Map<string, { at: number; feed: Feed }>();
const ferries = defineAdapter({
  id: 'harbor-ferry-schedules',
  intervalMs: 30e3,
  async poll(ctx) {
    const now = Date.now(), out: Entity[] = [], events: CityEvent[] = []; let got = 0;
    for (const F of FEEDS) {
      let c = feeds.get(F.key);
      if (!c || now - c.at > 24 * 3600e3) {
        try { c = { at: now, feed: parseFeed(await ctx.buffer(F.url)) }; feeds.set(F.key, c); } catch (e: any) { ctx.log(`${F.key}: ${e.message}`); if (!c) { continue; } c.at = now - 23 * 3600e3; }
      }
      got++;
      const today = localDate(now), midnight = localTime(today + ' 12:00')! - 12 * 3600e3, on = activeServices(c.feed, today), secs = (now - midnight) / 1000;
      for (const t of c.feed.trips) {
        if (!on.has(t.service)) continue;
        const p = place(t, secs); if (!p) continue;
        out.push({ id: `harbor-ferry-schedules:${F.key}-${t.id}`, kind: 'ferry', source: 'harbor-ferry-schedules', basis: 'scheduled', label: F.name, lat: p.lat, lon: p.lon, heading: p.heading, speed: p.speed, t: now, expires: now + 120e3, props: { route: t.route, to: t.to, stop: p.next, color: t.color, class: 'ferry', status: p.dock ? 'At dock, by timetable' : 'Under way, by timetable' } });
      }
      // seasonal operators: say when the boats run again rather than showing nothing
      const starts = c.feed.cal.map((x) => x.start_date).filter((x) => x > today.replace(/-/g, '')).sort()[0];
      if (!on.size && starts) {
        const s = `${starts.slice(0, 4)}-${starts.slice(4, 6)}-${starts.slice(6)}`, st = c.feed.trips[0]?.stops[0];
        events.push({ id: `harbor-ferry-schedules:season-${F.key}-${s}`, kind: 'marine', source: 'harbor-ferry-schedules', basis: 'scheduled', title: `${F.name} resumes`, lat: st?.lat, lon: st?.lon, place: st?.name, t: now - (now % 864e5), start: localTime(s + ' 08:00'), severity: 0, expires: now + 3600e3, props: {} });
      }
    }
    if (!got) throw new Error('no ferry timetable could be read');
    ctx.setEntities(out); ctx.setEvents(events);
  },
});

export default [portwatch, flag, ferries];
