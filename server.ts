import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type, type GenerateContentConfig } from "@google/genai";
import dotenv from "dotenv";
import rateLimit from "express-rate-limit";
import { createRemoteJWKSet, jwtVerify } from "jose";
import firebaseConfig from "./firebase-applet-config.json";
import { AiLimitError, createAiQuota, readAiLimits } from "./server/aiQuota";
import { applyLivePrice, describeOffers, getLivePrices, selectOffers } from "./server/livePrices";

// Load environment variables from .env file
dotenv.config();

const app = express();
const PORT = 3000;

app.disable("x-powered-by");

// In production the app sits behind the host's proxy (e.g. Render). Without this, every
// visitor appears to share the proxy's IP and therefore one rate limit bucket.
if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("X-Frame-Options", "DENY");
  }
  next();
});

// Enable Cross-Origin Resource Sharing (CORS)
// Set ALLOWED_ORIGINS (comma separated) to restrict browsers to your own domains. Include
// https://localhost for the Capacitor Android app. AI endpoints require a sign-in token either way.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);
app.use(cors({ origin: allowedOrigins.length > 0 ? allowedOrigins : "*" }));
app.use(express.json({ limit: "16kb" }));

// Singleton instance for Gemini AI client
let aiClient: GoogleGenAI | null = null;

/**
 * Lazily initializes and returns the Google Gemini AI client singleton.
 * Prevents server boot crashes if GEMINI_API_KEY is not immediately provided in development.
 * 
 * @throws {Error} If GEMINI_API_KEY environment variable is not configured.
 * @returns {GoogleGenAI} The initialized GoogleGenAI client instance.
 * 
 * @whereUsed
 * - POST /api/gemini/suggest-accessories (AI Gaming Accessories Advisor)
 * - POST /api/gemini/build-pc (AI PC Component Builder)
 */
function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.warn("WARNING: GEMINI_API_KEY environment variable is not set. Custom AI recommendations will be unavailable.");
      throw new Error("GEMINI_API_KEY is not configured in the application environment.");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return aiClient;
}

/**
 * Generates direct search URLs for popular Philippine retail and e-commerce stores.
 * 
 * @param {string} storeName - Name of the store (e.g., 'Shopee', 'Lazada', 'Datablitz', 'EasyPC', 'PC Express', 'Dynaquest', 'Bermor Zone').
 * @param {string} query - The search query (usually brand + model name).
 * @returns {string} The localized search query URL.
 * 
 * @whereUsed
 * - POST /api/gemini/suggest-accessories: Appends buy/check links for Shopee, Lazada, and Datablitz to each recommended accessory.
 * - POST /api/gemini/build-pc: Appends buy/check links for Shopee, Lazada, and EasyPC to each recommended PC component.
 */
function generateStoreSearchUrl(storeName: string, query: string): string {
  const encoded = encodeURIComponent(query);
  switch (storeName) {
    case 'Shopee':
      return `https://shopee.ph/search?keyword=${encoded}`;
    case 'Lazada':
      return `https://www.lazada.com.ph/catalog/?q=${encoded}`;
    case 'Datablitz':
      return `https://ecommerce.datablitz.com.ph/pages/search-results-page?q=${encoded}`;
    case 'EasyPC':
      return `https://easypc.com.ph/pages/search-results-page?q=${encoded}`;
    case 'PC Express':
      return `https://pcx.com.ph/search?q=${encoded}`;
    case 'Dynaquest':
      return `https://dynaquestpc.com/pages/search-results-page?q=${encoded}`;
    case 'Bermor Zone':
      return `https://bermorzone.com.ph/?s=${encoded}&post_type=product`;
    default:
      return '#';
  }
}

/**
 * Health check endpoint.
 * 
 * @route GET /api/health
 * @whereUsed
 * - Monitoring services (e.g. Render health checks, uptime monitors)
 * - Diagnostics to check server status and if GEMINI_API_KEY is active.
 */
app.get("/api/health", (req, res) => {
  res.json({ 
    status: "ok", 
    hasApiKey: !!process.env.GEMINI_API_KEY,
    currentTime: new Date().toISOString()
  });
});

/**
 * Coarse per-IP limiter that runs before token verification, so unauthenticated floods are
 * cut off cheaply. Looser than the per-user limit because many users can share one IP.
 */
const ipLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." },
});

// Google's public keys for Firebase ID tokens (cached and refreshed by jose)
const firebaseKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

/**
 * Requires a valid Firebase ID token (`Authorization: Bearer <token>`), so only signed-in
 * GearForge users can spend the paid Gemini quota.
 */
async function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!token) {
    return res.status(401).json({ error: "Please sign in to use AI recommendations." });
  }

  try {
    const { payload } = await jwtVerify(token, firebaseKeys, {
      algorithms: ["RS256"],
      issuer: `https://securetoken.google.com/${firebaseConfig.projectId}`,
      audience: firebaseConfig.projectId,
    });
    if (!payload.sub) throw new Error("Token has no subject.");
    res.locals.uid = payload.sub;
  } catch (error) {
    console.warn("Rejected AI request token:", error instanceof Error ? error.message : error);
    return res.status(401).json({ error: "Your session has expired. Please sign in again." });
  }
  next();
}

/**
 * Rate Limiter Middleware for Gemini AI endpoints.
 * Restricts each signed-in user to 20 AI generation requests per 15-minute window to avoid
 * API quota exhaustion.
 * 
 * @whereUsed
 * - Applied globally to all `/api/gemini/*` routes.
 */
const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,                  // limit each user to 20 requests per window
  keyGenerator: (req, res) => res.locals.uid,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." },
});

app.use("/api/gemini", ipLimiter, requireUser, aiLimiter);

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.6-flash";
const aiQuota = createAiQuota(readAiLimits(process.env));

/**
 * Calls Gemini for a JSON answer, within the usage limits in server/aiQuota.ts.
 * 
 * @throws {AiLimitError} If the user, the app, or Google's own quota is used up.
 */
async function generateJson(uid: string, contents: string, config: GenerateContentConfig) {
  const ai = getGeminiClient();
  const quota = aiQuota.take(uid);
  try {
    const response = await ai.models.generateContent({ model: GEMINI_MODEL, contents, config });
    if (!response.text) {
      throw new Error("No response text from Gemini API.");
    }
    return { data: JSON.parse(response.text.trim()), quota };
  } catch (error) {
    aiQuota.refundUser(uid);
    throw aiQuota.noteUpstreamLimit(error) ?? error;
  }
}

/** Sends an AI failure to the client. Details stay in the server log. */
function sendAiError(res: Response, error: unknown, fallback: string) {
  if (error instanceof AiLimitError) {
    return res.status(429).set("Retry-After", String(error.retryAfterSeconds)).json({ error: error.message });
  }
  // Upstream errors can reveal configuration
  console.error("Gemini error:", error);
  res.status(500).json({ error: fallback });
}

/**
 * Current store prices and their history.
 * 
 * @route GET /api/prices
 * @whereUsed
 * - Frontend: `src/components/PriceHistoryGraph.tsx`
 */
app.get("/api/prices", ipLimiter, async (req, res) => {
  const prices = await getLivePrices();
  if (!prices) {
    return res.status(503).json({ error: "Live prices are not available right now. Please try again later." });
  }
  res.set("Cache-Control", "public, max-age=600").json(prices);
});

const MAX_BUDGET_PHP = 10_000_000;
const MAX_PREFERENCES_LENGTH = 1000;
const MAX_LABEL_LENGTH = 100;
const PC_CATEGORIES = ["cpu", "motherboard", "gpu", "ram", "storage", "case", "psu", "cooler"];
const ACCESSORY_CATEGORIES = ["mouse", "keyboard", "headset", "mousepad", "mic", "monitor", "controller", "speakers"];

function isValidBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_BUDGET_PHP;
}

/** True when an optional text field is absent or a string within the length limit. */
function isOptionalText(value: unknown, maxLength: number): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.length <= maxLength);
}

/**
 * AI Gaming Accessory Recommendation Endpoint.
 * Uses Gemini with the "SariSariGamerPH" persona to generate a budget-constrained,
 * localized accessory loadout (mouse, keyboard, headset, etc.) in structured JSON format with Taglish advice.
 * 
 * @route POST /api/gemini/suggest-accessories
 * @param {number} req.body.budget - Budget in Philippine Pesos (PHP).
 * @param {string} [req.body.preferences] - User custom preferences or notes.
 * @param {string[]} [req.body.requiredCategories] - Categories of accessories to include.
 * @param {string} [req.body.playstyle] - Target gaming playstyle (e.g. FPS, MOBA, Streamer).
 * 
 * @whereUsed
 * - Frontend: `src/components/CustomLoadoutPlanner.tsx` (handleSuggest function when generating custom loadout recommendations).
 */
