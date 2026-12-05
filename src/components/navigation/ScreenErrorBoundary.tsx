import * as Sentry from "@sentry/react-native";
import { type ErrorBoundaryProps, useRouter } from "expo-router";
import React, { useEffect } from "react";
import { StyleSheet, View } from "react-native";

import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppColors } from "@/hooks/useAppColors";

function ErrorFallback({
  error,
  retry,
  onGoBack,
  scope,
}: ErrorBoundaryProps & { onGoBack?: () => void; scope: "screen" | "root" }) {
  const colors = useAppColors();

  useEffect(() => {
    Sentry.captureException(error, { tags: { errorBoundary: scope } });
  }, [error, scope]);

  return (
    <View
      testID="error-boundary"
      style={[styles.container, { backgroundColor: colors.background }]}
    >
      <EmptyState
        style={styles.message}
        title="Something went wrong"
        message="This screen hit a problem. Try again, or go back and keep using the app."
        actionLabel="Try Again"
        onActionPress={() => {
          void retry();
        }}
      />
      {onGoBack ? (
        <Button
          title="Go Back"
          variant="secondary"
          onPress={onGoBack}
          style={styles.secondaryAction}
        />
      ) : null}
    </View>
  );
}

export function ScreenErrorBoundary(props: ErrorBoundaryProps) {
  const router = useRouter();
  return (
    <ErrorFallback
      {...props}
      scope="screen"
      onGoBack={router.canGoBack() ? () => router.back() : undefined}
    />
  );
}

export function RootErrorBoundary(props: ErrorBoundaryProps) {
  return <ErrorFallback {...props} scope="root" />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
  },
  message: {
    flex: 0,
  },
  secondaryAction: {
    alignSelf: "center",
    marginTop: 12,
  },
});
