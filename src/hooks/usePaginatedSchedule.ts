import { useRef, useCallback, useEffect, useState, RefObject } from "react";
import {
  FlatListInstance,
  ListViewToken,
  NativeScrollEvent,
  NativeSyntheticEvent,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DaySchedule, Schedule } from "@/types/schedule";
import { isDaySchedule } from "@/lib/schedule-shape";

interface UsePaginatedScheduleParams {
  schedule: Schedule;
  onTitleChange: (title: string) => void;
  formatDayTitle: (day: DaySchedule) => string;
}

interface UsePaginatedScheduleReturn {
  currentPage: number;
  pageWidth: number;
  flatListRef: RefObject<FlatListInstance | null>;
  handlePageChange: (index: number) => void;
  onViewableItemsChanged: (info: {
    viewableItems: ListViewToken[];
    changed: ListViewToken[];
  }) => void;
  onMomentumScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  viewabilityConfig: { itemVisiblePercentThreshold: number };
  setHeaderTitle: (title: string) => void;
}

export function usePaginatedSchedule({
  schedule,
  onTitleChange,
  formatDayTitle,
}: UsePaginatedScheduleParams): UsePaginatedScheduleReturn {
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const pageWidth = Math.max(1, windowWidth - insets.left - insets.right);
  const lastPage = Math.max(0, schedule.length - 1);
  const [currentPage, setCurrentPage] = useState(0);
  const flatListRef = useRef<FlatListInstance>(null);
  const previousHeaderTitleRef = useRef<string>("");

  const setHeaderTitle = useCallback(
    (title: string) => {
      if (previousHeaderTitleRef.current === title) return;
      previousHeaderTitleRef.current = title;
      onTitleChange(title);
    },
    [onTitleChange],
  );

  const appliedOnTitleChangeRef = useRef(onTitleChange);
  useEffect(() => {
    if (appliedOnTitleChangeRef.current === onTitleChange) return;
    appliedOnTitleChangeRef.current = onTitleChange;
    if (previousHeaderTitleRef.current) onTitleChange(previousHeaderTitleRef.current);
  }, [onTitleChange]);

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 50,
  }).current;

  const onViewableItemsChanged = useCallback(
    ({
      viewableItems,
    }: {
      viewableItems: ListViewToken[];
      changed: ListViewToken[];
    }) => {
      const [first] = viewableItems;
      if (first) {
        if (typeof first.index === "number" && first.index >= 0 && first.index <= lastPage) {
          setCurrentPage(first.index);
        }
        if (isDaySchedule(first.item)) setHeaderTitle(formatDayTitle(first.item));
      }
    },
    [formatDayTitle, setHeaderTitle, lastPage],
  );

  const handlePageChange = useCallback(
    (index: number) => {
      if (
        !Number.isInteger(index) || index < 0 || index > lastPage ||
        schedule.length === 0 || index === currentPage
      ) return;
      setCurrentPage(index);
      flatListRef.current?.scrollToIndex({ index, animated: true });
    },
    [currentPage, lastPage, schedule.length],
  );

  useEffect(() => {
    if (currentPage <= lastPage) return;
    setCurrentPage(lastPage);
    flatListRef.current?.scrollToOffset({
      offset: lastPage * pageWidth,
      animated: false,
    });
  }, [currentPage, lastPage, pageWidth]);

  const lastPageWidthRef = useRef(pageWidth);
  useEffect(() => {
    if (lastPageWidthRef.current === pageWidth) return;
    lastPageWidthRef.current = pageWidth;
    flatListRef.current?.scrollToOffset({
      offset: Math.min(currentPage, lastPage) * pageWidth,
      animated: false,
    });
  }, [pageWidth, currentPage, lastPage]);

  const onMomentumScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offset = event.nativeEvent.contentOffset.x;
      if (!Number.isFinite(offset)) return;
      const newPage = Math.max(0, Math.min(lastPage, Math.round(offset / pageWidth)));
      if (newPage !== currentPage) {
        setCurrentPage(newPage);
      }
    },
    [currentPage, pageWidth, lastPage],
  );

  return {
    currentPage,
    pageWidth,
    flatListRef,
    handlePageChange,
    onViewableItemsChanged,
    onMomentumScrollEnd,
    viewabilityConfig,
    setHeaderTitle,
  };
}
