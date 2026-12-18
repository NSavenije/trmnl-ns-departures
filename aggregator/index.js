// Fetches NS departure times for a configured list of stations and pushes
// them to a TRMNL private plugin via its webhook ingestion endpoint.
//
// Env vars:
//   NS_API_KEY          - required. NS API Portal subscription key (Ocp-Apim-Subscription-Key).
//   TRMNL_WEBHOOK_URL    - required. e.g. https://trmnl.com/api/custom_plugins/<PLUGIN_SETTINGS_UUID>
//   STATIONS             - required. Comma-separated station names, e.g.
//                           "Utrecht Zuilen,Amsterdam Zuid,Amsterdam Bijlmer ArenA,Utrecht Centraal"
//   MAX_JOURNEYS         - optional. Departures per station (default 4).
//   DEBUG                - optional. "1" to dump raw NS API responses to stderr.

const NS_BASE = 'https://gateway.apiportal.ns.nl/reisinformatie-api/api/v2';

function env(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required env var ${name}`);
  }
  return v;
}

const NS_API_KEY = env('NS_API_KEY');
const TRMNL_WEBHOOK_URL = env('TRMNL_WEBHOOK_URL');
const STATION_NAMES = env('STATIONS').split(',').map((s) => s.trim()).filter(Boolean);
const MAX_JOURNEYS = parseInt(env('MAX_JOURNEYS', '4'), 10);
const DEBUG = env('DEBUG', '') === '1';

function debug(...args) {
  if (DEBUG) console.error('[debug]', ...args);
}

async function nsFetch(path) {
  const res = await fetch(`${NS_BASE}${path}`, {
    headers: { 'Ocp-Apim-Subscription-Key': NS_API_KEY },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`NS API ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`NS API ${path} returned non-JSON: ${text.slice(0, 300)}`);
  }
  debug(path, JSON.stringify(json).slice(0, 500));
  return json;
}

// Resolves human station names (as typed by the user) to NS station codes
// by matching against NS's own /stations list, so we never hardcode codes
// we can't verify against the (login-gated) docs.
async function resolveStationCodes(names) {
  const stationsResp = await nsFetch('/stations');
  const all = stationsResp.payload || [];

  const normalize = (s) => s.toLowerCase().trim();
  const candidatesFor = (station) => {
    const namen = station.namen || {};
    const list = [namen.lang, namen.middel, namen.kort, station.code]
      .concat(station.synoniemen || [])
      .filter(Boolean)
      .map(normalize);
    return list;
  };

  const resolved = [];
  for (const wanted of names) {
    const w = normalize(wanted);
    let match =
      all.find((st) => candidatesFor(st).includes(w)) ||
      all.find((st) => candidatesFor(st).some((c) => c.startsWith(w) || w.startsWith(c))) ||
      all.find((st) => candidatesFor(st).some((c) => c.includes(w)));

    if (!match) {
      console.error(`Could not resolve station "${wanted}" against NS station list - skipping.`);
      continue;
    }
    resolved.push({ name: match.namen?.middel || match.namen?.lang || wanted, code: match.code });
  }
  return resolved;
}

function minutesBetween(a, b) {
  if (!a || !b) return 0;
  const diff = (new Date(a).getTime() - new Date(b).getTime()) / 60000;
  return Math.round(diff);
}

function formatTime(iso) {
  if (!iso) return '--:--';
  return new Intl.DateTimeFormat('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Amsterdam',
  }).format(new Date(iso));
}

async function fetchDepartures(code) {
  const resp = await nsFetch(
    `/departures?station=${encodeURIComponent(code)}&maxJourneys=${MAX_JOURNEYS}&lang=nl`
  );
  const departures = resp.payload?.departures || [];
  return departures.map((d) => {
    const planned = d.plannedDateTime;
    const actual = d.actualDateTime || planned;
    return {
      time: formatTime(actual),
      delay: minutesBetween(actual, planned),
      destination: d.direction || '',
      track: d.actualTrack || d.plannedTrack || '',
      category: d.product?.shortCategoryName || d.trainCategory || '',
      cancelled: !!d.cancelled,
    };
  });
}

async function main() {
  const resolvedStations = await resolveStationCodes(STATION_NAMES);
  if (resolvedStations.length === 0) {
    throw new Error('No stations could be resolved - check STATIONS env var.');
  }

  const stations = [];
  for (const st of resolvedStations) {
    try {
      const departures = await fetchDepartures(st.code);
      stations.push({ name: st.name, departures });
    } catch (e) {
      console.error(`Failed fetching departures for ${st.name} (${st.code}): ${e.message}`);
      stations.push({ name: st.name, departures: [], error: true });
    }
  }

  const payload = {
    merge_variables: {
      stations,
      generated_at: formatTime(new Date().toISOString()),
    },
  };

  debug('posting payload', JSON.stringify(payload));

  const res = await fetch(TRMNL_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`TRMNL webhook -> HTTP ${res.status}: ${text.slice(0, 500)}`);
  }
  console.log(`OK: pushed ${stations.length} stations to TRMNL at ${payload.merge_variables.generated_at}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
