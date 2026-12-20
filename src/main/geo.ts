export interface GeoPoint {
  lat: number;
  lon: number;
  label: string;
  source: string;
}

async function jsonWithTimeout(url: string, ms = 6500): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function locateByIp(): Promise<GeoPoint> {
  try {
    const j = await jsonWithTimeout('https://ipapi.co/json/');
    if (Number.isFinite(j.latitude) && Number.isFinite(j.longitude)) {
      return {
        lat: j.latitude,
        lon: j.longitude,
        label: [j.city, j.region, j.country_name].filter(Boolean).join(' · ') || '当前网络位置',
        source: 'ipapi.co',
      };
    }
  } catch { /* 尝试备用源 */ }

  const j = await jsonWithTimeout('http://ip-api.com/json/?fields=status,message,lat,lon,city,regionName,country');
  if (j?.status === 'success' && Number.isFinite(j.lat) && Number.isFinite(j.lon)) {
    return {
      lat: j.lat,
      lon: j.lon,
      label: [j.city, j.regionName, j.country].filter(Boolean).join(' · ') || '当前网络位置',
      source: 'ip-api.com',
    };
  }
  throw new Error('无法获取地理位置，请检查网络后重试');
}
