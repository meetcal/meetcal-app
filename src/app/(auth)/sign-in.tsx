import { useAuth } from "@clerk/expo";
import { AuthView } from "@clerk/expo/native-components";
import { router, useLocalSearchParams } from "expo-router";
import * as Effect from "effect/Effect";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SignUpAgreement } from "@/components/auth/SignUpAgreement";
import { Spacing } from "@/constants/Layout";
import { useAppColors } from "@/hooks/useAppColors";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { authStateCached } from "@/lib/authCache";
import { bugsAsFailures, bugsReported } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { policiesAgreed, signUpAbandoned } from "@/lib/policy-acceptance";
import { paywallRouteFor, recordPremiumIntent } from "@/lib/premium-intent";
import { showToast } from "@/lib/toast";
import { returnToOrigin } from "@/utils/returnToOrigin";

export default function SignInScreen() {
  const { isSignedIn, isLoaded, userId } = useAuth({
    treatPendingAsSignedOut: false,
  });
  const { from, feature } = useLocalSearchParams<{
    from?: string;
    feature?: string;
  }>();
  const hasHandledAuth = useRef(false);
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const screenInsets = useScreenHorizontalInsets();
  const [agreed, setAgreed] = useState(false);
  const [isMissing, setIsMissing] = useState(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || hasHandledAuth.current) return;
    hasHandledAuth.current = true;

    const screenLeft = Effect.sync(() => {
      returnToOrigin(router, from);

      const paywall = recordPremiumIntent({ userId, feature, from });
      if (paywall) router.push(paywallRouteFor(paywall));
    });
    Effect.runFork(
      authStateCached(true, userId ?? undefined).pipe(Effect.ensuring(screenLeft), bugsReported("Error finishing the sign-in:")),
    );
  }, [feature, from, isLoaded, isSignedIn, userId]);

  const isSignedOut = isLoaded && !isSignedIn;
  useEffect(() => {
    if (isSignedOut) Effect.runFork(signUpAbandoned);
  }, [isSignedOut]);

  const toggleAgreement = () => {
    setIsMissing(false);
    if (agreed) {
      setAgreed(false);
      Effect.runFork(signUpAbandoned);
      return;
    }
    Effect.runFork(
      policiesAgreed(Date.now()).pipe(
        Effect.andThen(Effect.sync(() => setAgreed(true))),
        bugsAsFailures,
        Effect.catch(failureToasted("Error saving the sign-up agreement:", "Couldn't save your agreement. Please try again.")),
      ),
    );
  };

  const askForAgreement = () => {
    setIsMissing(true);
    showToast({ type: "info", message: "Check the box below to continue." });
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }, screenInsets]}>
      <View style={styles.clerk}>
        <View
          style={[styles.clerk, !agreed && styles.locked]}
          accessibilityElementsHidden={!agreed}
          importantForAccessibility={agreed ? "auto" : "no-hide-descendants"}
        >
          <AuthView mode="signInOrUp" isDismissible={false} />
        </View>
        {!agreed && (
          <Pressable
            testID="sign-in-locked"
            accessibilityRole="button"
            accessibilityLabel="Sign In"
            accessibilityHint="Check the agreement box first"
            style={StyleSheet.absoluteFill}
            onPress={askForAgreement}
          />
        )}
      </View>
      <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, Spacing.lg) }]}>
        <SignUpAgreement agreed={agreed} isMissing={isMissing} onToggle={toggleAgreement} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  clerk: {
    flex: 1,
  },
  locked: {
    opacity: 0.35,
  },
  footer: {
    paddingTop: Spacing.lg,
    paddingHorizontal: Spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
