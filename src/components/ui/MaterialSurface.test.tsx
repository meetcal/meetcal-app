import React from "react";
import { Platform, StyleSheet, Text } from "react-native";
import { act, create } from "react-test-renderer";

import type { MaterialSurfaceProps } from "@/components/ui/MaterialSurface.types";

jest.mock("expo-glass-effect", () => ({
  GlassView: () => null,
  isGlassEffectAPIAvailable: () => false,
  isLiquidGlassAvailable: () => false,
}));

type SurfaceModule = { MaterialSurface: React.ComponentType<MaterialSurfaceProps> };

const PLATFORM = Platform.OS;

const SURFACES: [string, typeof Platform.OS, () => SurfaceModule][] = [
  ["Android", "android", () => jest.requireActual("./MaterialSurface.tsx")],
  ["iOS without Liquid Glass", "ios", () => jest.requireActual("./MaterialSurface.ios.tsx")],
];

describe("MaterialSurface", () => {
  afterEach(() => {
    Platform.OS = PLATFORM;
  });

  it.each(SURFACES)("is a solid card on %s", (_platform, os, load) => {
    Platform.OS = os;
    const { MaterialSurface } = load();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <MaterialSurface fallbackColor="#123456" style={{ borderRadius: 12 }} pointerEvents="none">
          <Text>Content</Text>
        </MaterialSurface>,
      );
    });
    const surface = tree.toJSON();
    if (surface === null || Array.isArray(surface)) throw new Error("expected one view");
    expect(surface.type).toBe("View");
    expect(StyleSheet.flatten(surface.props.style)).toEqual({ borderRadius: 12, backgroundColor: "#123456" });
    expect(surface.props.pointerEvents).toBe("none");
    expect(JSON.stringify(surface)).toContain("Content");
    act(() => tree.unmount());
  });
});
