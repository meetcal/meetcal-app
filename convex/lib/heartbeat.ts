import { errorMessage } from './errors';

export const HEARTBEAT_TIMEOUT_MS = 10_000;

export async function pingHeartbeat(url: string | undefined, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!url) return false;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS) });
    if (response.ok) return true;
    console.error(`heartbeat ping failed with ${response.status}`);
  } catch (error) {
    console.error(`heartbeat ping failed: ${errorMessage(error)}`);
  }
  return false;
}
