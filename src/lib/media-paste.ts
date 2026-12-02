import type { MediaKind } from "./catalog/types";

const asList = (kind: MediaKind | readonly MediaKind[]): readonly MediaKind[] => (typeof kind === "string" ? [kind] : kind);

/** The files of a kind (or of any of several) among several (`kindOf` says what each is: media-slot's kindOfFile). */
export function filesOfKind(files: readonly File[], kind: MediaKind | readonly MediaKind[], kindOf: (f: File) => MediaKind): File[] {
  const kinds = asList(kind);
  return files.filter((f) => kinds.includes(kindOf(f)));
}

/** The files a paste carries that are of the drop's kind (none for pasted text). */
export function pastedFiles(data: Pick<DataTransfer, "files"> | null | undefined, kind: MediaKind | readonly MediaKind[], kindOf: (f: File) => MediaKind): File[] {
  return filesOfKind([...(data?.files ?? [])], kind, kindOf);
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** A name for a pasted file, which has none of its own ("pasted-image.png"). */
export function pastedName(type: string): string {
  const [major = "file", minor = ""] = type.split("/");
  return `pasted-${major}.${EXT[type] ?? (minor.replace(/[^a-z0-9]/gi, "") || "bin")}`;
}

/** The first thing of `kind` (or of any of several) the Clipboard API read (navigator.clipboard.read), as a File; null when there is none. */
export async function clipboardFile(items: readonly Pick<ClipboardItem, "types" | "getType">[], kind: MediaKind | readonly MediaKind[]): Promise<File | null> {
  const kinds = asList(kind);
  for (const item of items) {
    const type = item.types.find((t) => kinds.some((k) => t.startsWith(`${k}/`)));
    if (!type) continue;
    const blob = await item.getType(type);
    return new File([blob], pastedName(type), { type });
  }
  return null;
}
