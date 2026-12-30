import { useRouter } from "expo-router";
import * as Effect from "effect/Effect";
import React, { useCallback, useMemo, useState } from "react";
import { Alert, Platform } from "react-native";

import { ClerkAccountModal } from "@/components/profile/ClerkAccountModal";
import { useAccountSheetCleanup } from "@/hooks/useAccountSheetCleanup";
import { ACCOUNT_DELETION_TITLE, accountDeletionMessage, subscriptionManagementUrl } from "@/lib/account-deletion";
import { authCacheCleared } from "@/lib/authCache";
import { bugsReported } from "@/lib/effects";
import { openWebLink } from "@/utils/openWebLink";

export function useAccountSheet(userId: string | undefined) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const { opened, signedOut } = useAccountSheetCleanup();

  const screenLeft = useMemo(() => Effect.sync(() => router.dismissTo("/(tabs)/(index)")), [router]);
  const closed = useCallback(() => setIsOpen(false), []);

  const accountOpened = () => {
    opened(userId);
    setIsOpen(true);
  };

  const accountDeletionConfirmed = () => {
    Alert.alert(ACCOUNT_DELETION_TITLE, accountDeletionMessage(Platform.OS), [
      { text: "Cancel", style: "cancel" },
      { text: "Manage Subscription", onPress: () => openWebLink(subscriptionManagementUrl(Platform.OS)) },
      { text: "Continue", style: "destructive", onPress: accountOpened },
    ]);
  };

  const signedOutInSheet = useCallback(() => {
    Effect.runFork(
      signedOut.pipe(
        Effect.andThen(authCacheCleared),
        Effect.ensuring(screenLeft),
        bugsReported("Error leaving the account sheet:"),
      ),
    );
  }, [signedOut, screenLeft]);

  const accountSheet = <ClerkAccountModal visible={isOpen} onClose={closed} onSignedOut={signedOutInSheet} />;

  return { accountOpened, accountDeletionConfirmed, accountSheet };
}
