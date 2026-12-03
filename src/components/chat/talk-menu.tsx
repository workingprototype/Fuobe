"use client";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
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
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDeleteWithUndo } from "@/components/use-delete-with-undo";
import type { ChatThreadSummary } from "@/lib/chat/types";
import { dropFromLists } from "@/lib/query-lists";
import { toastError } from "@/lib/refusals";
import { cn } from "@/lib/utils";
import { chatSend } from "./hooks";

/** The wait list of chats being deleted (left out of the lists until they go, or back with Undo). */
export const CHAT_DELETES = "chat-threads";

/** Send chats' deletes. Leaving the page, each goes with keepalive so it still arrives. */
export function sendChatDeletes(qc: QueryClient, ids: string[], { leaving }: { leaving: boolean }) {
  for (const id of ids) {
    if (leaving) void fetch(`/api/chat/threads/${id}`, { method: "DELETE", keepalive: true });
    else
      chatSend(`/api/chat/threads/${id}`, "DELETE")
        .then(() => qc.removeQueries({ queryKey: ["chat", "thread", id] }))
        .catch((e) => toastError(e))
        .finally(() => void qc.invalidateQueries({ queryKey: ["chat"] }));
  }
}

/** Delete chats with a moment to undo: they leave the lists at once, then go for good. */
export function useChatDelete() {
  const qc = useQueryClient();
  return useDeleteWithUndo(
    (ids, o) => sendChatDeletes(qc, ids, o),
    {
      key: CHAT_DELETES,
      hide: (ids) => dropFromLists(qc, ["chat", "threads"], "items", ids),
      restore: () => void qc.invalidateQueries({ queryKey: ["chat", "threads"] }),
      pendingText: (n) => (n === 1 ? "Chat deleted" : `${n} chats deleted`),
      keptText: (n) => (n === 1 ? "Chat kept" : `All ${n} chats kept`),
    },
  );
}

/** A chat's menu in the sidebar and its header: rename it, archive it (or bring it back), delete it (with Undo). */
export function TalkMenu({ chat, className, align = "end" }: { chat: Pick<ChatThreadSummary, "id" | "title" | "archived">; className?: string; align?: "start" | "end" }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const del = useChatDelete();
  const refresh = () => qc.invalidateQueries({ queryKey: ["chat"] });
  const leaveIfOpen = () => {
    if (typeof window !== "undefined" && window.location.pathname === `/chat/${chat.id}`) router.push("/chat");
  };

  const archive = async (on: boolean) => {
    try {
      await chatSend(`/api/chat/threads/${chat.id}`, "PATCH", { archived: on });
      void refresh();
      toast(on ? "Archived. Find it under Archived in the sidebar." : "Back in your chats", { duration: 2000 });
      if (on) leaveIfOpen();
    } catch (e) {
      toastError(e);
    }
  };
  const remove = () => {
    del.remove([chat.id]);
    leaveIfOpen();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" className={cn("text-muted-foreground", className)} aria-label={`More for ${chat.title}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-48">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <Pencil /> Rename…
          </DropdownMenuItem>
          {chat.archived ? (
            <DropdownMenuItem onSelect={() => void archive(false)}>
              <ArchiveRestore /> Unarchive
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => void archive(true)}>
              <Archive /> Archive
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2 /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent className="sm:max-w-[420px]">{renaming && <RenameForm chat={chat} onDone={() => setRenaming(false)} onSaved={refresh} />}</DialogContent>
      </Dialog>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>“{chat.title}” and its messages are removed for good, and its share link stops working. Anything it made stays in your Library. To keep it out of the way instead, archive it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {!chat.archived && (
              <Button variant="outline" onClick={() => (setDeleting(false), void archive(true))}>
                Archive instead
              </Button>
            )}
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function RenameForm({ chat, onDone, onSaved }: { chat: Pick<ChatThreadSummary, "id" | "title">; onDone: () => void; onSaved: () => void }) {
  const id = useId();
  const [title, setTitle] = useState(chat.title);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t || t === chat.title) return onDone();
    setBusy(true);
    try {
      await chatSend(`/api/chat/threads/${chat.id}`, "PATCH", { title: t });
      onSaved();
      onDone();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} className="space-y-4">
      <DialogHeader>
        <DialogTitle className="font-heading text-[24px] font-normal">Rename chat</DialogTitle>
        <DialogDescription className="sr-only">Give this chat a new name.</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor={id}>Name</Label>
        <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} autoFocus onFocus={(e) => e.currentTarget.select()} />
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !title.trim()}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
