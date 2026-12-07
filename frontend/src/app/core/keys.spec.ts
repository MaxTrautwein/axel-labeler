import { itemCommands, shortId, splitKey, vehiclePath } from './keys';

describe('vehicle keys', () => {
  const key = '2000-01-01/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

  it('splits day and id', () => {
    expect(splitKey(key)).toEqual({ day: '2000-01-01', id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' });
    expect(shortId(key)).toBe('0a1b2c3d');
  });

  it('builds routes and API paths', () => {
    expect(itemCommands(key, null)).toEqual(['/v', '2000-01-01', '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d']);
    expect(itemCommands(key, 7)).toEqual(['/v', '2000-01-01', '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', 'f', 7]);
    expect(vehiclePath('2000-01-01/veh 1')).toBe('/api/vehicles/2000-01-01/veh%201');
  });
});
