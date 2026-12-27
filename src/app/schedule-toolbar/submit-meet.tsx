import { stackHeaderOptions } from "@/lib/stack-header-options";
import { SubmitMeetForm } from "@/components/submit-meet/SubmitMeetForm";
import { Button } from "@/components/ui/Button";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import { SUBMIT_MEET_ROUTE } from "@/lib/meet-submission";
import { tokenBelongsTo } from "@/lib/token-claims";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { returnToOrigin } from "@/utils/returnToOrigin";
import { Stack, useRouter } from "expo-router";
import React, { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const submissionSignIn = { from: SUBMIT_MEET_ROUTE, feature: "submit_meet" };

export default function SubmitMeetScreen() {
  const colors = useAppColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const screenInsets = useScreenHorizontalInsets();
  const { readAuthState, ownerId, requireAuth } = useAuthGuard();
  const [draftOwner, setDraftOwner] = useState(ownerId);
  const retainedOwner = readAuthState === null ? draftOwner : ownerId;
  if (retainedOwner !== draftOwner) setDraftOwner(retainedOwner);

  return (
    <ThemedView style={[styles.container, { backgroundColor: colors.background }, screenInsets]}>
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          headerTitle: "Submit a Meet",
        }}
      />
      {readAuthState === null ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.link} />
        </View>
      ) : readAuthState === false ? (
        <View style={styles.center}>
          <ThemedText style={[styles.signInText, { color: colors.secondaryText }]}>
            Sign in to send us a meet.
          </ThemedText>
          <Button
            title="Sign In"
            onPress={() =>
              router.push({ pathname: "/(auth)/sign-in", params: submissionSignIn })
            }
          />
        </View>
      ) : null}
      {(readAuthState === true || (readAuthState === null && retainedOwner !== null)) && (
        <SubmitMeetForm
          key={retainedOwner}
          hidden={readAuthState === null}
          canSend={(token) =>
            requireAuth({ feature: submissionSignIn.feature, returnPath: submissionSignIn.from }) &&
            (token === undefined || (ownerId !== null && tokenBelongsTo(token, ownerId)))
          }
          onDone={() => returnToOrigin(router, undefined)}
          bottomInset={Math.max(40, insets.bottom + 24)}
        />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    padding: 24,
  },
  signInText: {
    fontSize: 15,
    textAlign: "center",
  },
});
