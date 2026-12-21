type Language = "de" | "en";

// ?lang=en must come before the hash, e.g. /?lang=en#/worklist.
export const language: Language =
  new URLSearchParams(window.location.search).get("lang") === "en" ? "en" : "de";

interface WorkItem {
  id: string;
  title: string;
  status: string;
  changed: string;
}

// The first item is always defined and is selected by default.
type WorkItems = readonly [WorkItem, ...WorkItem[]];

interface FileNote {
  file: string;
  description: string;
}

interface ChatSample {
  question: string;
  answer: string;
}

export type KnowledgeIcon = "maintenance" | "safety";

interface KnowledgeSection {
  icon: KnowledgeIcon;
  title: string;
  articles: readonly { title: string; text: string }[];
}

const deItems: WorkItems = [
  { id: "PR-1042", title: "Prüfprotokoll Halle 3", status: "Offen", changed: "14.12.2026" },
  { id: "WP-2210", title: "Wartungsplan Förderband B", status: "In Arbeit", changed: "11.12.2026" },
  { id: "LS-2041", title: "Lieferschein 2041", status: "Abgelegt", changed: "02.12.2026" }
];

const enItems: WorkItems = [
  { id: "PR-1042", title: "Inspection report hall 3", status: "Open", changed: "Dec 14, 2026" },
  {
    id: "WP-2210",
    title: "Maintenance plan conveyor B",
    status: "In progress",
    changed: "Dec 11, 2026"
  },
  { id: "LS-2041", title: "Delivery note 2041", status: "Filed", changed: "Dec 2, 2026" }
];

const deFiles: readonly FileNote[] = [
  { file: "app.tsx", description: "Seiten, Pfade und Chat-Schalter" },
  { file: "main.tsx", description: "Einstieg und Startseite" },
  { file: "labels.ts", description: "Texte und Beispieldaten, Englisch mit ?lang=en" },
  { file: "PreviewHost.tsx", description: "Leiste, Kopfzeile, Symbole und Chat-Vorschau" },
  { file: "Worklist.tsx", description: "Liste, Detail und Notizen" },
  { file: "Chat.tsx", description: "Beispielseite Chat, nur bei aktivem Chat" },
  { file: "Knowledge.tsx", description: "Beispielseite Wissen" }
];

const enFiles: readonly FileNote[] = [
  { file: "app.tsx", description: "Pages, paths and chat switch" },
  { file: "main.tsx", description: "Entry point and start page" },
  { file: "labels.ts", description: "Texts and sample data, English with ?lang=en" },
  { file: "PreviewHost.tsx", description: "Rail, header, icons and chat preview" },
  { file: "Worklist.tsx", description: "List, detail and notes" },
  { file: "Chat.tsx", description: "Sample chat page, only when chat is on" },
  { file: "Knowledge.tsx", description: "Sample knowledge page" }
];

const deChat: readonly ChatSample[] = [
  {
    question: "Welche Vorgänge sind noch offen?",
    answer: "Offen ist PR-1042, Prüfprotokoll Halle 3, zuletzt geändert am 14.12.2026."
  },
  {
    question: "Wie füge ich eine eigene Seite hinzu?",
    answer:
      "Komponente anlegen und in app.tsx mit Pfad und Label registrieren. Die Leiste zeigt sie dann automatisch."
  }
];

const enChat: readonly ChatSample[] = [
  {
    question: "Which items are still open?",
    answer: "PR-1042, inspection report hall 3, is open. It was last changed on Dec 14, 2026."
  },
  {
    question: "How do I add my own page?",
    answer:
      "Create a component and register it in app.tsx with a path and label. The rail then shows it automatically."
  }
];

const deKnowledge: readonly KnowledgeSection[] = [
  {
    icon: "maintenance",
    title: "Wartung",
    articles: [
      {
        title: "Förderband schmieren",
        text: "Lager alle 200 Betriebsstunden prüfen und nachschmieren."
      },
      {
        title: "Filter wechseln",
        text: "Luftfilter monatlich tauschen und im Wartungsplan vermerken."
      }
    ]
  },
  {
    icon: "safety",
    title: "Sicherheit",
    articles: [
      {
        title: "Freigabe vor Arbeitsbeginn",
        text: "Anlage abschalten, sichern und die Freigabe im Prüfprotokoll festhalten."
      },
      {
        title: "Störung melden",
        text: "Störungen sofort an die Schichtleitung melden und einen Vorgang anlegen."
      }
    ]
  }
];

