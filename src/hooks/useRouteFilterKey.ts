import { useEffect, useState } from "react";
import { Linking } from "react-native";

import { deepLinkOpensPath } from "@/utils/deepLinks";

export function useRouteFilterKey(
  pathname: string,
  routeFilters: readonly (string | undefined)[],
): string {
  const [linkVersion, setLinkVersion] = useState(0);
  useEffect(() => {
    const subscription = Linking.addEventListener("url", ({ url }) => {
      if (deepLinkOpensPath(url, pathname)) setLinkVersion((version) => version + 1);
    });
    return () => subscription.remove();
  }, [pathname]);
  return `${linkVersion}:${JSON.stringify(routeFilters.map((value) => value ?? ""))}`;
}
