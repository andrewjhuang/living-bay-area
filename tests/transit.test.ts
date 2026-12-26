import { describe, expect, it } from 'vitest';
import { bakedLines, keysIn, lineFor } from '../server/src/adapters/transit/gtfs-rt.ts';

describe('transit feeds', () => {
  it('finds the keys a feed address needs', () => {
    expect(keysIn('https://api.511.org/transit/vehiclepositions?api_key={API_511}&agency=RG', undefined)).toEqual(['API_511']);
    expect(keysIn('https://example.org/vehicles.pb')).toEqual([]);
  });

  it('puts a regional vehicle on its own agency line, by route_id or short name', () => {
    const lines = bakedLines({
      rail: {
        '12': { short: 'Blue-N', agency: 'Bay Area Rapid Transit', type: 'subway', name: 'Dublin/Pleasanton to Daly City', color: '#0099CC' },
        '77120': { short: 'Local Weekend', agency: 'Caltrain', type: 'commuter', name: 'Local Weekend', color: '#dcddde' },
        N: { short: 'N', agency: 'San Francisco Municipal Transportation Agency', type: 'lightrail', name: 'JUDAH', color: '#2a9d5c' },
      },
    });
    expect(lineFor(lines, 'Caltrain', 'Local Weekend')?.key).toBe('77120');
    expect(lineFor(lines, 'San Francisco Municipal Transportation Agency', 'N')?.key).toBe('N');
    // an AC Transit bus numbered 12 is not a BART train
    expect(lineFor(lines, 'AC TRANSIT', '12')).toBeUndefined();
    expect(lineFor(lines, undefined, '12')).toBeUndefined();
  });
});

describe('trip delays', () => {
  // protobuf by hand: FeedMessage{entity(2){trip_update(3){trip(1){trip_id(1)}, stop_time_update(2){arrival(2){delay(1)}}}}}
  const len = (b: number[]) => [b.length, ...b];
  const field = (no: number, b: number[]) => [(no << 3) | 2, ...len(b)];
  const varint = (no: number, v: number) => { const o = [no << 3]; do { let x = v & 127; v = Math.floor(v / 128); if (v) x |= 128; o.push(x); } while (v); return o; };
  const id = [...Buffer.from('T1')];
  const tu = [...field(1, field(1, id)), ...field(2, field(2, varint(1, 171)))];
  const feed = Buffer.from(field(2, field(3, tu)));
  it('reads the delay at the next stop', async () => {
    const { tripDelays } = await import('../server/src/adapters/transit/_gtfs.ts');
    expect(tripDelays(feed).get('T1')).toBe(171);
  });
});

describe('BART timetable', () => {
  it('takes the dated timetable that covers today, not the plain link that has moved on', async () => {
    const { timetableFor } = await import('../cities/bay-area/adapters/transit/bart.ts');
    const page = '<a href="/dev/schedules/google_transit.zip">x</a><a href="/sites/default/files/2026-12/google_transit_20260810-20270108_v06.zip">y</a><a href="/sites/default/files/2026-12/google_transit_20270111-20270806_v01.zip">z</a>';
    expect(timetableFor(page, '2026-12-26')).toBe('https://www.bart.gov/sites/default/files/2026-12/google_transit_20260810-20270108_v06.zip');
    expect(timetableFor(page, '2027-02-01')).toBe('https://www.bart.gov/sites/default/files/2026-12/google_transit_20270111-20270806_v01.zip');
    expect(timetableFor('', '2026-12-26')).toBe('https://www.bart.gov/dev/schedules/google_transit.zip');
  });
});
