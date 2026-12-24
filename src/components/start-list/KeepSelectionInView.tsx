import { useExpandedId } from "@/contexts/ExpandedIdContext";
import { useEffect, useRef } from "react";

export function KeepSelectionInView({
  showsPane,
  onLayoutChange,
}: {
  showsPane: boolean;
  onLayoutChange: (selectedKey: string) => void;
}) {
  const selectedKey = useExpandedId();
  const shownWithPane = useRef(showsPane);
  useEffect(() => {
    if (shownWithPane.current === showsPane) return;
    shownWithPane.current = showsPane;
    if (selectedKey !== null) onLayoutChange(selectedKey);
  }, [showsPane, selectedKey, onLayoutChange]);
  return null;
}
