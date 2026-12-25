const { useContext } = require("react");
const safeArea = jest.requireActual("react-native-safe-area-context");

const NO_INSETS = { top: 0, bottom: 0, left: 0, right: 0 };

module.exports = {
  ...safeArea,
  SafeAreaProvider: ({ children }) => children,
  useSafeAreaInsets: () => useContext(safeArea.SafeAreaInsetsContext) ?? NO_INSETS,
};
