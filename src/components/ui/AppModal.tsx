import React, { useState } from "react";
import { Modal, type ModalProps, Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ToastHost } from "@/components/ui/Toast";
import { type HorizontalInsets, useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

type ModalContent = (screenInsets: HorizontalInsets) => React.ReactNode;

export type AppModalProps = Omit<ModalProps, "children"> & {
  children: ModalContent;
};

export function AppModal({ children, onShow, ...modalProps }: AppModalProps) {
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
      {isNativeSheet ? <SafeAreaProvider>{content}</SafeAreaProvider> : content}
    </Modal>
  );
}

function InsetContent({ render }: { render: ModalContent }) {
  return render(useScreenHorizontalInsets());
}
