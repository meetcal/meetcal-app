import { useAppColors } from "@/hooks/useAppColors";
import { useEffect, useRef } from "react";
import {
  Animated,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from "react-native";

const PULSE_MIN = 0.4;
const PULSE_MAX = 0.9;
const PULSE_DURATION = 900;

export function useSkeletonPulse(): Animated.Value {
  const pulse = useRef(new Animated.Value(PULSE_MIN)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: PULSE_MAX,
          duration: PULSE_DURATION,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: PULSE_MIN,
          duration: PULSE_DURATION,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [pulse]);

  return pulse;
}

export type SkeletonBlockProps = {
  style?: StyleProp<ViewStyle>;
  color?: string;
  pulse: Animated.Value;
};

export function SkeletonBlock({ style, color, pulse }: SkeletonBlockProps) {
  const colors = useAppColors();

  return (
    <Animated.View
      style={[
        styles.block,
        { backgroundColor: color ?? colors.card, opacity: pulse },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: 6,
  },
});
