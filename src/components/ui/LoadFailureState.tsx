import { EmptyState, type EmptyStateProps } from "@/components/ui/EmptyState";
import { loadFailureCopy } from "@/lib/load-failure";
import React from "react";

type LoadFailureStateProps = Omit<EmptyStateProps, "title" | "message" | "actionLabel" | "onActionPress"> & {
  subject: string;
  isOffline: boolean;
  error?: string | null;
  onRetry: () => void;
};

export function LoadFailureState({ subject, isOffline, error, onRetry, ...appearance }: LoadFailureStateProps) {
  const { title, message } = loadFailureCopy(subject, isOffline, error);
  return (
    <EmptyState
      {...appearance}
      title={title}
      message={message}
      actionLabel="Retry"
      onActionPress={onRetry}
    />
  );
}
