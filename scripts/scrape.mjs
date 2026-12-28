import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const FND_PATH = path.join(DATA_DIR, 'fnd.json');
const RAIN_PATH = path.join(DATA_DIR, 'hko_rain.json');

const FND_URL = 'https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=fnd&lang=tc';
const RAIN_URL = 'https://data.weather.gov.hk/weatherAPI/opendata/hourlyRainfall.php?lang=tc';

const HKO_STATION_ID = 'RF023';
const HKO_STATION_NAME = '香港天文台';
const HKT_OFFSET_MS = 8 * 60 * 60 * 1000;

function formatHktIso(date = new Date()) {
  const hkt = new Date(date.getTime() + HKT_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  const y = hkt.getUTCFullYear();
  const m = pad(hkt.getUTCMonth() + 1);
  const d = pad(hkt.getUTCDate());
  const hh = pad(hkt.getUTCHours());
  const mm = pad(hkt.getUTCMinutes());
  const ss = pad(hkt.getUTCSeconds());
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`;
}

function formatYyyymmdd(raw) {
  if (!raw || raw.length !== 8) return raw;
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

/**
 * Attribute a 1-hour rainfall window ending at obsTime to its midpoint in HKT.
 * Example: obsTime 2026-12-29T00:00:00+08:00 covers 2026-12-28 23:00–24:00,
 * so midpoint is 2026-12-28 23:30 => bucket "2026-12-28T23", date "2026-12-28".
 */
function getHourBucket(obsTimeStr) {
  const obsDate = new Date(obsTimeStr);
  if (Number.isNaN(obsDate.getTime())) {
    throw new Error(`Invalid obsTime: ${obsTimeStr}`);
  }
  const midpointMs = obsDate.getTime() - 30 * 60 * 1000;
  const midpointHkt = new Date(midpointMs + HKT_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${midpointHkt.getUTCFullYear()}-${pad(midpointHkt.getUTCMonth() + 1)}-${pad(midpointHkt.getUTCDate())}`;
  const hourStr = pad(midpointHkt.getUTCHours());
  const obsHkt = new Date(obsDate.getTime() + HKT_OFFSET_MS);
  const obsMinutes = obsHkt.getUTCMinutes();
  // Distance from clean :00 boundary (0 is ideal, 15/45 is 15m away, 30 is 30m away)
  const boundaryDist = Math.min(obsMinutes, 60 - obsMinutes);
  return {
    bucketKey: `${dateStr}T${hourStr}`,
    dateStr,
    boundaryDist,
  };
}

async function readJsonOrDefault(filePath, fallback) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function fetchJsonWithRetry(url, retries = 3) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'hko-rain-tracker/1.0 (official-open-data-verification)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw new Error(`Failed to fetch ${url}: ${lastError?.message || lastError}`);
}