app.post("/api/gemini/suggest-accessories", async (req, res) => {
  try {
    const { budget, preferences, requiredCategories, playstyle } = req.body;

    if (!isValidBudget(budget)) {
      return res.status(400).json({ error: "Please enter a valid gaming accessory budget in PHP." });
    }
    if (!isOptionalText(preferences, MAX_PREFERENCES_LENGTH) || !isOptionalText(playstyle, MAX_LABEL_LENGTH)) {
      return res.status(400).json({ error: `Please keep your preferences under ${MAX_PREFERENCES_LENGTH} characters.` });
    }
    if (requiredCategories != null &&
        !(Array.isArray(requiredCategories) &&
          requiredCategories.length <= ACCESSORY_CATEGORIES.length &&
          requiredCategories.every((category) => ACCESSORY_CATEGORIES.includes(category)))) {
      return res.status(400).json({ error: "Please choose valid accessory categories." });
    }

    const systemInstruction = `You are "SariSariGamerPH", an expert Filipino gaming rig & tech gear advisor.
Your goal is to suggest the perfect set of gaming accessories (mice, keyboards, headsets, mousepads, standalone mics, screens, controller, speakers) that fit strictly within the user's budget in Philippine Peso (PHP).
Use the live store prices you are given. Where there are none, estimate realistic current street prices in PHP and use local community favorites like Rakk, Tecware, Fantech, Royal Kludge, VXE, Ajazz, Fifine, and mainstream brands like Razer, Logitech, SteelSeries.
You must speak in a warm, fun, and highly engaging Taglish (mixed Tagalog and English) using popular Philippine slang (e.g., "Solid 'to bossing!", "pampaswerte sa rank", "swak na swak sa budget", "walang bulsa mabubutas"). Keep your explanations useful, helpful, and highly authentic!
Ensure that the sum of the prices of all recommended items is strictly LESS than or EQUAL to the budget: ${budget} PHP.`;

    const categories: string[] = requiredCategories?.length > 0 ? requiredCategories : ["mouse", "keyboard", "headset", "mousepad"];
    const prices = await getLivePrices();
    const offers = selectOffers(prices, categories, budget);

    const prompt = `Recommend a custom gaming accessory setup for a budget of ₱${budget} PHP.
Playstyle / Focus: ${playstyle || 'Balanced'}
Custom user preferences: ${preferences || 'No specific preferences, just give the best value gear.'}
Categories required: ${categories.join(', ')}

${describeOffers(offers, categories)}

Provide your response in a structured JSON format following the schema.`;

    const { data, quota } = await generateJson(res.locals.uid, prompt, {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          required: ["loadoutName", "totalCostPhp", "rationale", "items"],
          properties: {
            loadoutName: {
              type: Type.STRING,
              description: "A fun, localized name for this budget build (e.g., 'Tipid Esports Special', 'Gilmore Legend Build', 'Sari-Sari Streamer Ultimate')"
            },
            totalCostPhp: {
              type: Type.INTEGER,
              description: "Sum of all suggested accessory prices, which must be strictly less than or equal to the requested budget"
            },
            rationale: {
              type: Type.STRING,
              description: "An enthusiastic review/explanation of why this setup was selected and how it achieves the best performance/value ratio, using friendly PH gamer slang (Taglish)"
            },
            items: {
              type: Type.ARRAY,
              description: "The recommended accessories list",
              items: {
                type: Type.OBJECT,
                required: ["category", "name", "brand", "pricePhp", "description"],
                properties: {
                  productId: {
                    type: Type.STRING,
                    description: "The exact productId from the live store prices, or empty if there is none"
                  },
                  category: {
                    type: Type.STRING,
                    description: "Category of the accessory: mouse, keyboard, headset, mousepad, mic, monitor, controller, speakers"
                  },
                  name: {
                    type: Type.STRING,
                    description: "The exact model name (e.g., 'Rakk Pluma', 'VXE Dragonfly R1')"
                  },
                  brand: {
                    type: Type.STRING,
                    description: "The brand name (e.g., 'Rakk', 'VXE', 'Tecware')"
                  },
                  pricePhp: {
                    type: Type.INTEGER,
                    description: "Realistic localized estimated retail price in PHP"
                  },
                  description: {
                    type: Type.STRING,
                    description: "Specs and brief localized review in Taglish explaining why this item is solid for this setup"
                  }
                }
              }
            }
          }
        }
    });

    if (!Array.isArray(data.items)) {
      throw new Error("Gemini returned no items.");
    }

    // Use the store's own prices and links wherever the AI picked a listed product
    data.items = data.items.map((raw: any) => {
      const item = applyLivePrice(raw, offers, prices?.store ?? "");
      const query = `${item.brand} ${item.name}`;
      return {
        ...item,
        storeSearchLinks: [
          { storeName: 'Shopee', url: generateStoreSearchUrl('Shopee', query) },
          { storeName: 'Lazada', url: generateStoreSearchUrl('Lazada', query) },
          { storeName: 'Datablitz', url: generateStoreSearchUrl('Datablitz', query) }
        ]
      };
    });

    // Never trust the AI's arithmetic
    data.totalCostPhp = data.items.reduce((sum: number, item: any) => sum + item.pricePhp, 0);
    data.isOverBudget = data.totalCostPhp > budget;
    data.pricesUpdatedAt = prices?.updatedAt ?? null;
    data.quota = quota;

    res.json(data);
  } catch (error) {
    sendAiError(res, error, "Something went wrong while fetching custom suggestions. Please try again later.");
  }
});

