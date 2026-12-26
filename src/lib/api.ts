import { auth } from './firebase';
import { PriceData } from '../types';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

/**
 * Loads current store prices and their history.
 * 
 * @throws {Error} With a user-readable message if prices are unavailable.
 * 
 * @whereUsed
 * - `src/components/PriceHistoryGraph.tsx`
 */
export async function getPrices(): Promise<PriceData> {
  const response = await fetch(`${API_BASE}/api/prices`);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'Live prices are not available right now.');
  }
  return data;
}

/**
 * Sends a signed-in user's request to a GearForge AI endpoint. The backend rejects requests
 * without a valid Firebase ID token.
 * 
 * @param path - Endpoint path (e.g. '/api/gemini/build-pc')
 * @param body - JSON request body
 * @throws {Error} With a user-readable message if the user is signed out or the request fails.
 * 
 * @whereUsed
 * - `src/components/CustomLoadoutPlanner.tsx`
 * - `src/components/PCBuilder.tsx`
 */
export async function postToAi<T>(path: string, body: unknown): Promise<T> {
  if (!auth.currentUser) {
    throw new Error('Please sign in again to use AI recommendations.');
  }
  const token = await auth.currentUser.getIdToken();

  const response = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'AI recommendations are unavailable right now.');
  }
  return data;
}
