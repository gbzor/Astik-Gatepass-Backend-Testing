// PARKING MAP SERVICE: the data behind the live campus parking map.
//
// Layers: routes -> controllers -> services -> db. Read-only: it never changes data.
// Sections, gates and the campus outline are fixed settings in config/constants.js. Each parking
// area belongs to the section whose shape contains its coordinates (utils/geo.js), so the live
// counts per section are the sums of their areas. One query covers every section.
import {
  CAMPUS_GATES,
  CAMPUS_MAP,
  MAP_ATTRIBUTION,
  MAP_STYLE_URL,
  PARKING_SECTION_ALMOST_FULL_RATIO,
  PARKING_SECTION_STATUS,
  PARKING_SECTIONS,
} from '../config/constants.js';
import { pool } from '../db/index.js';
import { sectionAt } from '../utils/geo.js';

// Every ACTIVE area with the number of vehicles inside it now (uses idx_records_area_open).
const ACTIVE_AREAS = `
  SELECT a.id, a.name, a.latitude, a.longitude, a.capacity, count(r.id)::int AS occupied
    FROM parking_areas a
    LEFT JOIN parking_records r ON r.parking_area_id = a.id AND r.exited_at IS NULL
   WHERE a.is_active
   GROUP BY a.id
   ORDER BY lower(a.name), a.id`;

export function sectionStatus(capacity, occupied, areaCount) {
  if (areaCount === 0) return PARKING_SECTION_STATUS.CLOSED;
  if (occupied >= capacity) return PARKING_SECTION_STATUS.FULL;
  if (occupied >= capacity * PARKING_SECTION_ALMOST_FULL_RATIO) return PARKING_SECTION_STATUS.ALMOST_FULL;
  return PARKING_SECTION_STATUS.AVAILABLE;
}

// Live numbers for every section. The same for every viewer: counts only, no plates or names,
// so it is safe to send to students, faculty and admins alike.
export async function sectionCounts() {
  const { rows } = await pool.query(ACTIVE_AREAS);
  const bySection = new Map(PARKING_SECTIONS.map((s) => [s.code, []]));
  for (const row of rows) {
    const section = sectionAt(Number(row.longitude), Number(row.latitude));
    if (section) bySection.get(section.code).push(row);
  }
  return PARKING_SECTIONS.map((s) => {
    const areas = bySection.get(s.code).map((a) => ({
      id: a.id,
      name: a.name,
      capacity: a.capacity,
      occupied: a.occupied,
      available: Math.max(0, a.capacity - a.occupied),
    }));
    const capacity = areas.reduce((sum, a) => sum + a.capacity, 0);
    const occupied = areas.reduce((sum, a) => sum + a.occupied, 0);
    return {
      code: s.code,
      capacity,
      occupied,
      available: Math.max(0, capacity - occupied),
      status: sectionStatus(capacity, occupied, areas.length),
      areas,
    };
  });
}

// GET /api/parking/map: everything the map page needs in one call.
export async function getMap() {
  const counts = await sectionCounts();
  return {
    map: {
      styleUrl: MAP_STYLE_URL,
      attribution: MAP_ATTRIBUTION,
      ...CAMPUS_MAP,
    },
    sections: PARKING_SECTIONS.map((s, i) => ({
      code: s.code,
      name: s.name,
      description: s.description,
      allowedRoles: s.allowedRoles,
      labelAt: s.labelAt,
      boundary: s.boundary,
      ...counts[i],
    })),
    gates: CAMPUS_GATES,
    updatedAt: new Date().toISOString(),
  };
}
