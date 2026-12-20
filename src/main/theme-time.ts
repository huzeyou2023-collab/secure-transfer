export interface DaySchedule {
  dayStart?: string;
  nightStart?: string;
  useSunTimes?: boolean;
  lat?: number | null;
  lon?: number | null;
}

export interface SunTime {
  sunrise: string;
  sunset: string;
  sunriseMin: number;
  sunsetMin: number;
}

const DAY_START = 7 * 60;
const NIGHT_START = 19 * 60;

export function hmToMinutes(v: unknown, fallback: number): number {
  if (typeof v !== 'string') return fallback;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return fallback;
  return h * 60 + min;
}

export function minutesToHm(v: number): string {
  const n = ((Math.round(v) % 1440) + 1440) % 1440;
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}

export function sunTimes(date: Date, lat: number, lon: number): SunTime | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const rad = Math.PI / 180;
  const start = Date.UTC(date.getFullYear(), 0, 0);
  const day = Math.floor((date.getTime() - start) / 86400000);
  const gamma = (2 * Math.PI / 365) * (day - 1 + (date.getHours() - 12) / 24);
  const eq = 229.18 * (
    0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma)
  );
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  const cosHa = Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl))
    - Math.tan(lat * rad) * Math.tan(decl);
  if (cosHa < -1 || cosHa > 1) return null;
  const ha = Math.acos(cosHa) / rad;
  const offset = -date.getTimezoneOffset();
  const sunrise = 720 - 4 * lon - eq - 4 * ha + offset;
  const sunset = 720 - 4 * lon - eq + 4 * ha + offset;
  return { sunrise: minutesToHm(sunrise), sunset: minutesToHm(sunset), sunriseMin: ((sunrise % 1440) + 1440) % 1440, sunsetMin: ((sunset % 1440) + 1440) % 1440 };
}

export function scheduledDark(date: Date, s?: DaySchedule | null): boolean {
  let dayStart = hmToMinutes(s?.dayStart, DAY_START);
  let nightStart = hmToMinutes(s?.nightStart, NIGHT_START);
  if (s?.useSunTimes) {
    const sun = sunTimes(date, Number(s.lat), Number(s.lon));
    if (sun) {
      dayStart = sun.sunriseMin;
      nightStart = sun.sunsetMin;
    }
  }
  const now = date.getHours() * 60 + date.getMinutes();
  if (dayStart === nightStart) return now < NIGHT_START || now >= DAY_START;
  if (nightStart > dayStart) return now < dayStart || now >= nightStart;
  return now >= nightStart && now < dayStart;
}
