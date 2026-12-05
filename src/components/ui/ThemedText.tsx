import { useAppColors } from "@/hooks/useAppColors";
import { StyleSheet, Text, type TextProps } from "react-native";

export type ThemedTextProps = TextProps;

export function ThemedText({ style, ...rest }: ThemedTextProps) {
  const colors = useAppColors();

  return (
    <Text style={[{ color: colors.text }, styles.default, style]} {...rest} />
  );
}

const styles = StyleSheet.create({
  default: {
    fontSize: 16,
    lineHeight: 24,
  },
});
