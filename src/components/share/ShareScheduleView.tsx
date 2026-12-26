import { ImageText } from "@/components/share/ImageText";
import { platformColor } from "@/constants/Colors";
import { LiftResult } from "@/data/types/athletes";
import {
  compareCalendarDates,
  compareStartTimes,
  createNameComparator,
  formatSessionDisplayDate,
} from "@/lib/start-list-utils";
import { buildSessionExportRows } from "@/lib/start-list-export";
import { formatTo12Hour } from "@/utils/time";
import {
  ShareBackgroundPresetId,
  ShareScheduleViewProps,
} from "@/types/start-list";
import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { BlackAlpha, Palette, ShareSchedulePalette, WhiteAlpha } from "@/constants/Palette";


type PresetVisual = {
  canvas: string;
  text: string;
  accent: string;
  divider: string;
  headerRow: string;
  platformText: string;
  isTransparent: boolean;
};

const getPresetVisual = (preset: ShareBackgroundPresetId): PresetVisual => {
  switch (preset) {
    case "transparent":
      return {
        canvas: "transparent",
        text: Palette.white,
        accent: ShareSchedulePalette.transparentAccent,
        divider: WhiteAlpha[65],
        headerRow: BlackAlpha[35],
        platformText: Palette.white,
        isTransparent: true,
      };
    case "white":
    default:
      return {
        canvas: Palette.white,
        text: Palette.black,
        accent: Palette.systemBlue,
        divider: Palette.black,
        headerRow: ShareSchedulePalette.whiteHeaderRow,
        platformText: Palette.white,
        isTransparent: false,
      };
  }
};

