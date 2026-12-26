/**
 * Collects current prices of in-stock products from PC Express and keeps a price history.
 *
 * Usage: node scripts/update-prices.mjs <prices.json>
 * Run by .github/workflows/update-prices.yml. The file is read first (if present) so history is
 * kept, and is only rewritten after a successful run.
 *
 * It uses the store's public search feed, which its robots.txt permits, at under one request a
 * second. If the store asks us to slow down (HTTP 429), the run stops and the old data is kept.
 */
import fs from 'node:fs';

const STORE = 'https://pcx.com.ph';
const REQUEST_GAP_MS = 1200;
const HISTORY_DAYS = 180;
// Fewer than this means the store changed or blocked us, not that it sold out
const MIN_PRODUCTS = 60;

// Search relevance is loose, so results are sorted into categories by the store's product type
const CATEGORIES = [
  { id: 'cpu', type: /^processors$/i },
  { id: 'motherboard', type: /motherboard|mainboard/i },
  { id: 'gpu', type: /^graphics cards$/i },
  { id: 'ram', type: /^(u?dimm)$/i },
  { id: 'storage', type: /^solid state drives \(ssd\)$/i },
  { id: 'case', type: /^(pc|gaming) case$/i },
  { id: 'psu', type: /^power supplies$/i },
  { id: 'cooler', type: /^(computer system cooling parts|cpu air cooler)$/i, title: /cooler|liquid/i },
  { id: 'mouse', type: /^(wired |wireless |gaming )*(mouse|mice)$/i },
  { id: 'keyboard', type: /^(wired |wireless |gaming |mechanical )*keyboards?$/i },
  { id: 'headset', type: /^(gaming headset|headsets|wireless stereo headset)$/i },
  { id: 'mousepad', type: /^(gaming )?mouse ?pads?$/i },
  { id: 'mic', type: /^microphones$/i },
  { id: 'monitor', type: /^(gaming )?monitors$/i },
  { id: 'controller', type: /controller|gamepad/i },
  { id: 'speakers', type: /^(bluetooth )?speakers$/i },
];

const QUERIES = [
  'ryzen processor', 'ryzen 5 processor', 'intel core processor', 'intel core i5 processor', 'intel core ultra processor',
  'motherboard',
  'geforce rtx graphics card', 'radeon rx graphics card', 'rtx 3050 graphics card', 'rtx 5060 graphics card', 'rtx 5070 graphics card',
  'ddr4 8gb desktop memory', 'ddr4 16gb desktop memory', 'ddr5 16gb desktop memory', 'ddr5 32gb desktop memory',
  '500gb ssd', '512gb ssd', '1tb nvme ssd', '2tb nvme ssd',
  'mid tower case', 'pc chassis', 'micro atx case',
  '550w power supply', '650w power supply', '750w power supply', '850w power supply',
  'cpu air cooler', 'liquid cooler',
  'gaming mouse', 'mousepad', 'mechanical keyboard', 'wired keyboard',
  'gaming headset', 'wireless headset', 'usb microphone', 'controller',
  'gaming monitor', '24 inch monitor', '27 inch monitor', 'ips monitor',
  'speaker', 'usb speakers',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function search(query) {
  const params = new URLSearchParams({
    q: query,
    'resources[type]': 'product',
    'resources[limit]': '10',
    'resources[options][unavailable_products]': 'hide',
  });
  const response = await fetch(`${STORE}/search/suggest.json?${params}`, { signal: AbortSignal.timeout(15000) });
  if (response.status === 429) {
    throw Object.assign(new Error('The store asked us to slow down (HTTP 429).'), { stop: true });
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  return data.resources.results.products;
}

/** Converts a store result into our format, or null if it is not something we track. */
export function toProduct(item) {
  const title = String(item.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const type = String(item.type ?? '');
  const category = CATEGORIES.find((c) => c.type.test(type) && (!c.title || c.title.test(title)))?.id;
  const pricePhp = Math.round(Number(item.price));
  if (!category || !title || !item.available || !item.handle || !/^\d+$/.test(String(item.id))) return null;
  if (!Number.isFinite(pricePhp) || pricePhp <= 0) return null;

  // Titles start with the brand, which the app shows separately
  const brand = String(item.vendor ?? '').trim().slice(0, 40);
  const rest = title.toLowerCase().startsWith(brand.toLowerCase()) ? title.slice(brand.length).match(/^[®™]*\s+(.+)$/) : null;
  const name = rest ? rest[1] : title;
  return { id: `pcx-${item.id}`, category, brand, name, pricePhp, url: `${STORE}/products/${encodeURIComponent(item.handle)}` };
}

/**
 * Merges this run into the previous file. History holds one [date, price] entry per price change.
 * Products missing from this run keep their history for a while, with an older lastSeen date.
 */
export function mergeProducts(previous, found, today) {
  const merged = new Map((previous?.products ?? []).map((product) => [product.id, product]));
  for (const product of found) {
    const history = [...(merged.get(product.id)?.history ?? [])];
    if (history.at(-1)?.[0] === today) history.pop();
    if (history.at(-1)?.[1] !== product.pricePhp) history.push([today, product.pricePhp]);
    merged.set(product.id, { ...product, firstSeen: merged.get(product.id)?.firstSeen ?? today, lastSeen: today, history });
  }

  const cutoff = new Date(Date.parse(today) - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  return [...merged.values()]
    .filter((product) => product.lastSeen >= cutoff)
    .map((product) => {
      // Keep the last change before the cutoff: it is the price the period started with
      const firstKept = Math.max(0, product.history.findLastIndex(([date]) => date <= cutoff));
      return { ...product, history: product.history.slice(firstKept) };
    })
    .sort((a, b) => a.category.localeCompare(b.category) || a.pricePhp - b.pricePhp || a.id.localeCompare(b.id));
}

async function main(file) {
  if (!file) throw new Error('Usage: node scripts/update-prices.mjs <prices.json>');
  // A corrupt file throws here on purpose: overwriting it would lose the history
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

  const found = new Map();
  let failures = 0;
  for (const query of QUERIES) {
    const started = Date.now();
    try {
      for (const item of await search(query)) {
        const product = toProduct(item);
        if (product) found.set(product.id, product);
      }
    } catch (error) {
      if (error.stop) throw error;
      failures += 1;
      console.warn(`"${query}" failed: ${error.message}`);
    }
    await sleep(Math.max(0, REQUEST_GAP_MS - (Date.now() - started)));
  }

  if (found.size < MIN_PRODUCTS || failures > QUERIES.length / 4) {
    throw new Error(`Only ${found.size} products found with ${failures} failed searches. Keeping the old prices.`);
  }

  const now = new Date();
  // Dates are Philippine calendar days
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
  const products = mergeProducts(previous, [...found.values()], today);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ updatedAt: now.toISOString(), day: today, store: 'PC Express', products }));
  fs.renameSync(`${file}.tmp`, file);
  console.log(`Saved ${found.size} current prices (${products.length} tracked).`);
}

if (process.argv[1]?.endsWith('update-prices.mjs')) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
