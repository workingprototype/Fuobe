import type { MediaKind } from "./catalog/types";

/** The files of one kind among several (`kindOf` says what each is: media-slot's kindOfFile). */
export function filesOfKind(files: readonly File[], kind: MediaKind, kindOf: (f: File) => MediaKind): File[] {
  return files.filter((f) => kindOf(f) === kind);
}

/** The files a paste carries that are of the drop's kind (none for pasted text). */
export function pastedFiles(data: Pick<DataTransfer, "files"> | null | undefined, kind: MediaKind, kindOf: (f: File) => MediaKind): File[] {
  return filesOfKind([...(data?.files ?? [])], kind, kindOf);
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** A name for a pasted file, which has none of its own ("pasted-image.png"). */
export function pastedName(type: string): string {
  const [major = "file", minor = ""] = type.split("/");
  return `pasted-${major}.${EXT[type] ?? (minor.replace(/[^a-z0-9]/gi, "") || "bin")}`;
}

/** The first thing of `kind` the Clipboard API read (navigator.clipboard.read), as a File; null when there is none. */
export async function clipboardFile(items: readonly Pick<ClipboardItem, "types" | "getType">[], kind: MediaKind): Promise<File | null> {
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith(`${kind}/`));
    if (!type) continue;
    const blob = await item.getType(type);
    return new File([blob], pastedName(type), { type });
  }
  return null;
}
