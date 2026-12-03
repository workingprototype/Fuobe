"use client";

import { useTheme } from "next-themes";
import { useEffect } from "react";
import { setThemeColor, themeColorFor } from "@/lib/theme-color";

/**
 * The page's theme-color tags follow the theme chosen here, not only the device's: a phone's browser bar matches the
 * page when someone picks Light or Dark against their system setting. A page change renders the head's tags again
 * with the device's colours, so they are set again whenever the head changes. Renders nothing.
 */
export function ThemeColorSync() {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const color = themeColorFor(resolvedTheme);
    if (!color) return;
    const sync = () => setThemeColor(document.head, color);
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content", "name"] });
    return () => mo.disconnect();
  }, [resolvedTheme]);
  return null;
}
