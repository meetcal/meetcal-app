import React from "react";
import { Modal, type ModalProps, Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { type HorizontalInsets, useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

type ModalContent = (screenInsets: HorizontalInsets) => React.ReactNode;

export type AppModalProps = Omit<ModalProps, "children"> & {
  children: ModalContent;
};

export function AppModal({ children, ...modalProps }: AppModalProps) {
  const isNativeSheet = Platform.OS === "ios" && modalProps.presentationStyle === "pageSheet";
  const content = <InsetContent render={children} />;
  return (
    <Modal {...modalProps}>
      {isNativeSheet ? <SafeAreaProvider>{content}</SafeAreaProvider> : content}
    </Modal>
  );
}

function InsetContent({ render }: { render: ModalContent }) {
  return render(useScreenHorizontalInsets());
}
