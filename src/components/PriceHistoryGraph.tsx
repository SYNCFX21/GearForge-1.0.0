import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2, TrendingDown } from 'lucide-react';
import { PriceData, TrackedProduct } from '../types';
import { getPrices } from '../lib/api';

const CATEGORY_LABELS: Record<TrackedProduct['category'], string> = {
  cpu: 'Processors',
  motherboard: 'Motherboards',
  gpu: 'Graphics Cards',
  ram: 'Memory',
  storage: 'Storage',
  case: 'Cases',
  psu: 'Power Supplies',
  cooler: 'Coolers',
  mouse: 'Mice',
  keyboard: 'Keyboards',
  headset: 'Headsets',
  mousepad: 'Mousepads',
  mic: 'Microphones',
  monitor: 'Monitors',
  controller: 'Controllers',
  speakers: 'Speakers'
};

const SELECT_CLASS = 'bg-[var(--app-bg)]/50 border border-white/15 text-white py-2 px-3 rounded-xl text-xs font-bold focus:outline-none focus:border-primary-500 cursor-pointer w-full';

const peso = (value: number) => `₱${value.toLocaleString('en-PH')}`;
const toTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
const formatDay = (day: string | number) =>
  new Date(day).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * Step line of a product's recorded prices. A price holds until the next recorded change.
 */
