import type { AreaPageProps } from "@work-shape/catalyst-frame";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  List,
  ListRow,
  Page,
  PageHeader,
  PageHeaderBack,
  Textarea
} from "@work-shape/catalyst-ui";
import { useState } from "react";

const texts = {
  de: {
    title: "Arbeitsliste",
    description: "Drei Beispiele. Echte Seiten lesen aus dem eigenen Backend.",
    back: "Zurück zur Arbeitsliste",
    missing: "Diesen Vorgang gibt es nicht.",
    note: "Notiz",
    noteHint: "Nur in dieser Vorschau. Nach dem Neuladen ist sie weg.",
    save: "Speichern"
  },
  en: {
    title: "Worklist",
    description: "Three samples. Real pages read from your own backend.",
    back: "Back to the worklist",
    missing: "This item does not exist.",
    note: "Note",
    noteHint: "Only in this preview. It is gone after a reload.",
    save: "Save"
  }
};

const items = [
  {
    id: "PR-1042",
    title: { de: "Prüfprotokoll Halle 3", en: "Inspection report hall 3" },
    state: { de: "Offen", en: "Open" }
  },
  {
    id: "WP-2210",
    title: { de: "Wartungsplan Förderband B", en: "Maintenance plan conveyor B" },
    state: { de: "In Arbeit", en: "In progress" }
  },
  {
    id: "LS-2041",
    title: { de: "Lieferschein 2041", en: "Delivery note 2041" },
    state: { de: "Abgelegt", en: "Filed" }
  }
];

const savedNotes = new Map<string, string>();

export function Worklist({ locale, linkTo }: AreaPageProps) {
  const text = texts[locale];
  return (
    <Page>
      <PageHeader title={text.title} description={text.description} />
      <List aria-label={text.title}>
        {items.map((item) => (
          <ListRow
            key={item.id}
            title={item.title[locale]}
            description={item.id}
            chips={<Badge appearance="outline">{item.state[locale]}</Badge>}
            link={<a {...linkTo(`/items/${item.id}`)} />}
          />
        ))}
      </List>
    </Page>
  );
}

/** One record. The shell mounts it anew for each `id`, so its state belongs to that record. */
export function WorkItem({ locale, params, linkTo, setUnsaved }: AreaPageProps) {
  const text = texts[locale];
  const id = params.id ?? "";
  const [note, setNote] = useState(savedNotes.get(id) ?? "");
  const item = items.find((candidate) => candidate.id === id);
  return (
    <Page
      width="narrow"
      header={
        <PageHeader
          variant="detail"
          back={
            <PageHeaderBack label={text.back} {...linkTo("/")}>
              {text.title}
            </PageHeaderBack>
          }
          title={item?.title[locale] ?? id}
          state={item ? <Badge appearance="outline">{item.state[locale]}</Badge> : undefined}
        />
      }
    >
      {item ? (
        <form
          className="grid justify-items-start gap-4 pt-6"
          onSubmit={(event) => {
            event.preventDefault();
            savedNotes.set(id, note);
            setUnsaved(false);
          }}
        >
          <Field label={text.note} hint={text.noteHint} className="w-full">
            <Textarea
              rows={6}
              value={note}
              onChange={(event) => {
                setNote(event.currentTarget.value);
                setUnsaved(event.currentTarget.value !== (savedNotes.get(id) ?? ""));
              }}
            />
          </Field>
          <Button type="submit">{text.save}</Button>
        </form>
      ) : (
        <EmptyState>{text.missing}</EmptyState>
      )}
    </Page>
  );
}
