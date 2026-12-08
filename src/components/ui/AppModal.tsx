import React from "react";
import { Modal, type ModalProps } from "react-native";
import { type HorizontalInsets, useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

export type AppModalProps = Omit<ModalProps, "children"> & {
  children: (screenInsets: HorizontalInsets) => React.ReactNode;
};

export function AppModal({ children, ...modalProps }: AppModalProps) {
  const screenInsets = useScreenHorizontalInsets();
  return <Modal {...modalProps}>{children(screenInsets)}</Modal>;
}
