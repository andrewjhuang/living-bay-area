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
