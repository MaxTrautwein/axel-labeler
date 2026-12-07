/**
 * A vehicle is addressed by its key `<day>/<vehicle_id>`: the day folder `YYYY-MM-DD` it is in and
 * its id (the PCD file stem). `VehicleSummary.id` is that key.
 */

/** `<day>/<id>` → { day, id }. */
export function splitKey(key: string): { day: string; id: string } {
  const i = key.indexOf('/');
  return i < 0 ? { day: '', id: key } : { day: key.slice(0, i), id: key.slice(i + 1) };
}

/** The first 8 characters of the vehicle id, for lists and messages. */
export function shortId(key: string): string {
  return splitKey(key).id.slice(0, 8);
}

/** Router commands of the aggregate (frame null) or of a single frame. */
export function itemCommands(key: string, frame: number | null): (string | number)[] {
  const { day, id } = splitKey(key);
  return frame === null ? ['/v', day, id] : ['/v', day, id, 'f', frame];
}

/** API path of a vehicle: `/api/vehicles/<day>/<id>` (each part URL-encoded). */
export function vehiclePath(key: string): string {
  return '/api/vehicles/' + key.split('/').map(encodeURIComponent).join('/');
}
