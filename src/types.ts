export type CategoryType = 'mouse' | 'keyboard' | 'headset' | 'mousepad' | 'mic' | 'monitor' | 'controller' | 'speakers';

export interface PurchaseLink {
  storeName: 'Shopee' | 'Lazada' | 'Datablitz' | 'EasyPC' | 'PC Express' | 'Dynaquest' | 'Bermor Zone' | 'Official Website';
  url: string;
}

export interface Review {
  id: string;
  user: string;
  rating: number;
  comment: string;
  date: string;
  tagline?: string;
}

export interface Accessory {
  id: string;
  name: string;
  brand: string;
  category: CategoryType;
  pricePhp: number;
  description: string;
  specs: string[];
  links: PurchaseLink[];
  rating: number;
  tier: 'budget' | 'midrange' | 'premium' | 'enthusiast';
  imageUrl?: string;
  isWireless: boolean;
  reviews?: Review[];
  communitySentiment?: string;
}

export interface BudgetTier {
  id: string;
  name: string;
  minPrice: number;
  maxPrice: number;
  description: string;
  tagline: string;
  colorClass: string;
  bgClass: string;
  borderClass: string;
}

export interface PlaystylePreset {
  id: string;
  name: string;
  description: string;
  icon: string;
  distribution: Record<CategoryType, number>; // percentages summing to 100
}

export interface SavedLoadout {
  id: string;
  name: string;
  budget: number;
  playstyle: string;
  accessories: Accessory[];
  createdAt: string;
  notes?: string;
}

export type UserRole = 'super_admin' | 'admin' | 'user';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  providerId: 'google.com' | 'password' | 'firebase';
  registeredAt: string;
  createdAtMs?: number;
  isVip?: boolean;
  vipTierName?: string;
  hasPermanentAdFree?: boolean;
  isTrialActive?: boolean;
  trialEndsAt?: string;
  vipExpiresAt?: string;

  // Role hierarchy
  role?: UserRole;

  // Moderation status
  isMuted?: boolean;
  mutedUntil?: string; // MM/DD/YYYY
  isSuspended?: boolean;
  suspendedUntil?: string; // MM/DD/YYYY
  isBanned?: boolean;
  banReason?: string;
  hasAcceptedRules?: boolean;
}

export interface Report {
  id: string;
  reporterUid: string;
  reporterName: string;
  reportedItemId: string; // The ID of the review/post
  reportedItemType: 'review' | 'post';
  reportedContent: string;
  reportedUser?: string; // The person who made the review/post
  reason: string;
  createdAt: string;
  status: 'pending' | 'reviewed' | 'dismissed';
}

export interface BugReport {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  description: string;
  status: 'open' | 'in-progress' | 'resolved';
  createdAt: number;
}

export interface AICustomPlannerRequest {
  budget: number;
  preferences: string;
  requiredCategories: CategoryType[];
  playstyle: string;
}

/** Fields the backend adds to every AI result. */
export interface AIResultPricing {
  /** Added up by the backend from the item prices */
  totalCostPhp: number;
  isOverBudget: boolean;
  /** When live store prices were last collected, or null if none were available */
  pricesUpdatedAt: string | null;
  /** The user's remaining AI requests for today */
  quota: { remaining: number; limit: number };
}

export interface AIItemPricing {
  pricePhp: number;
  /** True for a real store price, false for an AI estimate */
  isLivePrice: boolean;
  productLink?: { storeName: string; url: string };
}

export interface TrackedProduct {
  id: string;
  category: CategoryType | PCPartCategory;
  brand: string;
  name: string;
  pricePhp: number;
  url: string;
  firstSeen: string;
  lastSeen: string;
  /** One [YYYY-MM-DD, price] entry per price change, oldest first */
  history: [string, number][];
}

export interface PriceData {
  updatedAt: string;
  day: string;
  store: string;
  products: TrackedProduct[];
}

export interface AICustomPlannerResponse extends AIResultPricing {
  loadoutName: string;
  rationale: string;
  items: (AIItemPricing & {
    category: CategoryType;
    name: string;
    brand: string;
    description: string;
    storeSearchLinks: {
      storeName: string;
      url: string;
    }[];
  })[];
}

export type PCPartCategory = 'cpu' | 'motherboard' | 'gpu' | 'ram' | 'storage' | 'case' | 'psu' | 'cooler';

export interface AIPCBuildRequest {
  budget: number;
  preferences: string;
  resolution: string; // e.g. 1080p, 1440p, 4K
}

export interface AIPCBuildResponse extends AIResultPricing {
  buildName: string;
  rationale: string;
  estimatedFps1080p?: string;
  parts: (AIItemPricing & {
    category: PCPartCategory;
    name: string;
    brand: string;
    description: string;
    storeSearchLinks: {
      storeName: string;
      url: string;
    }[];
  })[];
}
