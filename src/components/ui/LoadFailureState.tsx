import { EmptyState, type EmptyStateProps } from "@/components/ui/EmptyState";
import { loadFailureCopy } from "@/lib/load-failure";
import React from "react";

type LoadFailureStateProps = Omit<EmptyStateProps, "title" | "message" | "actionLabel" | "onActionPress"> & {
  subject: string;
  isOffline: boolean;
  onRetry: () => void;
};

export function LoadFailureState({ subject, isOffline, onRetry, ...appearance }: LoadFailureStateProps) {
  const { title, message } = loadFailureCopy(subject, isOffline);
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
