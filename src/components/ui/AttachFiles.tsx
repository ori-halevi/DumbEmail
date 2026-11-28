"use client";

import { useRef, useState } from "react";
import { File as FileIcon, X } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";
import { formatBytes } from "@/lib/utils";

// Staging files for the composers that are NOT the chat's.
//
// The chat composer has its own picker — gallery, camera, files, in a bottom
// sheet — because that is where attaching happens all day and the extra step
// of choosing a source pays for itself there. The new-conversation forms get
// this one instead: one button, the OS dialog, and the same cap, because a
// first message with a file in it should not have to wait for the other
// picker to be refactored out of ChatScreen.
//
// The cap is the send route's, not a guess: past it the request is rejected
// and the person is told nothing useful, so the files are refused here, by
// name, before anything is sent.
const MAX_ATTACH_BYTES = 18 * 1024 * 1024;
const MAX_ATTACH_LABEL = "18MB";

export function useAttachments() {
  const t = useT();
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function pick(list: FileList | null) {
    if (!list || !list.length) return;
    let running = files.reduce((n, f) => n + f.size, 0);
    const accepted: File[] = [];
    for (const f of Array.from(list)) {
      if (running + f.size > MAX_ATTACH_BYTES) {
        setError(t("chats.attachTooLargeMany", { count: 1, max: MAX_ATTACH_LABEL }));
        break;
      }
      running += f.size;
      accepted.push(f);
    }
    if (accepted.length) {
      setError(null);
      setFiles((prev) => [...prev, ...accepted]);
    }
  }

  return {
    files,
    setFiles,
    error,
    inputRef,
    pick,
    open: () => inputRef.current?.click(),
    remove: (i: number) => setFiles((prev) => prev.filter((_, j) => j !== i)),
  };
}

/** The hidden input the button opens. Rendered once, next to the composer. */
export function AttachInput({
  inputRef,
  onPick,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (list: FileList | null) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      hidden
      onChange={(e) => {
        onPick(e.target.files);
        // Cleared so picking the SAME file twice still fires a change.
        e.target.value = "";
      }}
    />
  );
}

/** What is staged, and the way to take one back off. */
export function AttachStrip({
  files,
  onRemove,
}: {
  files: File[];
  onRemove: (index: number) => void;
}) {
  const t = useT();
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 py-1.5">
      {files.map((f, i) => (
        <div
          key={`${f.name}-${i}`}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[0.75rem]"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        >
          <FileIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
          <span className="max-w-[140px] truncate" dir="auto">
            {f.name}
          </span>
          <span style={{ color: "var(--muted)" }}>{formatBytes(f.size)}</span>
          <button type="button" onClick={() => onRemove(i)} aria-label={t("chat.removeFile")}>
            <X className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
          </button>
        </div>
      ))}
    </div>
  );
}
