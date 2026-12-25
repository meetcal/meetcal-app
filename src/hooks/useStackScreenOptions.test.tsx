import React from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { WindowInsetsProvider } from "@/contexts/WindowInsetsContext";
import { useTabStackOptions } from "@/hooks/useStackScreenOptions";
import { renderTree } from "@/test-support/render";

const WINDOW = { top: 24, bottom: 0, left: 0, right: 0 };

function optionsUnder(screenTop: number) {
  let options!: ReturnType<typeof useTabStackOptions>;
  function Probe() {
    options = useTabStackOptions();
    return null;
  }
  renderTree(
    <WindowInsetsProvider value={WINDOW}>
      <SafeAreaInsetsContext.Provider value={{ ...WINDOW, top: screenTop }}>
        <Probe />
      </SafeAreaInsetsContext.Provider>
    </WindowInsetsProvider>,
  );
  return options;
}

it("leaves the status bar to the header unless the offline banner already covers it", () => {
  expect(optionsUnder(WINDOW.top)).not.toHaveProperty("unstable_nativeProps");
  expect(optionsUnder(0)).toMatchObject({
    unstable_nativeProps: { headerConfig: { disableTopInsetApplication: true } },
  });
});
