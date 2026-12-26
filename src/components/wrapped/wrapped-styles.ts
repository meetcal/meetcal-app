import { StyleSheet } from "react-native";
import { WhiteAlpha, WrappedPalette } from "@/constants/Palette";

export const wrappedStyles = StyleSheet.create({
  storyContainer: {
    flex: 1,
    backgroundColor: WrappedPalette.midnight,
  },
  art: {
    flex: 1,
    marginHorizontal: -24,
    justifyContent: "center",
    alignItems: "center",
  },
  sideArt: {
    position: "absolute",
    left: "110%",
    width: "112%",
    top: 0,
    bottom: 0,
    marginHorizontal: 0,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    justifyContent: "space-between",
  },
  inputLabel: {
    fontSize: 15,
    fontWeight: "700",
    color: WhiteAlpha[90],
    marginBottom: 10,
  },
});