function PriceChart({ product }: { product: TrackedProduct }) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);

  const start = toTime(product.history[0][0]);
  const end = toTime(product.lastSeen);
  const prices = product.history.map(([, price]) => price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  // A flat line sits in the middle instead of filling the whole height
  const padding = (high - low) * 0.15 || high * 0.1;
  const x = (time: number) => ((time - start) / (end - start)) * 100;
  const y = (price: number) => (1 - (price - low + padding) / (high - low + padding * 2)) * 100;

  const path = product.history
    .map(([day, price], i) => (i === 0 ? `M 0 ${y(price)}` : `H ${x(toTime(day))} V ${y(price)}`))
    .join(' ') + ' H 100';

  const dayMs = 24 * 60 * 60 * 1000;
  const moveTo = (time: number) => setHoverTime(Math.min(end, Math.max(start, start + Math.round((time - start) / dayMs) * dayMs)));
  const handlePointer = (e: React.PointerEvent) => {
    const box = plotRef.current!.getBoundingClientRect();
    moveTo(start + ((e.clientX - box.left) / box.width) * (end - start));
  };
  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    moveTo((hoverTime ?? end) + (e.key === 'ArrowLeft' ? -dayMs : dayMs));
  };
  const hoverPrice = hoverTime === null ? null : product.history.filter(([day]) => toTime(day) <= hoverTime).at(-1)![1];

  return (
    <div className="flex gap-3">
      <div className="relative w-16 h-48 shrink-0 text-xs text-zinc-400 text-right tabular-nums">
        {[...new Set([high, low])].map(price => (
          <span key={price} className="absolute right-0 -translate-y-1/2" style={{ top: `${y(price)}%` }}>{peso(price)}</span>
        ))}
      </div>
      <div className="flex-1 min-w-0">
        <div
          ref={plotRef}
          tabIndex={0}
          role="img"
          aria-label={`Price of ${product.name} from ${formatDay(start)} to ${formatDay(end)}: lowest ${peso(low)}, highest ${peso(high)}, now ${peso(product.pricePhp)}. Use the arrow keys to read each day.`}
          onPointerMove={handlePointer}
          onPointerDown={handlePointer}
          onPointerLeave={() => setHoverTime(null)}
          onKeyDown={handleKey}
          onBlur={() => setHoverTime(null)}
          className="relative h-48 border-b border-white/15 rounded-sm focus:outline-none focus-visible:ring-1 focus-visible:ring-primary-500"
        >
          {[...new Set([high, low])].map(price => (
            <div key={price} className="absolute inset-x-0 border-t border-white/10" style={{ top: `${y(price)}%` }} />
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
            <path d={path} fill="none" stroke="var(--theme-color)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
          {hoverTime !== null && hoverPrice !== null && (
            <>
              <div className="absolute inset-y-0 border-l border-white/40" style={{ left: `${x(hoverTime)}%` }} />
              <div
                className="absolute w-2.5 h-2.5 rounded-full -translate-x-1/2 -translate-y-1/2 bg-[var(--theme-color)] ring-2 ring-[var(--card-bg)]"
                style={{ left: `${x(hoverTime)}%`, top: `${y(hoverPrice)}%` }}
              />
              <div
                aria-live="polite"
                className="absolute top-0 z-10 px-2.5 py-1.5 rounded-lg bg-[var(--card-bg)] border border-white/20 text-xs whitespace-nowrap pointer-events-none"
                style={{ left: `${x(hoverTime)}%`, transform: x(hoverTime) > 50 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)' }}
              >
                <span className="block font-bold text-white tabular-nums">{peso(hoverPrice)}</span>
                <span className="block text-zinc-400">{formatDay(hoverTime)}</span>
              </div>
            </>
          )}
        </div>
        <div className="flex justify-between pt-2 text-xs text-zinc-400">
          <span>{formatDay(start)}</span>
          <span>{formatDay(end)}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * PriceHistoryGraph Component
 * Shows real store prices and how they changed since tracking began. Data is collected by
 * `scripts/update-prices.mjs`; nothing here is simulated.
 * 
 * @whereUsed
 * - `src/App.tsx` (rendered under the 'price' active tab)
 */
export default function PriceHistoryGraph() {
  const [data, setData] = useState<PriceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [category, setCategory] = useState<TrackedProduct['category'] | null>(null);
  const [productId, setProductId] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    setError(null);
    getPrices()
      .then(prices => { if (isCurrent) setData(prices); })
      .catch(err => {
        console.error('Failed to load prices:', err);
        if (isCurrent) setError('Live prices are not available right now. Please try again later.');
      });
    return () => { isCurrent = false; };
  }, [attempt]);

  const categories = (Object.keys(CATEGORY_LABELS) as TrackedProduct['category'][])
    .filter(id => data?.products.some(p => p.category === id));
  const activeCategory = category ?? categories[0];
  const products = data?.products.filter(p => p.category === activeCategory) ?? [];
  const product = products.find(p => p.id === productId) ?? products[0];

  return (
    <div className="bg-[var(--color-glass)] backdrop-blur-2xl p-6 sm:p-8 rounded-[32px] border border-[var(--color-glass-border)] shadow-2xl space-y-6">
      <div className="border-b border-white/10 pb-5">
        <h2 className="text-2xl font-extrabold text-white tracking-tight flex items-center gap-2">
          <TrendingDown className="w-5 h-5 text-primary-400" />
          Price History
        </h2>
        <p className="text-xs text-zinc-400 mt-1">
          {data
            ? `Real ${data.store} prices, last checked ${new Date(data.updatedAt).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}.`
            : 'Real store prices, tracked over time.'}
        </p>
      </div>

      {error ? (
        <div role="alert" className="py-10 text-center space-y-4">
          <p className="text-sm text-zinc-300">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt(n => n + 1)}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-white/10 hover:bg-white/20 text-white border border-white/15 transition cursor-pointer"
          >
            Try again
          </button>
        </div>
      ) : !product ? (
        <div className="py-10 flex items-center justify-center gap-2 text-sm text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading prices...
        </div>
      ) : (
        <ProductPrices
          product={product}
          isListed={product.lastSeen === data!.day}
          store={data!.store}
          filters={
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 text-xs text-zinc-400 font-bold">
                <span>Category</span>
                <select
                  value={activeCategory}
                  onChange={e => { setCategory(e.target.value as TrackedProduct['category']); setProductId(null); }}
                  className={SELECT_CLASS}
                >
                  {categories.map(id => (
                    <option key={id} value={id} className="bg-zinc-900 text-white">{CATEGORY_LABELS[id]}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs text-zinc-400 font-bold sm:col-span-2 min-w-0">
                <span>Product</span>
                <select value={product.id} onChange={e => setProductId(e.target.value)} className={SELECT_CLASS}>
                  {products.map(p => (
                    <option key={p.id} value={p.id} className="bg-zinc-900 text-white">{peso(p.pricePhp)} - {p.brand} {p.name}</option>
                  ))}
                </select>
              </label>
            </div>
          }
        />
      )}
    </div>
  );
}

interface ProductPricesProps {
  product: TrackedProduct;
  isListed: boolean;
  store: string;
  filters: React.ReactNode;
}

function ProductPrices({ product, isListed, store, filters }: ProductPricesProps) {
  const prices = product.history.map(([, price]) => price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const trackedSince = product.history[0][0];
  const hasTimeline = product.lastSeen > trackedSince;

  let summary = `No price change since ${formatDay(trackedSince)}.`;
  if (!hasTimeline) summary = 'Tracking just started. Price changes will show here from tomorrow.';
  else if (low !== high && product.pricePhp === low) summary = `This is the lowest price since ${formatDay(trackedSince)}.`;
  else if (low !== high) summary = `${peso(product.pricePhp - low)} above its lowest price since ${formatDay(trackedSince)}.`;

  return (
    <div className="space-y-6">
      {filters}

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <span className="text-xs text-zinc-400 font-bold">{product.brand}</span>
          <h3 className="font-bold text-white text-base leading-snug">{product.name}</h3>
          <span className="text-3xl font-extrabold text-white block mt-1">{peso(product.pricePhp)}</span>
          <p className="text-sm text-zinc-300 mt-1">{summary}</p>
          {!isListed && (
            <p className="text-xs text-amber-300 mt-1">Not found in the latest check. Last seen {formatDay(product.lastSeen)}.</p>
          )}
        </div>
        <a
          href={product.url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-white/10 hover:bg-white/20 text-white border border-white/15 transition"
        >
          View at {store}
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>

      {hasTimeline && (
        <div className="p-5 rounded-2xl bg-[var(--app-bg)]/30 border border-white/10 space-y-4">
          <PriceChart key={product.id} product={product} />
          <details className="text-xs text-zinc-300">
            <summary className="cursor-pointer font-bold text-zinc-400 hover:text-white">Show as table</summary>
            <table className="mt-3 w-full max-w-xs text-left tabular-nums">
              <thead>
                <tr className="text-zinc-400"><th className="py-1">Date</th><th className="py-1 text-right">New price</th></tr>
              </thead>
              <tbody>
                {[...product.history].reverse().map(([day, price]) => (
                  <tr key={day} className="border-t border-white/10">
                    <td className="py-1">{formatDay(day)}</td>
                    <td className="py-1 text-right">{peso(price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
    </div>
  );
}
