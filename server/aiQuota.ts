/**
 * Hard limits on Gemini usage, so the app stays inside the free tier (or a chosen budget).
 *
 * Google sets free-tier limits per project and changes them over time; the current numbers are at
 * https://aistudio.google.com/rate-limit. The defaults are deliberately low. Set
 * AI_REQUESTS_PER_MINUTE, AI_REQUESTS_PER_DAY and AI_REQUESTS_PER_USER_PER_DAY to match yours.
 *
 * Counts live in memory and restart with the server. Google's own limit still applies then, and
 * noteUpstreamLimit() pauses all requests as soon as Google reports it.
 */
const TIER_DEFAULTS = {
  free: { perMinute: 5, perDay: 20, perUserPerDay: 3 },
  paid: { perMinute: 60, perDay: 500, perUserPerDay: 20 },
};

const MINUTE_MS = 60 * 1000;

export interface AiLimits {
  perMinute: number;
  perDay: number;
  perUserPerDay: number;
}

export class AiLimitError extends Error {
  constructor(message: string, public retryAfterSeconds: number) {
    super(message);
  }
}

export function readAiLimits(env: Record<string, string | undefined>): AiLimits {
  // Anything other than an explicit "paid" gets the free limits
  const defaults = env.AI_TIER === "paid" ? TIER_DEFAULTS.paid : TIER_DEFAULTS.free;
  const read = (name: string, fallback: number) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (/^\d+$/.test(raw)) return Number(raw);
    console.warn(`${name} must be a whole number. Using ${fallback}.`);
    return fallback;
  };
  return {
    perMinute: read("AI_REQUESTS_PER_MINUTE", defaults.perMinute),
    perDay: read("AI_REQUESTS_PER_DAY", defaults.perDay),
    perUserPerDay: read("AI_REQUESTS_PER_USER_PER_DAY", defaults.perUserPerDay),
  };
}

/** Google resets daily quotas at midnight Pacific time. */
function pacificClock(now: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(now).map((part) => [part.type, part.value])
  );
  const elapsed = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  return { day: `${parts.year}-${parts.month}-${parts.day}`, secondsToReset: 86400 - elapsed };
}

export function createAiQuota(limits: AiLimits, clock: () => number = Date.now) {
  let day = "";
  let usedToday = 0;
  let usedByUser = new Map<string, number>();
  let recent: number[] = [];
  let pausedUntil = 0;

  const dailyMessage = "GearForge has used all of its AI requests for today. Please try again tomorrow.";
  const busyMessage = "The AI is busy right now. Please try again in a minute.";

  return {
    /** Counts one request, or throws AiLimitError if any limit is reached. Call right before Gemini. */
    take(uid: string) {
      const now = clock();
      const pacific = pacificClock(now);
      if (pacific.day !== day) {
        day = pacific.day;
        usedToday = 0;
        usedByUser = new Map();
      }
      recent = recent.filter((time) => now - time < MINUTE_MS);

      const usedByMe = usedByUser.get(uid) ?? 0;
      if (usedByMe >= limits.perUserPerDay) {
        throw new AiLimitError(`You have used all ${limits.perUserPerDay} of your AI requests for today. Please try again tomorrow.`, pacific.secondsToReset);
      }
      if (usedToday >= limits.perDay) throw new AiLimitError(dailyMessage, pacific.secondsToReset);
      if (now < pausedUntil) {
        const seconds = Math.ceil((pausedUntil - now) / 1000);
        throw new AiLimitError(seconds > 3600 ? dailyMessage : busyMessage, seconds);
      }
      if (recent.length >= limits.perMinute) {
        throw new AiLimitError(busyMessage, recent.length > 0 ? Math.ceil((recent[0] + MINUTE_MS - now) / 1000) : 60);
      }

      recent.push(now);
      usedToday += 1;
      usedByUser.set(uid, usedByMe + 1);
      return { remaining: limits.perUserPerDay - usedByMe - 1, limit: limits.perUserPerDay };
    },

    /** Gives a user their request back when it failed. It still counts toward the app's totals. */
    refundUser(uid: string) {
      const used = usedByUser.get(uid) ?? 0;
      if (used > 0) usedByUser.set(uid, used - 1);
    },

    /** If Google reports its own limit (HTTP 429), pauses all requests until it resets. */
    noteUpstreamLimit(error: any): AiLimitError | null {
      if (error?.status !== 429) return null;
      const now = clock();
      const text = String(error.message);
      const isDaily = /per_?day/i.test(text);
      const retryDelay = Number(text.match(/"?retryDelay"?\s*:\s*"(\d+)/)?.[1]) || 60;
      const seconds = isDaily ? pacificClock(now).secondsToReset : Math.min(retryDelay, 3600);
      pausedUntil = Math.max(pausedUntil, now + seconds * 1000);
      return new AiLimitError(isDaily ? dailyMessage : busyMessage, seconds);
    },
  };
}