const enKnowledge: readonly KnowledgeSection[] = [
  {
    icon: "maintenance",
    title: "Maintenance",
    articles: [
      {
        title: "Lubricate the conveyor",
        text: "Check and lubricate the bearings every 200 operating hours."
      },
      {
        title: "Change filters",
        text: "Replace air filters monthly and record it in the maintenance plan."
      }
    ]
  },
  {
    icon: "safety",
    title: "Safety",
    articles: [
      {
        title: "Clearance before work",
        text: "Switch off and secure the machine, then record the clearance in the inspection report."
      },
      {
        title: "Report a fault",
        text: "Report faults to the shift lead right away and create an item."
      }
    ]
  }
];

const de = {
  app: { name: "Werkbank" },
  user: { displayName: "Beispielnutzer" },
  nav: {
    label: "Hauptnavigation",
    worklist: "Arbeitsliste",
    chat: "Chat",
    knowledge: "Wissen",
    guide: "Anleitung"
  },
  host: {
    previewBadge: "Lokale Vorschau",
    notFoundTitle: "Seite nicht gefunden",
    notFoundText: (path: string) => `Unter „${path}“ ist keine Seite registriert.`,
    toStart: (label: string) => `Zur Startseite: ${label}`,
    chatTitle: "Chat-Vorschau",
    chatHint: "Nur Vorschau. Es wird nichts gesendet.",
    chatType: "Typ",
    chatId: "ID",
    close: "Schließen"
  },
  worklist: {
    title: "Arbeitsliste",
    listTitle: "Vorgänge",
    meta: (id: string, name: string, changed: string) => `${id} · ${name} · ${changed}`,
    note: "Notiz",
    noteHint: "Nur lokal. Wird beim Verlassen der Seite verworfen.",
    openChat: "Im Chat öffnen",
    items: deItems
  },
  chat: {
    hint: "Beispielinhalt. Hier ist kein Chat angebunden, es wird nichts gesendet.",
    samples: deChat
  },
  knowledge: {
    hint: "Beispielinhalte, nur lesbar.",
    sections: deKnowledge
  },
  guide: {
    title: "Anleitung",
    addPage: {
      title: "Seite hinzufügen",
      text: "Komponente anlegen und in app.tsx mit Pfad und Label registrieren. Leiste und Kopfzeile übernehmen das Label, unbekannte Pfade erhalten ein Standardsymbol. Texte stehen in labels.ts."
    },
    chat: {
      title: "Chat",
      text: "openChat ist optional. Ohne ihn erscheint keine Chat-Aktion. Übergeben werden nur Typ und ID. Mit ?chat=off vor dem # sind Chat-Seite und Chat-Aktion deaktiviert."
    },
    filesTitle: "Wo bearbeiten",
    files: deFiles
  }
};

type Labels = typeof de;

const en: Labels = {
  app: { name: "Workbench" },
  user: { displayName: "Sample user" },
  nav: {
    label: "Main navigation",
    worklist: "Worklist",
    chat: "Chat",
    knowledge: "Knowledge",
    guide: "Guide"
  },
  host: {
    previewBadge: "Local preview",
    notFoundTitle: "Page not found",
    notFoundText: (path) => `No page is registered at “${path}”.`,
    toStart: (label) => `Go to start page: ${label}`,
    chatTitle: "Chat preview",
    chatHint: "Preview only. Nothing is sent.",
    chatType: "Type",
    chatId: "ID",
    close: "Close"
  },
  worklist: {
    title: "Worklist",
    listTitle: "Items",
    meta: (id, name, changed) => `${id} · ${name} · ${changed}`,
    note: "Note",
    noteHint: "Local only. Discarded when you leave the page.",
    openChat: "Open in chat",
    items: enItems
  },
  chat: {
    hint: "Sample content. No chat is connected here and nothing is sent.",
    samples: enChat
  },
  knowledge: {
    hint: "Sample content, read-only.",
    sections: enKnowledge
  },
  guide: {
    title: "Guide",
    addPage: {
      title: "Add a page",
      text: "Create a component and register it in app.tsx with a path and label. The rail and header use the label, unknown paths get a default icon. Texts live in labels.ts."
    },
    chat: {
      title: "Chat",
      text: "openChat is optional. Without it, no chat action appears. Only type and ID are passed. Add ?chat=off before the # to disable the chat page and chat action."
    },
    filesTitle: "Where to edit",
    files: enFiles
  }
};

export const labels: Labels = language === "en" ? en : de;
