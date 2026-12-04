"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import type { MediaKind } from "@/lib/catalog/types";
import { pickBox, type DropBox } from "@/lib/drop-boxes";
import { kindOfFile } from "@/lib/file-kind";

/** Inside it, files pasted or dropped on the page go to the surrounding composer (it takes them itself): its tiles stay out. */
export const OwnFilesCtx = createContext(false);

interface BoxProps {
  /** Empty: a paste or a drop outside every box may fill it. */
  empty: boolean;
  kinds: readonly MediaKind[];
  multiple?: boolean;
  accepts?: (f: File) => boolean;
  /** The files it takes (it asks first whoever its upload would refuse, as for a drop on it). */
  take: (files: File[]) => void;
  /** Its element: while it is hidden (a closed section keeps what is inside rendered), nothing goes to it. */
  el?: { current: HTMLElement | null };
}

type Entry = { empty: boolean; props: { current: BoxProps } };

/** The drop boxes and slots on the page, in the order they became empty (newest last). */
const boxes: Entry[] = [];

/** On the page and shown (an element inside something hidden has no boxes of its own). */
const shown = (e: Entry) => {
  const el = e.props.current.el?.current;
  if (!el) return true;
  // A closed section hides with until-found (content-visibility), which only checkVisibility sees.
  return el.isConnected && (typeof el.checkVisibility === "function" ? el.checkVisibility() : el.getClientRects().length > 0);
};

const snapshot = (): (DropBox & { entry: Entry })[] =>
  boxes.filter(shown).map((e) => ({ kinds: e.props.current.kinds, multiple: e.props.current.multiple, accepts: e.props.current.accepts, empty: e.empty, entry: e }));

/** Every box shown on the page (empty or filled), for what a drop no box took says. */
export const pageBoxes = (): DropBox[] => snapshot();

/** Files pasted or dropped outside every box: the newest empty box that takes one of them gets them. True when one did. */
export function routeFiles(files: File[]): boolean {
  const pick = pickBox(snapshot(), files, kindOfFile);
  if (!pick) return false;
  pick.box.entry.props.current.take(pick.files);
  return true;
}

/**
 * A drop box or slot joins the page-wide paste and drop (components/page-files-guard.tsx): while it is empty, a file
 * pasted (Ctrl+V or ⌘V outside a text field) or dropped outside every box fills it when it is the newest empty one that
 * takes that file, so one paste never fills two places. Inside a composer that takes files itself (OwnFilesCtx) it stays out.
 */
export function useNewestEmptyBox(props: BoxProps): void {
  const own = useContext(OwnFilesCtx);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const entry = useRef<Entry | null>(null);
  useEffect(() => {
    if (own) return;
    const e: Entry = { empty: false, props: latest };
    entry.current = e;
    boxes.push(e);
    return () => {
      boxes.splice(boxes.indexOf(e), 1);
      entry.current = null;
    };
  }, [own]);
  const { empty } = props;
  useEffect(() => {
    const e = entry.current;
    if (!e) return;
    e.empty = empty;
    // Newly empty: the newest.
    if (empty) {
      boxes.splice(boxes.indexOf(e), 1);
      boxes.push(e);
    }
  }, [empty, own]);
}
