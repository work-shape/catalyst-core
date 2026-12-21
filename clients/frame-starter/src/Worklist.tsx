import { useState } from "react";
import { MessageSquare } from "lucide-react";
import type { CatalystPageProps } from "@work-shape/catalyst-frame";
import { Badge, Button, Textarea } from "@work-shape/catalyst-ui";
import { labels } from "./labels";

const text = labels.worklist;
const { items } = text;
const [firstItem] = items;

const noteId = "worklist-note";
const noteHintId = "worklist-note-hint";
const listTitleId = "worklist-list-title";

export function Worklist({ user, openChat, closeChat }: CatalystPageProps) {
  const [selectedId, setSelectedId] = useState(firstItem.id);
  // Notes live only in this page's state and are gone once the page unmounts.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const selected = items.find((item) => item.id === selectedId) ?? firstItem;

  function select(id: string) {
    if (id === selectedId) {
      return;
    }
    closeChat?.();
    setSelectedId(id);
  }

  return (
    <div className="flex flex-1 flex-col md:flex-row">
      <section
        aria-labelledby={listTitleId}
        className="border-b border-border md:w-72 md:shrink-0 md:border-r md:border-b-0 lg:w-80"
      >
        <h2 id={listTitleId} className="px-4 pt-4 pb-2 text-label text-muted-foreground sm:px-6">
          {text.listTitle}
        </h2>
        <ul aria-label={text.listTitle} className="grid gap-1 px-2 pb-3 sm:px-4">
          {items.map((item) => {
            const isSelected = item.id === selected.id;
            return (
              <li key={item.id}>
                <Button
                  variant="ghost"
                  aria-pressed={isSelected}
                  onClick={() => select(item.id)}
                  className={`h-auto w-full justify-between gap-3 rounded-md px-3 py-2.5 text-left whitespace-normal ${isSelected ? "bg-state-selected" : ""}`}
                >
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-balance break-words">{item.title}</span>
                    <span className="text-caption text-muted-foreground">{item.id}</span>
                  </span>
                  <Badge appearance="outline" size="sm">
                    {item.status}
                  </Badge>
                </Button>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="grid min-w-0 flex-1 content-start gap-6 p-4 sm:p-6 lg:p-8">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-title-lg">{selected.title}</h2>
            <Badge appearance="outline" size="sm">
              {selected.status}
            </Badge>
          </div>
          <p className="text-caption text-muted-foreground">
            {text.meta(selected.id, user.displayName, selected.changed)}
          </p>
        </div>
        <div className="grid max-w-3xl gap-2">
          <label htmlFor={noteId} className="text-label">
            {text.note}
          </label>
          <Textarea
            id={noteId}
            rows={8}
            aria-describedby={noteHintId}
            value={notes[selected.id] ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              const id = selected.id;
              setNotes((current) => ({ ...current, [id]: value }));
            }}
          />
          <p id={noteHintId} className="text-caption text-muted-foreground">
            {text.noteHint}
          </p>
        </div>
        {openChat === undefined ? null : (
          <Button
            variant="secondary"
            className="justify-self-start"
            onClick={() => openChat({ type: "vorgang", id: selected.id })}
          >
            <MessageSquare aria-hidden={true} />
            {text.openChat}
          </Button>
        )}
      </section>
    </div>
  );
}
