import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { atlasHookLink, type AtlasAppSurface } from "@/lib/atlas-links";
import { posthog } from "@/lib/posthog";
import { openWebLink } from "@/utils/openWebLink";
import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from "react-native";

type AtlasHookProps = {
  surface: AtlasAppSurface;
  meetName: string | null | undefined;
  style?: StyleProp<ViewStyle>;
};

export function AtlasHook({ surface, meetName, style }: AtlasHookProps) {
  const colors = useAppColors();
  if (!meetName) return null;

  const link = atlasHookLink(surface, meetName);
  const openAtlas = () => {
    posthog.capture("atlas_link_clicked", link.analytics);
    void openWebLink(link.url);
  };

  return (
    <Pressable
      testID={`atlas-hook-${surface}`}
      accessibilityRole="link"
      accessibilityLabel={`${link.lead} ${link.action}`}
      onPress={openAtlas}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, style]}
    >
      <ThemedText style={[styles.text, { color: colors.secondaryText }]}>
        {link.lead}{" "}
        <ThemedText style={[styles.text, { color: colors.link }]}>{link.action}</ThemedText>
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  pressed: {
    opacity: 0.6,
  },
  text: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
});
