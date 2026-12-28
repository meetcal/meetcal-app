import { useAuth } from "@clerk/expo";
import { AuthView } from "@clerk/expo/native-components";
import { router, useLocalSearchParams } from "expo-router";
import * as Effect from "effect/Effect";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SignUpAgreement } from "@/components/auth/SignUpAgreement";
import { Button } from "@/components/ui/Button";
import { Spacing } from "@/constants/Layout";
import { useAppColors } from "@/hooks/useAppColors";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { authStateCached } from "@/lib/authCache";
import { bugsAsFailures, bugsReported } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { policiesAgreed, signUpAbandoned } from "@/lib/policy-acceptance";
import { paywallRouteFor, recordPremiumIntent } from "@/lib/premium-intent";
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
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");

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

  const isSigningIn = isLoaded && !isSignedIn && mode === "signIn";
  useEffect(() => {
    if (isSigningIn) Effect.runFork(signUpAbandoned);
  }, [isSigningIn]);

  const createAccount = () => {
    if (!agreed) return;
    Effect.runFork(
      policiesAgreed(Date.now()).pipe(
        Effect.andThen(Effect.sync(() => setMode("signUp"))),
        bugsAsFailures,
        Effect.catch(failureToasted("Error saving the sign-up agreement:", "Couldn't save your agreement. Please try again.")),
      ),
    );
  };

  const returnToSignIn = () => {
    setAgreed(false);
    setMode("signIn");
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }, screenInsets]}>
      <View style={styles.clerk}>
        <AuthView key={mode} mode={mode} isDismissible={false} />
      </View>
      <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, Spacing.lg) }]}>
        {mode === "signIn" ? (
          <SignUpAgreement agreed={agreed} onToggle={() => setAgreed(!agreed)} onCreateAccount={createAccount} />
        ) : (
          <Button
            testID="back-to-sign-in"
            title="Back to Sign In"
            variant="secondary"
            fullWidth
            onPress={returnToSignIn}
          />
        )}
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
  footer: {
    paddingTop: Spacing.lg,
    paddingHorizontal: Spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
