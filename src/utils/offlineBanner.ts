const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function offlineBannerText(lastSyncedAt: number | null, now: number): string {
  if (!lastSyncedAt || lastSyncedAt <= 0) return "Offline Mode";
  const age = Math.max(0, now - lastSyncedAt);
  const days = Math.floor(age / DAY_MS);
  const hours = Math.floor((age % DAY_MS) / HOUR_MS);
  const since = days > 0 ? `${days}d ago` : hours > 0 ? `${hours}h ago` : "recently";
  return `Offline Mode • Meet data synced ${since}`;
}
