import React from "react";
import { Modal, type ModalProps, Platform } from "react-native";
import { SafeAreaInsetsContext, SafeAreaProvider } from "react-native-safe-area-context";
import { useWindowInsets } from "@/contexts/WindowInsetsContext";
import { type HorizontalInsets, useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

type ModalContent = (screenInsets: HorizontalInsets) => React.ReactNode;

export type AppModalProps = Omit<ModalProps, "children"> & {
  children: ModalContent;
};

export function AppModal({ children, ...modalProps }: AppModalProps) {
  const windowInsets = useWindowInsets();
  const isNativeSheet = Platform.OS === "ios" && modalProps.presentationStyle === "pageSheet";
  const content = <InsetContent render={children} />;
  return (
    <Modal {...modalProps}>
      {isNativeSheet ? (
        <SafeAreaProvider>{content}</SafeAreaProvider>
      ) : (
        <SafeAreaInsetsContext.Provider value={windowInsets}>{content}</SafeAreaInsetsContext.Provider>
      )}
    </Modal>
  );
}

function InsetContent({ render }: { render: ModalContent }) {
  return render(useScreenHorizontalInsets());
}
