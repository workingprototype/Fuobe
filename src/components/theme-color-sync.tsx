"use client";

import { useTheme } from "next-themes";
import { useEffect } from "react";
import { themeColorFor } from "@/lib/theme-color";

/**
 * The page's theme-color tags follow the theme chosen here, not only the device's: a phone's browser bar matches the
 * page when someone picks Light or Dark against their system setting. Renders nothing.
 */
export function ThemeColorSync() {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const color = themeColorFor(resolvedTheme);
    if (!color) return;
    for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) m.content = color;
  }, [resolvedTheme]);
  return null;
}
