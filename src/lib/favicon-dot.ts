/**
 * The tab's icon with a small dot in its corner: a result is ready while the tab was in the background (beside the
 * title's "(1 ready)"). Drawn once on a canvas from the page's own icon; the icon comes back when the tab is seen.
 */

/** Where an icon link keeps its own address while it shows the dot. */
export const OWN_HREF = "data-own-href";

/** The dot: a green circle with a white ring, in the top-right corner of a `size` square. */
export function dotCircle(size: number): { x: number; y: number; r: number; ring: number } {
  const r = Math.round(size * 0.2);
  const ring = Math.max(1, Math.round(size * 0.06));
  return { x: size - r - ring, y: r + ring, r, ring };
}
export const DOT_COLOR = "#22c55e";

type IconLink = Pick<HTMLLinkElement, "getAttribute" | "setAttribute" | "removeAttribute">;

/** Point every icon at `url`, keeping each one's own address (once) to put back. */
export function pointIconsAt(links: Iterable<IconLink>, url: string): void {
  for (const l of links) {
    if (!l.getAttribute(OWN_HREF)) l.setAttribute(OWN_HREF, l.getAttribute("href") ?? "");
    if (l.getAttribute("href") !== url) l.setAttribute("href", url);
  }
}

/** Put every icon's own address back. */
export function restoreIcons(links: Iterable<IconLink>): void {
  for (const l of links) {
    const own = l.getAttribute(OWN_HREF);
    if (own === null) continue;
    l.setAttribute("href", own);
    l.removeAttribute(OWN_HREF);
  }
}

/** The icon to draw from: the SVG one (sharp at any size), else the first. */
export function sourceIcon(links: Pick<HTMLLinkElement, "getAttribute">[]): string | null {
  const own = (l: Pick<HTMLLinkElement, "getAttribute">) => l.getAttribute(OWN_HREF) || l.getAttribute("href");
  const svg = links.find((l) => l.getAttribute("type") === "image/svg+xml" || /\.svg(\?|$)/.test(own(l) ?? ""));
  return (svg && own(svg)) || (links[0] && own(links[0])) || null;
}

const iconLinks = () => Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));

let drawn: { from: string; url: string } | null = null;
let wanted = false;

async function draw(from: string): Promise<string | null> {
  if (drawn?.from === from) return drawn.url;
  const img = new Image();
  img.decoding = "async";
  img.src = from;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.drawImage(img, 0, 0, size, size);
  const d = dotCircle(size);
  g.beginPath();
  g.arc(d.x, d.y, d.r + d.ring, 0, Math.PI * 2);
  g.fillStyle = "#ffffff";
  g.fill();
  g.beginPath();
  g.arc(d.x, d.y, d.r, 0, Math.PI * 2);
  g.fillStyle = DOT_COLOR;
  g.fill();
  try {
    drawn = { from, url: canvas.toDataURL("image/png") };
  } catch {
    return null;
  }
  return drawn.url;
}

/** Show the dot (again, on icon links the page added since). Quietly does nothing where it can't be drawn. */
export async function showFaviconDot(): Promise<void> {
  wanted = true;
  const from = sourceIcon(iconLinks());
  if (!from) return;
  const url = await draw(from);
  // Seen meanwhile: the icon stays as it is.
  if (url && wanted) pointIconsAt(iconLinks(), url);
}

/** The page's own icon again. */
export function clearFaviconDot(): void {
  wanted = false;
  restoreIcons(iconLinks());
}
