// Small map helpers for the campus parking map. Coordinates are [longitude, latitude].
import { PARKING_SECTIONS } from '../config/constants.js';

// True when the point is inside the closed ring (ray casting). The campus is small and flat,
// so plain longitude/latitude math is accurate enough.
export function pointInRing([lng, lat], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// The parking section that contains this point, or null if it isn't inside any section.
export function sectionAt(longitude, latitude) {
  return PARKING_SECTIONS.find((s) => pointInRing([longitude, latitude], s.boundary)) ?? null;
}

const EARTH_RADIUS_M = 6371008.8;
const toRad = (deg) => (deg * Math.PI) / 180;

// Straight-line distance in metres between two [longitude, latitude] points (haversine formula).
export function distanceMeters([lng1, lat1], [lng2, lat2]) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}
