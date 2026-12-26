import { AlertTriangle, ExternalLink } from 'lucide-react';
import { AIItemPricing, AIResultPricing } from '../types';

/**
 * Explains where an AI result's prices come from, warns when it is over budget, and shows the
 * user's remaining AI requests.
 * 
 * @whereUsed
 * - `src/components/PCBuilder.tsx`
 * - `src/components/CustomLoadoutPlanner.tsx`
 */
export function AiPricingNotice({ result }: { result: AIResultPricing }) {
  return (
    <div className="space-y-2 text-xs text-zinc-400">
      {result.isOverBudget && (
        <p role="alert" className="flex items-start gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 text-amber-200 font-semibold">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          This setup costs more than your budget at current prices. Try a higher budget or fewer parts.
        </p>
      )}
      <p>
        {result.pricesUpdatedAt
          ? `Live prices checked ${new Date(result.pricesUpdatedAt).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}. Items marked "AI estimate" have no live price, so check the store before buying.`
          : 'Live prices are not available right now. All prices are AI estimates and may be far off, so check the store before buying.'}
      </p>
      <p>AI requests left today: {result.quota.remaining} of {result.quota.limit}</p>
    </div>
  );
}

/** Says whether an item's price is a real store price or an AI estimate. */
export function PriceLabel({ item }: { item: AIItemPricing }) {
  return (
    <span className={`text-[10px] font-bold uppercase tracking-widest font-mono block ${item.isLivePrice ? 'text-emerald-400' : 'text-zinc-400'}`}>
      {item.isLivePrice ? 'Live price' : 'AI estimate'}
    </span>
  );
}

/** Links to the exact product page for items with a live price. */
export function ProductLink({ item }: { item: AIItemPricing }) {
  if (!item.productLink) return null;
  return (
    <a
      href={item.productLink.url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-center gap-1 border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 transition py-2 px-3 rounded-xl text-xxs font-bold uppercase tracking-wider"
    >
      {item.productLink.storeName}
      <ExternalLink className="w-2.5 h-2.5" />
    </a>
  );
}