export default function ShareScheduleView({
  filteredAthletes,
  selectedMeet,
  selectedGroup,
  backgroundPreset = "white",
  getSessionDetails,
}: ShareScheduleViewProps) {
  const presetVisual = getPresetVisual(backgroundPreset);

  const athletesByDate = React.useMemo(() => {
    const grouped = new Map<string, { athlete: LiftResult; startTime: string }[]>();
    for (const row of buildSessionExportRows(filteredAthletes, getSessionDetails).rows) {
      const group = grouped.get(row.date);
      const item = { athlete: row.athlete, startTime: row.startTime };
      if (group) group.push(item);
      else grouped.set(row.date, [item]);
    }

    const compareNames = createNameComparator();
    return Array.from(grouped, ([date, athletes]) => ({
      date,
      athletes: athletes.sort((a, b) => {
        const timeOrder = compareStartTimes(a.startTime, b.startTime);
        if (timeOrder !== 0) return timeOrder;
        return compareNames(a.athlete.name, b.athlete.name);
      }),
    })).sort((a, b) => compareCalendarDates(a.date, b.date));
  }, [filteredAthletes, getSessionDetails]);

  return (
    <View style={[styles.canvas, { backgroundColor: presetVisual.canvas }]}>
      <View style={styles.header}>
        <ImageText style={[styles.clubName, { color: presetVisual.text }]}>
          {selectedGroup}
        </ImageText>
        <ImageText style={[styles.meetName, { color: presetVisual.accent }]}>
          {selectedMeet}
        </ImageText>
      </View>

      <View
        style={[
          styles.tableHeader,
          {
            backgroundColor: presetVisual.headerRow,
          },
        ]}
      >
        <View style={[styles.headerCell, styles.nameColumn]}>
          <ImageText style={[styles.headerText, { color: presetVisual.text }]}>Name</ImageText>
        </View>
        <View style={[styles.headerCell, styles.weightColumn]}>
          <ImageText style={[styles.headerText, { color: presetVisual.text }]}>Weight Class</ImageText>
        </View>
        <View style={[styles.headerCell, styles.sessionColumn]}>
          <ImageText style={[styles.headerText, { color: presetVisual.text }]}>Session</ImageText>
        </View>
        <View style={[styles.headerCell, styles.platformColumn]}>
          <ImageText style={[styles.headerText, { color: presetVisual.text }]}>Platform</ImageText>
        </View>
        <View style={[styles.headerCell, styles.dateColumn]}>
          <ImageText style={[styles.headerText, { color: presetVisual.text }]}>Date</ImageText>
        </View>
        <View style={[styles.headerCell, styles.timeColumn]}>
          <ImageText style={[styles.headerText, { color: presetVisual.text }]}>Start Time</ImageText>
        </View>
      </View>

      <View style={[styles.divider, { backgroundColor: presetVisual.divider }]} />

      <View style={styles.tableBody}>
        {athletesByDate.map((dateGroup, groupIndex) =>
          dateGroup.athletes.map((item, athleteIndex) => {
            const { athlete, startTime } = item;

            const isLastInGroup =
              athleteIndex === dateGroup.athletes.length - 1;
            const isLastGroup = groupIndex === athletesByDate.length - 1;

            return (
              <View key={`${athlete.name}-${athleteIndex}`}>
                <View style={styles.tableRow}>
                  <View style={[styles.cell, styles.nameColumn]}>
                    <ImageText style={[styles.cellText, { color: presetVisual.text }]}>
                      {athlete.name}
                    </ImageText>
                  </View>
                  <View style={[styles.cell, styles.weightColumn]}>
                    <ImageText style={[styles.cellText, { color: presetVisual.text }]}>
                      {athlete.weightClass}
                    </ImageText>
                  </View>
                  <View style={[styles.cell, styles.sessionColumn]}>
                    <ImageText style={[styles.cellText, { color: presetVisual.text }]}>
                      {athlete.session?.number}
                    </ImageText>
                  </View>
                  <View style={[styles.cell, styles.platformColumn]}>
                    <View
                      style={[
                        styles.platformBadge,
                        {
                          backgroundColor: platformColor(
                            athlete.session?.platform || "",
                          ),
                        },
                      ]}
                    >
                      <ImageText
                        style={[
                          styles.platformText,
                          {
                            color: presetVisual.platformText,
                          },
                        ]}
                      >
                        {athlete.session?.platform}
                      </ImageText>
                    </View>
                  </View>
                  <View style={[styles.cell, styles.dateColumn]}>
                    <ImageText style={[styles.cellText, { color: presetVisual.text }]}>
                      {formatSessionDisplayDate(undefined, dateGroup.date)}
                    </ImageText>
                  </View>
                  <View style={[styles.cell, styles.timeColumn]}>
                    <ImageText style={[styles.cellText, { color: presetVisual.text }]}>
                      {formatTo12Hour(startTime)}
                    </ImageText>
                  </View>
                </View>

                {isLastInGroup && !isLastGroup && (
                  <View
                    style={[
                      styles.divider,
                      styles.groupDivider,
                      { backgroundColor: presetVisual.divider },
                    ]}
                  />
                )}
              </View>
            );
          }),
        )}
      </View>

      <View style={styles.footer}>
        <ImageText style={[styles.footerText, { color: presetVisual.accent }]}>
          Generated by MeetCal
        </ImageText>
        <Image
          source={require("@/assets/images/MeetCal-no-bg.png")}
          style={styles.logo}
          resizeMode="contain"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: {
    width: 850,
    paddingHorizontal: 0,
    paddingTop: 36,
    paddingBottom: 12,
    position: "relative",
  },
  header: {
    paddingTop: 8,
    paddingBottom: 16,
    paddingHorizontal: 12,
    alignItems: "center",
    gap: 8,
    width: "100%",
  },
  clubName: {
    fontSize: 28,
    lineHeight: 40,
    fontWeight: "bold",
    textAlign: "center",
  },
  meetName: {
    fontSize: 20,
    lineHeight: 30,
    fontWeight: "600",
    textAlign: "center",
  },
  tableHeader: {
    flexDirection: "row",
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  headerCell: {
    alignItems: "center",
    justifyContent: "center",
  },
  headerText: {
    fontSize: 14,
    lineHeight: 24,
    fontWeight: "bold",
    textAlign: "center",
  },
  divider: {
    height: 1,
    marginBottom: 8,
  },
  groupDivider: {
    marginVertical: 8,
  },
  tableBody: {
    paddingBottom: 8,
  },
  tableRow: {
    flexDirection: "row",
    paddingHorizontal: 12,
    paddingVertical: 2,
  },
  cell: {
    alignItems: "center",
    justifyContent: "center",
  },
  cellText: {
    fontSize: 14,
    lineHeight: 24,
    textAlign: "center",
  },
  nameColumn: {
    width: 280,
    alignItems: "flex-start",
    marginRight: 12,
  },
  weightColumn: {
    width: 110,
    marginRight: 12,
  },
  sessionColumn: {
    width: 75,
    marginRight: 12,
  },
  platformColumn: {
    width: 85,
    marginRight: 12,
  },
  dateColumn: {
    width: 105,
    marginRight: 12,
  },
  timeColumn: {
    width: 95,
  },
  platformBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    minWidth: 48,
    alignItems: "center",
  },
  platformText: {
    fontSize: 12,
    lineHeight: 24,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  footer: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 10,
    paddingVertical: 18,
    marginTop: 6,
  },
  footerText: {
    fontSize: 14,
    lineHeight: 24,
    fontWeight: "600",
  },
  logo: {
    width: 22,
    height: 22,
  },
});