function rebuildDailyTotals(hourly) {
  const byDate = {};
  const sortedKeys = Object.keys(hourly).sort();
  for (const key of sortedKeys) {
    const entry = hourly[key];
    const dateStr = key.slice(0, 10);
    if (!byDate[dateStr]) {
      byDate[dateStr] = { totalMm: 0, hoursCount: 0, missingHours: 0 };
    }
    if (entry.missing || entry.mm === null || typeof entry.mm !== 'number') {
      byDate[dateStr].missingHours += 1;
    } else {
      byDate[dateStr].totalMm += entry.mm;
      byDate[dateStr].hoursCount += 1;
    }
  }
  const daily = {};
  for (const dateStr of Object.keys(byDate).sort()) {
    daily[dateStr] = {
      totalMm: Math.round(byDate[dateStr].totalMm * 10) / 10,
      hoursCount: byDate[dateStr].hoursCount,
      missingHours: byDate[dateStr].missingHours,
    };
  }
  return daily;
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  const nowIso = formatHktIso();

  const [fndPayload, rainPayload] = await Promise.all([
    fetchJsonWithRetry(FND_URL),
    fetchJsonWithRetry(RAIN_URL),
  ]);

  // 1. Process 9-day Weather Forecast (fnd)
  const fndData = await readJsonOrDefault(FND_PATH, {
    lastChecked: null,
    snapshots: [],
  });

  let fndAdded = false;
  if (fndPayload?.updateTime && Array.isArray(fndPayload?.weatherForecast)) {
    const exists = fndData.snapshots.some((s) => s.updateTime === fndPayload.updateTime);
    if (!exists) {
      const snapshot = {
        updateTime: fndPayload.updateTime,
        forecasts: fndPayload.weatherForecast.map((item) => ({
          date: formatYyyymmdd(item.forecastDate),
          week: item.week || '',
          psr: item.PSR || '',
          icon: typeof item.ForecastIcon === 'number' ? item.ForecastIcon : Number(item.ForecastIcon),
          weather: item.forecastWeather || '',
          maxTemp: item.forecastMaxtemp?.value ?? null,
          minTemp: item.forecastMintemp?.value ?? null,
        })),
      };
      fndData.snapshots.push(snapshot);
      fndData.snapshots.sort((a, b) => a.updateTime.localeCompare(b.updateTime));
      fndAdded = true;
    }
  } else {
    throw new Error('Unexpected FND payload structure from HKO API');
  }

  // 2. Process HKO HQ Hourly Rainfall (RF023 / 香港天文台)
  const rainData = await readJsonOrDefault(RAIN_PATH, {
    stationId: HKO_STATION_ID,
    stationName: HKO_STATION_NAME,
    lastChecked: null,
    hourly: {},
    daily: {},
  });

  if (!rainPayload?.obsTime || !Array.isArray(rainPayload?.hourlyRainfall)) {
    throw new Error('Unexpected hourlyRainfall payload structure from HKO API');
  }

  const hkoRecord = rainPayload.hourlyRainfall.find(
    (row) => row.automaticWeatherStationID === HKO_STATION_ID || row.automaticWeatherStation === HKO_STATION_NAME
  );

  if (!hkoRecord) {
    throw new Error(`Could not find station ${HKO_STATION_ID} (${HKO_STATION_NAME}) in hourlyRainfall response`);
  }

  const { bucketKey, boundaryDist } = getHourBucket(rainPayload.obsTime);
  const rawVal = String(hkoRecord.value ?? '').trim();
  const isMissing = rawVal === '' || rawVal.toUpperCase() === 'M' || Number.isNaN(Number(rawVal));
  const numericMm = isMissing ? null : Number(rawVal);

  const existing = rainData.hourly[bucketKey];
  let rainUpdated = false;

  if (!existing) {
    rainData.hourly[bucketKey] = {
      mm: numericMm,
      obsTime: rainPayload.obsTime,
      missing: isMissing,
    };
    rainUpdated = true;
  } else {
    const existingDist = getHourBucket(existing.obsTime).boundaryDist;
    const shouldReplace =
      (existing.missing && !isMissing) ||
      (!isMissing && boundaryDist < existingDist);
    if (shouldReplace) {
      rainData.hourly[bucketKey] = {
        mm: numericMm,
        obsTime: rainPayload.obsTime,
        missing: isMissing,
      };
      rainUpdated = true;
    }
  }

  // Keep hourly keys sorted chronologically
  const sortedHourly = {};
  for (const key of Object.keys(rainData.hourly).sort()) {
    sortedHourly[key] = rainData.hourly[key];
  }
  rainData.hourly = sortedHourly;
  rainData.daily = rebuildDailyTotals(sortedHourly);

  // Only update timestamps and write files if there is new/updated data (or file didn't exist yet)
  if (fndAdded || !fndData.lastChecked) {
    fndData.lastChecked = nowIso;
    await writeFile(FND_PATH, JSON.stringify(fndData, null, 2) + '\n', 'utf8');
  }
  if (rainUpdated || !rainData.lastChecked) {
    rainData.lastChecked = nowIso;
    await writeFile(RAIN_PATH, JSON.stringify(rainData, null, 2) + '\n', 'utf8');
  }

  console.log(
    JSON.stringify(
      {
        checkedAt: nowIso,
        fnd: {
          updateTime: fndPayload.updateTime,
          added: fndAdded,
          totalSnapshots: fndData.snapshots.length,
        },
        rain: {
          station: `${hkoRecord.automaticWeatherStation} (${hkoRecord.automaticWeatherStationID})`,
          obsTime: rainPayload.obsTime,
          bucketKey,
          mm: numericMm,
          missing: isMissing,
          updated: rainUpdated,
          totalHours: Object.keys(rainData.hourly).length,
          totalDays: Object.keys(rainData.daily).length,
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('[scrape error]', err);
  process.exit(1);
});
