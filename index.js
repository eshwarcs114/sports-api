// index.js
const express = require('express');
const axios = require('axios');
const cors = require('cors');
require('dotenv').config();


const app = express();
app.use(cors());
app.use(express.json());

// ✅ Middleware to check API key
app.use((req, res, next) => {
  const key = req.headers['x-api-key']; // reads header from request
  if (key !== process.env.API_KEY) {
    return res.status(403).json({ error: 'Unauthorized: Invalid API key' });
  }
  next(); // continue to the next middleware/route
});


// Simple in-memory cache (dev only)
const cache = new Map();

function haversineDistance(lat1, lon1, lat2, lon2) {
  const toRad = (v) => (v * Math.PI) / 180;
  const R = 6371000; // meters
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function buildOverpassQuery(lat, lng, radius) {
  return `
[out:json][timeout:25];
(
  node(around:${radius},${lat},${lng})[leisure~"sports_centre|pitch|stadium"];
  way(around:${radius},${lat},${lng})[leisure~"sports_centre|pitch|stadium"];
  relation(around:${radius},${lat},${lng})[leisure~"sports_centre|pitch|stadium"];
  node(around:${radius},${lat},${lng})[sport];
  way(around:${radius},${lat},${lng})[sport];
  relation(around:${radius},${lat},${lng})[sport];
);
out center qt;
`;
}

function elementLatLng(el) {
  if (el.type === 'node' && el.lat && el.lon) return { lat: el.lat, lng: el.lon };
  if (el.center && el.center.lat && el.center.lon) return { lat: el.center.lat, lng: el.center.lon };
  return null;
}

app.get('/api/nearby', async (req, res) => {
  try {
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);
    const radius = parseInt(req.query.radius || '2000', 10); // default 2km
    const limit = parseInt(req.query.limit || '50', 10);

    if (!lat || !lng) return res.status(400).json({ error: 'lat and lng required' });

    const cacheKey = `${lat.toFixed(5)}:${lng.toFixed(5)}:${radius}`;
    const cached = cache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < 1000 * 60 * 5) { // 5 min cache
      return res.json({ source: 'cache', count: cached.results.length, results: cached.results.slice(0, limit) });
    }

    const query = buildOverpassQuery(lat, lng, radius);
    // POST the query to Overpass
    const overpassUrl = 'https://overpass-api.de/api/interpreter';
    const overpassResp = await axios.post(overpassUrl, query, {
      headers: { 'Content-Type': 'text/plain' },
      timeout: 30000
    });

    const elements = overpassResp.data && overpassResp.data.elements ? overpassResp.data.elements : [];

    const mapped = elements
      .map(el => {
        const ll = elementLatLng(el);
        if (!ll) return null;
        const name = (el.tags && (el.tags.name || el.tags['leisure'] || el.tags['sport'])) || 'Unnamed sports ground';
        const dist = haversineDistance(lat, lng, ll.lat, ll.lng);
        return {
          id: `${el.type}/${el.id}`,
          name,
          lat: ll.lat,
          lng: ll.lng,
          tags: el.tags || {},
          distance_m: Math.round(dist)
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.distance_m - b.distance_m);

    // de-duplicate by coordinates (simple)
    const dedup = [];
    const seen = new Set();
    for (const p of mapped) {
      const key = `${p.lat.toFixed(6)}:${p.lng.toFixed(6)}`;
      if (!seen.has(key)) {
        dedup.push(p);
        seen.add(key);
      }
    }

    // cache and respond
    cache.set(cacheKey, { ts: Date.now(), results: dedup });
    res.json({ source: 'overpass', count: dedup.length, results: dedup.slice(0, limit) });

  } catch (err) {
    console.error(err && err.response ? err.response.data : err.message || err);
    res.status(500).json({ error: 'Failed to fetch data', details: err.message || err });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));
