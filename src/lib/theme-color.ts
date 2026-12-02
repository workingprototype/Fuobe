/** The phone browser bar's colour for each theme: the page's background (globals.css --background). */
export const THEME_COLORS = { light: "#ffffff", dark: "#121213" } as const;

/** The bar's colour for a resolved theme ("light" or "dark"); undefined before the theme is known. */
export function themeColorFor(resolved: string | undefined): string | undefined {
  return resolved === "dark" ? THEME_COLORS.dark : resolved === "light" ? THEME_COLORS.light : undefined;
}
