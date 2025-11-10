const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const RobotsParser = require('robots-parser');
const { RateLimiterMemory } = require('rate-limiter-flexible');
const url = require('url');

const app = express();
const PORT = process.env.PORT || 3000;

let TARGET_URL = process.env.TARGET_URL || 'https://example.com';
let SELECTOR = process.env.SELECTOR || 'h1';
let INTERVAL_MS = parseInt(process.env.INTERVAL_MS || '60_000'); // 60s por defecto

const state = {
  lastExtracted: null,
  lastFetchedAt: null,
  running: false,
  intervalHandle: null,
  backoffMs: 1000
};
const rateLimiter = new RateLimiterMemory({
  points: 1, 
  duration: 1 
});

async function allowedByRobots(target) {
  try {
    const parsed = new URL(target);
    const robotsUrl = `${parsed.protocol}//${parsed.host}/robots.txt`;
    const r = await axios.get(robotsUrl, { timeout: 5000 }).catch(() => null);
    if (!r || !r.data) return true; // si no hay robots.txt asumimos permitido (opcional)
    const robots = RobotsParser(robotsUrl, r.data);
    return robots.isAllowed(target, 'periodic-scraper-bot') || robots.isAllowed(target, '*');
  } catch (err) {
    // fallo al comprobar -> conservador: devolver false? Aquí devolvemos true con advertencia
    console.warn('Warning: no se pudo comprobar robots.txt, se continuará con precaución.', err.message);
    return true;
  }
}

function extractWithCheerio(html, selector) {
  const $ = cheerio.load(html);
  // Ejemplo: devolver todos los textos que coincidan con selector
  const items = [];
  $(selector).each((i, el) => {
    items.push($(el).text().trim());
  });
  return items;
}

// Intento de fetch con backoff y rate limiting simple
async function fetchAndExtract(targetUrl, selector) {
  // rate limiter: points consume
  await rateLimiter.consume('global', 1).catch(() => {
    // en caso de sobrepasar el rate limiter esperamos el tiempo de backoff
    console.warn('Rate limit local alcanzado: retrasando petición');
    return new Promise(res => setTimeout(res, state.backoffMs));
  });

  // comprobar robots.txt
  const allowed = await allowedByRobots(targetUrl);
  if (!allowed) {
    throw new Error('El acceso está bloqueado por robots.txt — no se realizará la petición');
  }

  try {
    const response = await axios.get(targetUrl, {
      timeout: 15000,
      headers: {
        'User-Agent': 'periodic-scraper-bot/1.0 (+https://example.com)'
      }
    });
    const html = response.data;
    const extracted = extractWithCheerio(html, selector);
    // reset backoff a valor mínimo
    state.backoffMs = 1000;
    return extracted;
  } catch (err) {
    // Incremental backoff
    state.backoffMs = Math.min(state.backoffMs * 2, 60_000); // tope 60s
    throw err;
  }
}

// Start periodic worker
function startWorker(targetUrl, selector, intervalMs) {
  if (state.running) return;
  state.running = true;
  TARGET_URL = targetUrl;
  SELECTOR = selector;
  INTERVAL_MS = intervalMs;

  const run = async () => {
    console.log(`[${new Date().toISOString()}] -> Intentando extraer ${SELECTOR} desde ${TARGET_URL}`);
    try {
      const extracted = await fetchAndExtract(TARGET_URL, SELECTOR);
      state.lastExtracted = extracted;
      state.lastFetchedAt = new Date().toISOString();
      console.log('Extraído:', extracted.slice(0, 10)); // log parcial
    } catch (err) {
      console.error('Error en fetch/extract:', err.message);
    }
  };

  // Ejecutar inmediatamente y luego periódicamente
  run();
  state.intervalHandle = setInterval(run, INTERVAL_MS);
  console.log(`Worker iniciado: ${TARGET_URL} -> selector "${SELECTOR}" cada ${INTERVAL_MS} ms`);
}

// Stop worker
function stopWorker() {
  if (!state.running) return;
  clearInterval(state.intervalHandle);
  state.intervalHandle = null;
  state.running = false;
  console.log('Worker detenido');
}

// Endpoint principal: instrucciones / estado
app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`
    <h1>Periodic Scraper</h1>
    <p>Estado del scraper: <strong>${state.running ? 'RUNNING' : 'STOPPED'}</strong></p>
    <p>Target: <code>${TARGET_URL}</code></p>
    <p>Selector: <code>${SELECTOR}</code></p>
    <p>Intervalo(ms): <code>${INTERVAL_MS}</code></p>
    <p>Última extracción: <code>${state.lastFetchedAt || '—'}</code></p>
    <p>Últimos datos extraídos (first 20):</p>
    <pre>${JSON.stringify((state.lastExtracted || []).slice(0,20), null, 2)}</pre>

    <h2>Control</h2>
    <ul>
      <li>Iniciar / reiniciar worker: <code>/start?url=TARGET&selector=CSS&interval=ms</code></li>
      <li>Parar worker: <code>/stop</code></li>
      <li>Forzar extracción ahora: <code>/now?url=TARGET&selector=CSS</code></li>
      <li>Ver raw (último): <code>/raw</code></li>
    </ul>

    <p><strong>Advertencias:</strong> si la web requiere JavaScript para renderizar contenido dinámico (SPA), este scraper <em>no</em> verá ese contenido. Respeta siempre robots.txt y evita hacer muchas peticiones en poco tiempo.</p>
  `);
});

app.get('/start', (req, res) => {
  const q = url.parse(req.url, true).query;
  const t = q.url || TARGET_URL;
  const s = q.selector || SELECTOR;
  const i = parseInt(q.interval) || INTERVAL_MS;

  // Simple validation
  try {
    new URL(t);
  } catch (_) {
    return res.status(400).send('Parámetro url inválido');
  }
  if (!s) return res.status(400).send('Parámetro selector CSS requerido');

  // si ya está corriendo, lo reiniciamos con nuevos parámetros
  if (state.running) stopWorker();
  startWorker(t, s, i);

  res.send(`Worker iniciado para ${t} selector="${s}" cada ${i} ms`);
});

// Parar
app.get('/stop', (req, res) => {
  stopWorker();
  res.send('Worker detenido');
});

// Forzar extracción ahora (no cambia estado)
app.get('/now', async (req, res) => {
  const q = url.parse(req.url, true).query;
  const t = q.url || TARGET_URL;
  const s = q.selector || SELECTOR;

  try {
    const result = await fetchAndExtract(t, s);
    state.lastExtracted = result;
    state.lastFetchedAt = new Date().toISOString();
    res.json({ ok: true, result, fetchedAt: state.lastFetchedAt });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/raw', (req, res) => {
  res.json({
    running: state.running,
    target: TARGET_URL,
    selector: SELECTOR,
    intervalMs: INTERVAL_MS,
    lastFetchedAt: state.lastFetchedAt,
    lastExtracted: state.lastExtracted
  });
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en http://localhost:${PORT}`);
  console.log('Visita /start?url=TARGET&selector=CSS&interval=ms para iniciar el scraper');
});
