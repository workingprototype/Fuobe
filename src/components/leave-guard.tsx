"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { leaveStep } from "@/lib/leave-guard";

/**
 * A dialog or sheet holding a form that a tap outside never throws away (lib/leave-guard.ts). The form marks `dirty`
 * (useDirtyMark); the dialog's onOpenChange(false) and Cancel call `request`, its content gets `outside` as
 * onInteractOutside, and `<LeavePrompt {...prompt} />` goes inside the content.
 */
export function useLeaveGuard(close: () => void) {
  const dirty = useRef(false);
  const [asking, setAsking] = useState(false);
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  const request = () => {
    if (leaveStep(dirty.current, "close") === "ask") setAsking(true);
    else latest.current();
  };
  const outside = (e: Event) => {
    if (leaveStep(dirty.current, "outside") === "stay") e.preventDefault();
  };
  const leave = () => {
    setAsking(false);
    dirty.current = false;
    latest.current();
  };
  return { dirty, request, outside, prompt: { open: asking, onOpenChange: setAsking, onLeave: leave } };
}

/** Keeps `dirty` in step with whether the form holds changes (false again once the form is gone). */
export function useDirtyMark(dirtyRef: RefObject<boolean>, changed: boolean) {
  useEffect(() => {
    dirtyRef.current = changed;
    return () => {
      dirtyRef.current = false;
    };
  }, [changed, dirtyRef]);
}

/** "Leave without saving?": Keep editing (the default, where the focus starts) or Leave. */
export function LeavePrompt({ open, onOpenChange, onLeave }: { open: boolean; onOpenChange: (v: boolean) => void; onLeave: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>Your changes here aren&apos;t saved yet.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={onLeave}>Leave</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