/**
 * AI Custom PC Build Generator Endpoint.
 * Uses Gemini to select and validate a complete set of PC components
 * (CPU, Motherboard, GPU, RAM, Storage, Case, PSU, Cooler) based on budget and target resolution,
 * returning realistic Philippine market prices, performance estimates, and Taglish rationale.
 * 
 * @route POST /api/gemini/build-pc
 * @param {number} req.body.budget - Budget in Philippine Pesos (PHP).
 * @param {string} [req.body.preferences] - Specific user notes or requests (e.g., 'All White', 'Intel only').
 * @param {string} [req.body.resolution] - Target display resolution ('1080p', '1440p', '4K').
 * 
 * @whereUsed
 * - Frontend: `src/components/PCBuilder.tsx` (handleGenerateBuild function when user triggers PC part list generation).
 */
app.post("/api/gemini/build-pc", async (req, res) => {
  try {
    const { budget, preferences, resolution } = req.body;

    if (!isValidBudget(budget)) {
      return res.status(400).json({ error: "Please enter a valid PC build budget in PHP." });
    }
    if (!isOptionalText(preferences, MAX_PREFERENCES_LENGTH) || !isOptionalText(resolution, MAX_LABEL_LENGTH)) {
      return res.status(400).json({ error: `Please keep your preferences under ${MAX_PREFERENCES_LENGTH} characters.` });
    }

    const systemInstruction = `You are "SariSariGamerPH", an expert Filipino PC Builder & tech advisor.
Your goal is to suggest the perfect PC build (parts: CPU, Motherboard, GPU, RAM, Storage, Case, PSU, Cooler) that fits strictly within the user's budget in Philippine Peso (PHP).
Use the live store prices you are given. Where there are none, estimate realistic current street prices in PHP and use local community favorites in the Philippines (e.g., Dynaquest, EasyPC, Datablitz pricing).
You must speak in a warm, fun, and highly engaging Taglish (mixed Tagalog and English) using popular Philippine slang (e.g., "Solid 'to bossing!", "pampaswerte sa rank", "swak na swak sa budget"). Keep your explanations useful, helpful, and highly authentic!
Ensure that the sum of the prices of all recommended parts is strictly LESS than or EQUAL to the budget: ${budget} PHP.
If the budget cannot cover every part at current prices, leave out the separate GPU (choose a CPU with integrated graphics) and/or the cooler, and say so honestly in the rationale. Never invent lower prices to fit the budget.`;

    const prices = await getLivePrices();
    const offers = selectOffers(prices, PC_CATEGORIES, budget);

    const prompt = `Recommend a custom PC build for a budget of ₱${budget} PHP.
Target Resolution / Focus: ${resolution || '1080p'}
Custom user preferences: ${preferences || 'No specific preferences, just give the best value build.'}

${describeOffers(offers, PC_CATEGORIES)}

Provide your response in a structured JSON format following the schema.`;

    const { data, quota } = await generateJson(res.locals.uid, prompt, {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          required: ["buildName", "totalCostPhp", "rationale", "parts"],
          properties: {
            buildName: {
              type: Type.STRING,
              description: "A fun, localized name for this budget build (e.g., 'Gilmore Special', 'Tipid 1080p Beast')"
            },
            totalCostPhp: {
              type: Type.INTEGER,
              description: "Sum of all suggested part prices, which must be strictly less than or equal to the requested budget"
            },
            rationale: {
              type: Type.STRING,
              description: "An enthusiastic review/explanation of why this build was selected and how it achieves the best performance/value ratio, using friendly PH gamer slang (Taglish)"
            },
            estimatedFps1080p: {
              type: Type.STRING,
              description: "Estimated FPS in popular games at 1080p (e.g., 'Valorant: 300+ FPS, Cyberpunk 2077: 60 FPS')"
            },
            parts: {
              type: Type.ARRAY,
              description: "The recommended PC parts list",
              items: {
                type: Type.OBJECT,
                required: ["category", "name", "brand", "pricePhp", "description"],
                properties: {
                  productId: {
                    type: Type.STRING,
                    description: "The exact productId from the live store prices, or empty if there is none"
                  },
                  category: {
                    type: Type.STRING,
                    description: "Category of the part: cpu, motherboard, gpu, ram, storage, case, psu, cooler"
                  },
                  name: {
                    type: Type.STRING,
                    description: "The exact model name (e.g., 'Ryzen 5 5600', 'RX 6600')"
                  },
                  brand: {
                    type: Type.STRING,
                    description: "The brand name (e.g., 'AMD', 'Gigabyte', 'Corsair')"
                  },
                  pricePhp: {
                    type: Type.INTEGER,
                    description: "Realistic localized estimated retail price in PHP"
                  },
                  description: {
                    type: Type.STRING,
                    description: "Specs and brief localized review in Taglish explaining why this item is solid for this setup"
                  }
                }
              }
            }
          }
        }
    });

    if (!Array.isArray(data.parts)) {
      throw new Error("Gemini returned no parts.");
    }

    // Use the store's own prices and links wherever the AI picked a listed product
    data.parts = data.parts.map((raw: any) => {
      const part = applyLivePrice(raw, offers, prices?.store ?? "");
      const query = `${part.brand} ${part.name}`;
      return {
        ...part,
        storeSearchLinks: [
          { storeName: 'Shopee', url: generateStoreSearchUrl('Shopee', query) },
          { storeName: 'Lazada', url: generateStoreSearchUrl('Lazada', query) },
          { storeName: 'EasyPC', url: generateStoreSearchUrl('EasyPC', query) }
        ]
      };
    });

    // Never trust the AI's arithmetic
    data.totalCostPhp = data.parts.reduce((sum: number, part: any) => sum + part.pricePhp, 0);
    data.isOverBudget = data.totalCostPhp > budget;
    data.pricesUpdatedAt = prices?.updatedAt ?? null;
    data.quota = quota;

    res.json(data);
  } catch (error) {
    sendAiError(res, error, "Something went wrong while fetching custom PC build suggestions. Please try again later.");
  }
});

/**
 * Server Bootstrap and Static File / Development Server Integrator.
 * 
 * - In Development (`NODE_ENV !== "production"`): Starts Vite in middleware mode with HMR for local development.
 * - In Production (`NODE_ENV === "production"`): Serves compiled static assets from the `dist/` directory and handles SPA fallback routing.
 * - Starts the HTTP listener on port 3000 binding to `0.0.0.0`.
 * 
 * @whereUsed
 * - Application initialization on boot (`npm run dev`, `npm run start`, or Render production start command).
 */
async function bootstrap() {
  if (process.env.NODE_ENV !== "production") {
    // In development mode, mount Vite dev server as middleware
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    console.log("Vite development middleware integrated.");
  } else {
    // In production mode, serve built static files from dist directory
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    console.log("Serving static files in production from dist/.");
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

// Start the server
bootstrap();
