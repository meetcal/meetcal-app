import Constants from "expo-constants";
import { Platform } from "react-native";

export type AnnouncementPlatform = "ios" | "android";

export interface VersionAnnouncement {
  version: string;
  title: string;
  message: string;
  features?: string[];
  platforms?: AnnouncementPlatform[];
}

const VERSION_ANNOUNCEMENTS: Record<string, Omit<VersionAnnouncement, 'version'>> = {
  '6.5.0': {
    title: 'What\'s New',
    message: 'MeetCal is now on Apple Watch!',
    features: [
      'Your saved sessions on your wrist, with a countdown to the next one',
      'The meet\'s schedule and each session\'s athletes',
      'A next session complication for your watch face',
    ],
    platforms: ['ios'],
  },
  '6.4.0': {
    title: 'What\'s New',
    message: 'We\'ve made some improvements to enhance your experience!',
    features: [
      'Better Siri integration',
      'Faster start list sorting and filtering',
      'Calendar events update when a meet\'s schedule changes',
      'Bug fixes and performance improvements',
    ],
  },
  '6.3.0': {
    title: 'What\'s New',
    message: 'Better results for athletes with the same name\n\nBug fixes and performance improvements',
  },
  '6.2.2': {
    title: 'What\'s New',
    message: 'Bug fixes and improvements.',
  },
  '6.1.0': {
    title: 'What\'s New',
    message: 'We\'ve made some improvements to enhance your experience!',
    features: [
      'PR badges on athlete meet results',
      'Start list best lifts enhancement',
      'Smoother animations and cleaner notifications throughout the app'
    ],
  },
};

export function getAnnouncementForVersion(
  version: string,
  platform: string = Platform.OS,
): Omit<VersionAnnouncement, 'version'> | null {
  const announcement = VERSION_ANNOUNCEMENTS[version];
  if (!announcement) return null;
  if (
    announcement.platforms &&
    !announcement.platforms.some((allowed) => allowed === platform)
  ) {
    return null;
  }
  return announcement;
}

export const VERSION_ANNOUNCEMENT_KEY = "@version_announcement_seen";
export const CURRENT_VERSION = Constants.expoConfig?.version || "6.1.0";

export function parseSeenVersions(stored: string | null | undefined): string[] {
  if (!stored) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((version): version is string => typeof version === "string");
}
