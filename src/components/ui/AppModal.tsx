import React, { useState } from "react";
import { Modal, type ModalProps, Platform } from "react-native";
import { SafeAreaInsetsContext, SafeAreaProvider } from "react-native-safe-area-context";
import { ToastHost } from "@/components/ui/Toast";
import { useWindowInsets } from "@/contexts/WindowInsetsContext";
import { type HorizontalInsets, useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

type ModalContent = (screenInsets: HorizontalInsets) => React.ReactNode;

export type AppModalProps = Omit<ModalProps, "children"> & {
  children: ModalContent;
};

export function AppModal({ children, onShow, ...modalProps }: AppModalProps) {
  const windowInsets = useWindowInsets();
  const [isOnScreen, setIsOnScreen] = useState(false);
  if (isOnScreen && !modalProps.visible) setIsOnScreen(false);
  const isNativeSheet = Platform.OS === "ios" && modalProps.presentationStyle === "pageSheet";
  const content = (
    <>
      <InsetContent render={children} />
      {isOnScreen && modalProps.visible && <ToastHost />}
    </>
  );
  return (
    <Modal
      {...modalProps}
      onShow={(event) => {
        setIsOnScreen(true);
        void onShow?.(event);
      }}
    >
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
