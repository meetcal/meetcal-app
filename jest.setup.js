jest.mock("@react-native-async-storage/async-storage", () => require("./jest/async-storage-mock"));

jest.mock("unpdf", () => ({
  getDocumentProxy: () => {
    throw new Error("unpdf is ESM only and does not load in Jest; parse PDFs with convex-tests/scrapers/pdfRunLines.mjs");
  },
}));

jest.mock("@react-native-community/netinfo", () => require("./jest/netinfo-mock"));

jest.mock("react-native-reanimated", () => require("./jest/reanimated-mock"));
jest.mock("react-native-safe-area-context", () => require("./jest/safe-area-mock"));
jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/contexts/ThemeContext", () => ({
  ...jest.requireActual("@/contexts/ThemeContext"),
  useTheme: () => ({ currentTheme: "light" }),
}));

const fastCheckParameters = require("./jest/fast-check-config").fastCheckParameters(process.env);
jest.doMock("fast-check", () => {
  const fc = jest.requireActual("fast-check");
  fc.configureGlobal(fastCheckParameters);
  return fc;
});
if (fastCheckParameters.numRuns > 100) {
  jest.setTimeout(30_000 * Math.ceil(fastCheckParameters.numRuns / 100));
}

if (globalThis.__MEETCAL_WARM_RN_UI__ !== false) {
  const ReactNative = require("react-native");
  void [
    ReactNative.Animated,
    ReactNative.ScrollView,
    ReactNative.FlatList,
    ReactNative.Pressable,
    ReactNative.TouchableOpacity,
    ReactNative.ActivityIndicator,
    ReactNative.Modal,
    ReactNative.TextInput,
  ];
}
