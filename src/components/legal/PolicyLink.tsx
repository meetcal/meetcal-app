import { Text } from "react-native";

import { useAppColors } from "@/hooks/useAppColors";
import { PRIVACY_URL, TERMS_URL } from "@/lib/legal-links";
import { openWebLink } from "@/utils/openWebLink";

const POLICIES = {
  terms: { title: "MeetCal Terms of Use", url: TERMS_URL },
  privacy: { title: "MeetCal Privacy Policy", url: PRIVACY_URL },
};

export function PolicyLink({ policy }: { policy: keyof typeof POLICIES }) {
  const colors = useAppColors();
  const { title, url } = POLICIES[policy];
  return (
    <Text accessibilityRole="link" style={{ color: colors.link }} onPress={() => openWebLink(url)}>
      {title}
    </Text>
  );
}
