import { isNetworkAvailable } from '@/lib/networkUtils';
import { prefetchMeetData } from '@/lib/database/meet-manager';
import { markMeetExplicitlyDownloaded } from '@/lib/database/meet-downloads-registry';

export type RefreshableDownload = {
  id: string;
  title: string;
  download: () => Promise<void>;
};

export type RefreshableMeet = {
  name: string;
  endDate?: string | null;
};

export type OfflineRefreshResult =
  | { status: 'offline' }
  | {
      status: 'done';
      refreshed: string[];
      failed: string[];
      connectionLost: boolean;
    };

export const REFRESH_FAILURES_LISTED = 5;

type RefreshStep = { title: string; run: () => Promise<void> };

export async function refreshOfflineDownloads(
  items: readonly RefreshableDownload[],
  meets: readonly RefreshableMeet[],
): Promise<OfflineRefreshResult> {
  if (!(await isNetworkAvailable())) {
    return { status: 'offline' };
  }

  const steps: RefreshStep[] = [
    ...items.map((item) => ({ title: item.title, run: item.download })),
    ...meets.map((meet) => ({
      title: meet.name,
      run: async () => {
        await prefetchMeetData(meet.name, { forceHistoryRefresh: true });
        await markMeetExplicitlyDownloaded(meet.name, true, {
          endDate: meet.endDate ?? undefined,
        });
      },
    })),
  ];

  const refreshed: string[] = [];
  const failed: string[] = [];
  let connectionLost = false;

  for (const [index, step] of steps.entries()) {
    try {
      await step.run();
      refreshed.push(step.title);
    } catch (error) {
      console.error('Offline refresh item failed; previous copy kept:', {
        item: step.title,
        error,
      });
      failed.push(step.title);
      if (!(await isNetworkAvailable())) {
        connectionLost = true;
        for (const skipped of steps.slice(index + 1)) {
          failed.push(skipped.title);
        }
        break;
      }
    }
  }

  return { status: 'done', refreshed, failed, connectionLost };
}

function listTitles(titles: readonly string[]): string {
  const shown = titles.slice(0, REFRESH_FAILURES_LISTED);
  const hidden = titles.length - shown.length;
  return hidden > 0 ? `${shown.join(', ')} and ${hidden} more` : shown.join(', ');
}

export function describeOfflineRefresh(result: OfflineRefreshResult): {
  title: string;
  message: string;
} {
  if (result.status === 'offline') {
    return {
      title: "You're Offline",
      message: 'Connect to the internet to refresh. Your downloaded data has been kept.',
    };
  }

  const { refreshed, failed, connectionLost } = result;
  if (failed.length === 0) {
    if (refreshed.length === 0) {
      return {
        title: 'Nothing to Refresh',
        message: "You haven't downloaded anything for offline use yet.",
      };
    }
    return { title: 'Refresh Complete', message: 'All downloaded data has been refreshed.' };
  }

  const lead = connectionLost ? 'The connection was lost. ' : '';
  const kept = `Couldn't refresh ${listTitles(failed)}. ${
    failed.length === 1 ? 'Your previous copy is' : 'Your previous copies are'
  } still on this device.`;
  if (refreshed.length === 0) {
    return {
      title: 'Refresh Failed',
      message: `${lead}${kept} Please check your connection and try again.`,
    };
  }
  return { title: 'Refresh Incomplete', message: `${lead}${kept}` };
}
