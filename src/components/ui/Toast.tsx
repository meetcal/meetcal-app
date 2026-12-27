import { IconSymbol } from "@/components/ui/IconSymbol";
import type { AppIconName } from "@/components/ui/ionicon-for-sf-symbol";
import { Radius, Shadows, Spacing, Type } from "@/constants/Layout";
import { useAppColors } from "@/hooks/useAppColors";
import { attempting } from "@/lib/effects";
import { errorNotification, successNotification } from "@/lib/haptics";
import * as Effect from "effect/Effect";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Palette } from "@/constants/Palette";
import {
  registerToastHandler,
  toastDurationMs,
  type ToastDelivery,
  type ToastOptions,
  type ToastType,
} from "@/lib/toast";

interface ToastData extends ToastOptions {
  id: number;
  alreadyAnnounced: boolean;
}

const HIDDEN_OFFSET = -200;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <ToastHost />
    </>
  );
}

function getToastVisual(
  type: ToastType,
  colors: ReturnType<typeof useAppColors>,
): { backgroundColor: string; icon: AppIconName } {
  switch (type) {
    case "success":
      return { backgroundColor: colors.success, icon: "checkmark.circle.fill" };
    case "error":
      return { backgroundColor: colors.danger, icon: "xmark.circle.fill" };
    case "info":
    default:
      return { backgroundColor: colors.link, icon: "info.circle.fill" };
  }
}

function useScreenReaderEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    const reading = Effect.runFork(
      attempting(() => AccessibilityInfo.isScreenReaderEnabled()).pipe(Effect.map(setEnabled), Effect.ignore),
    );
    const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", setEnabled);
    return () => {
      reading.interruptUnsafe();
      subscription.remove();
    };
  }, []);
  return enabled;
}

export function ToastHost() {
  const insets = useSafeAreaInsets();
  const colors = useAppColors();
  const [toast, setToast] = useState<ToastData | null>(null);
  const isScreenReaderEnabled = useScreenReaderEnabled();
  const visibleToastRef = useRef<ToastData | null>(null);
  const announcedIdRef = useRef(0);
  const translateY = useSharedValue(HIDDEN_OFFSET);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownAtRef = useRef(0);
  const idRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearToast = useCallback(() => {
    visibleToastRef.current = null;
    setToast(null);
  }, []);

  const dismiss = useCallback(() => {
    clearTimer();
    visibleToastRef.current = null;
    translateY.value = withTiming(HIDDEN_OFFSET, { duration: 250 }, (finished) => {
      if (finished) {
        runOnJS(clearToast)();
      }
    });
  }, [clearTimer, clearToast, translateY]);

  const show = useCallback(
    (options: ToastOptions, delivery?: ToastDelivery) => {
      idRef.current += 1;
      const next = {
        ...options,
        id: idRef.current,
        alreadyAnnounced: delivery?.alreadyAnnounced ?? false,
      };
      visibleToastRef.current = next;
      setToast(next);
    },
    [],
  );

  const takeShown = useCallback(() => {
    const visible = visibleToastRef.current;
    if (!visible) return null;
    clearTimer();
    clearToast();
    translateY.value = HIDDEN_OFFSET;
    return {
      options: { type: visible.type, message: visible.message, duration: visible.duration },
      alreadyAnnounced: visible.alreadyAnnounced || announcedIdRef.current === visible.id,
    };
  }, [clearTimer, clearToast, translateY]);

  useEffect(() => registerToastHandler(show, takeShown), [show, takeShown]);

  useEffect(() => {
    if (!toast || visibleToastRef.current?.id !== toast.id) return;

    announcedIdRef.current = toast.id;
    if (!toast.alreadyAnnounced) {
      if (toast.type === "success") {
        successNotification();
      } else if (toast.type === "error") {
        errorNotification();
      }
      if (Platform.OS === "ios") {
        AccessibilityInfo.announceForAccessibility(toast.message);
      }
    }

    shownAtRef.current = Date.now();
    translateY.value = withTiming(0, {
      duration: 300,
      easing: Easing.out(Easing.cubic),
    });
    // oxlint-disable-next-line react/exhaustive-deps -- animates in only when a new toast replaces the shown one
  }, [toast?.id]);

  useEffect(() => {
    if (!toast) return;
    const elapsed = Date.now() - shownAtRef.current;
    clearTimer();
    timerRef.current = setTimeout(
      dismiss,
      Math.max(0, toastDurationMs(toast, isScreenReaderEnabled) - elapsed),
    );
    return clearTimer;
    // oxlint-disable-next-line react/exhaustive-deps -- reschedules only for a new toast or a change in the screen reader
  }, [toast?.id, isScreenReaderEnabled]);

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, gesture) =>
        gesture.dy < -4 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderMove: (_evt, gesture) => {
        if (gesture.dy < 0) {
          translateY.value = gesture.dy;
        }
      },
      onPanResponderRelease: (_evt, gesture) => {
        if (gesture.dy < -20) {
          dismiss();
        } else {
          translateY.value = withTiming(0, {
            duration: 200,
            easing: Easing.out(Easing.cubic),
          });
        }
      },
    }),
  ).current;

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  if (!toast) return null;

  const visual = getToastVisual(toast.type, colors);

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        {
          paddingTop: insets.top + Spacing.xs,
          left: insets.left,
          right: insets.right,
        },
        animatedStyle,
      ]}
    >
      <Pressable
        {...panResponder.panHandlers}
        onPress={dismiss}
        accessibilityRole="alert"
        accessibilityLabel={toast.message}
        accessibilityHint="Double-tap to dismiss"
        accessibilityLiveRegion={toast.alreadyAnnounced ? "none" : "assertive"}
        style={[
          styles.banner,
          Shadows.card,
          { backgroundColor: visual.backgroundColor },
        ]}
      >
        <IconSymbol name={visual.icon} size={20} color={Palette.white} />
        <Text style={styles.message} numberOfLines={3}>
          {toast.message}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: Spacing.lg,
    zIndex: 2000,
    elevation: 2000,
    alignItems: "center",
  },
  banner: {
    width: "100%",
    maxWidth: 500,
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.md,
  },
  message: {
    ...Type.bodySemiBold,
    color: Palette.white,
    flex: 1,
  },
});
