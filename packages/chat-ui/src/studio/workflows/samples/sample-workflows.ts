import type { LocaleCode } from "@work-shape/catalyst-api-client";
import type { JsonObject, WorkflowManifest, WorkflowStep } from "@work-shape/catalyst-core";
import { OPERATION_EFFECTS } from "@work-shape/catalyst-core";

// Sample Workflows in the file form of the contract, for the samples page, the pictures and
// the browser tests. They are data of a development page and no part of the product.

type Words = Record<LocaleCode, string>;

const say = (locale: LocaleCode, words: Words) => words[locale];

const OBJECT: JsonObject = { type: "object" };

/**
 * What the read of a definition says of an operation step beside the file: whether it reads or
 * changes, what it works on and the `service` of its Connection. Contract need C8.
 */
interface StepReading {
  effect: (typeof OPERATION_EFFECTS)[number];
  source: string;
  service?: string;
}

export interface SampleWorkflow {
  manifest: WorkflowManifest;
  readings: Readonly<Record<string, StepReading>>;
}

const BOOKINGS: StepReading = {
  effect: "reading",
  source: "Bookings",
  service: "accounting-source"
};

function trigger(locale: LocaleCode, cron?: string): WorkflowStep {
  return {
    id: "start",
    type: "trigger",
    name: say(locale, { en: "Start", de: "Start" }),
    triggers:
      cron === undefined ? [{ kind: "manual" }] : [{ kind: "schedule", cron }, { kind: "manual" }]
  };
}

/** The loop over the clients, as `01-read` shows it. */
function clientLoop(locale: LocaleCode): WorkflowStep {
  return {
    id: "each_client",
    type: "loop",
    name: say(locale, { en: "For each client", de: "Für jeden Mandanten" }),
    items: { step: "clients", path: "items" },
    itemName: say(locale, { en: "client", de: "Mandanten" }),
    itemLabel: "name",
    onItemFailure: "continue",
    concurrency: 8,
    steps: [
      {
        id: "bookings",
        type: "operation",
        name: say(locale, { en: "Load the bookings", de: "Buchungen laden" }),
        description: say(locale, {
          en: "Fetches the bookings of the month before.",
          de: "Holt die Buchungen des Vormonats."
        }),
        operation: "connection.bookings.list_bookings",
        input: { client: { ref: { step: "each_client", path: "number" } } }
      },
      {
        id: "check",
        type: "code",
        name: say(locale, { en: "Check the bookings", de: "Buchungen prüfen" }),
        description: say(locale, {
          en: "Checks every booking against twelve rules.",
          de: "Prüft jede Buchung gegen zwölf Regeln."
        }),
        file: "check.ts",
        input: { bookings: { ref: { step: "bookings", path: "items" } } },
        inputSchema: OBJECT,
        outputSchema: OBJECT
      },
      {
        id: "save",
        type: "operation",
        name: say(locale, { en: "Save the findings", de: "Auffälligkeiten speichern" }),
        description: say(locale, { en: "Writes what stands out.", de: "Schreibt, was auffällt." }),
        operation: "data_store.findings.insert",
        input: { rows: { ref: { step: "check", path: "findings" } } }
      }
    ]
  };
}

function loadClients(locale: LocaleCode): WorkflowStep {
  return {
    id: "clients",
    type: "operation",
    name: say(locale, { en: "Load the clients", de: "Mandanten laden" }),
    description: say(locale, {
      en: "Fetches the list of every active client.",
      de: "Holt die Liste aller aktiven Mandanten."
    }),
    operation: "connection.bookings.list_clients",
    input: {}
  };
}

const LOOP_READINGS: Readonly<Record<string, StepReading>> = {
  clients: BOOKINGS,
  bookings: BOOKINGS,
  save: { effect: "changing", source: "Findings" }
};

function base(locale: LocaleCode, id: string, name: Words, description: Words) {
  return {
    id,
    name: say(locale, name),
    description: say(locale, description),
    runAs: "workflow-runner",
    inputs: OBJECT,
    outputs: OBJECT
  };
}

/** "Monthly booking check": the Workflow of the mockups. */
function monthlyCheck(locale: LocaleCode): SampleWorkflow {
  return {
    manifest: {
      ...base(
        locale,
        "monthly-booking-check",
        { en: "Monthly booking check", de: "Monatliche Buchungsprüfung" },
        {
          en: "Checks the bookings of every client each month and keeps what stands out.",
          de: "Prüft jeden Monat die Buchungen aller Mandanten und hält fest, was auffällt."
        }
      ),
      steps: [
        trigger(locale, "0 6 1 * *"),
        loadClients(locale),
        clientLoop(locale),
        {
          id: "summary",
          type: "agent",
          name: say(locale, { en: "Write the summary", de: "Zusammenfassung schreiben" }),
          description: say(locale, {
            en: "Sums up the findings for the tax team.",
            de: "Fasst die Auffälligkeiten für das Steuerteam zusammen."
          }),
          instructions: "summary.md",
          input: { counts: { ref: { step: "each_client", path: "" } } },
          inputSchema: OBJECT,
          outputSchema: OBJECT
        },
        {
          id: "result",
          type: "output",
          name: say(locale, {
            en: "Clients checked and findings",
            de: "Geprüfte Mandanten und Auffälligkeiten"
          }),
          input: { summary: { ref: { step: "summary", path: "text" } } }
        }
      ]
    },
    readings: LOOP_READINGS
  };
}

/**
 * A Workflow with every structure: a loop, a condition with two paths, a parallel block and a
 * step that starts another Workflow. No engine runs `condition` and `parallel` yet.
 */
function quarterClose(locale: LocaleCode): SampleWorkflow {
  return {
    manifest: {
      ...base(
        locale,
        "quarter-close",
        { en: "Quarter close", de: "Quartalsabschluss" },
        {
          en: "Checks every client, then reminds the ones with open findings and files the rest.",
          de: "Prüft jeden Mandanten, erinnert die mit offenen Auffälligkeiten und legt den Rest ab."
        }
      ),
      steps: [
        trigger(locale, "30 7 * * 1"),
        loadClients(locale),
        clientLoop(locale),
        {
          id: "any_findings",
          type: "condition",
          name: say(locale, { en: "Any findings?", de: "Gibt es Auffälligkeiten?" }),
          description: say(locale, {
            en: "Looks whether a client has open findings.",
            de: "Schaut, ob ein Mandant offene Auffälligkeiten hat."
          }),
          when: { ref: { step: "each_client", path: "failed" }, op: "greater_than", value: 0 },
          then: [
            {
              id: "at_once",
              type: "parallel",
              name: say(locale, { en: "At the same time", de: "Gleichzeitig" }),
              branches: [
                {
                  id: "team",
                  name: say(locale, { en: "Tax team", de: "Steuerteam" }),
                  steps: [
                    {
                      id: "tell_team",
                      type: "notify",
                      name: say(locale, { en: "Tell the tax team", de: "Steuerteam informieren" }),
                      description: say(locale, {
                        en: "Puts the list of findings in the team's Inbox.",
                        de: "Legt die Liste der Auffälligkeiten in die Inbox des Teams."
                      }),
                      to: { users: ["sample-reviewer"] },
                      channels: ["inbox"],
                      title: { value: "Review ready" },
                      text: { value: "Open the run to review its findings." }
                    }
                  ]
                },
                {
                  id: "clients",
                  name: say(locale, { en: "Clients", de: "Mandanten" }),
                  steps: [
                    {
                      id: "remind",
                      type: "workflow",
                      name: say(locale, { en: "Send reminders", de: "Erinnerungen senden" }),
                      description: say(locale, {
                        en: "Reminds every client with open findings.",
                        de: "Erinnert jeden Mandanten mit offenen Auffälligkeiten."
                      }),
                      workflow: "send-reminders",
                      input: {}
                    }
                  ]
                }
              ]
            }
          ],
          else: [
            {
              id: "file",
              type: "operation",
              name: say(locale, { en: "File the quarter", de: "Quartal ablegen" }),
              description: say(locale, {
                en: "Marks the quarter as checked without findings.",
                de: "Markiert das Quartal als ohne Auffälligkeiten geprüft."
              }),
              operation: "data_store.quarters.insert",
              input: {}
            }
          ]
        },
        {
          id: "result",
          type: "output",
          name: say(locale, { en: "Quarter closed", de: "Quartal abgeschlossen" }),
          input: {}
        }
      ]
    },
    readings: { ...LOOP_READINGS, file: { effect: "changing", source: "Quarters" } }
  };
}

/** An analysis step of "Monthly analysis": an AI step that reads the bookings. */
function analysis(locale: LocaleCode, id: string, name: Words, description: Words): WorkflowStep {
  return {
    id,
    type: "agent",
    name: say(locale, name),
    description: say(locale, description),
    instructions: `${id}.md`,
    input: { bookings: { ref: { step: "load", path: "items" } } },
    inputSchema: OBJECT,
    outputSchema: OBJECT
  };
}

/** A notice to the tax team, as the paths of the risk fork send it. */
function tell(locale: LocaleCode, id: string, name: Words): WorkflowStep {
  return {
    id,
    type: "notify",
    name: say(locale, name),
    to: { users: ["sample-reviewer"] },
    channels: ["inbox"],
    title: { value: "Analysis ready" },
    text: { value: "Open the run to read the analysis." }
  };
}

/**
 * "Monthly analysis": one load step, three analyses at the same time, one of them two steps
 * long, and a fork of three ways by the risk they found: the Workflow of the run view's
 * timeline (T31), where the reader sees which analyses ran together and which took longest.
 */
function monthlyAnalysis(locale: LocaleCode): SampleWorkflow {
  return {
    manifest: {
      ...base(
        locale,
        "monthly-analysis",
        { en: "Monthly analysis", de: "Monatsanalyse" },
        {
          en: "Loads the month's bookings, analyses revenue, costs and risks at the same time and tells the tax team.",
          de: "Lädt die Buchungen des Monats, analysiert Umsatz, Kosten und Risiken gleichzeitig und informiert das Steuerteam."
        }
      ),
      steps: [
        trigger(locale, "0 7 2 * *"),
        {
          id: "load",
          type: "operation",
          name: say(locale, { en: "Load the bookings", de: "Buchungen laden" }),
          description: say(locale, {
            en: "Fetches every booking of the month before.",
            de: "Holt alle Buchungen des Vormonats."
          }),
          operation: "connection.bookings.list_bookings",
          input: {}
        },
        {
          id: "analyses",
          type: "parallel",
          name: say(locale, { en: "Analyses", de: "Analysen" }),
          branches: [
            {
              id: "revenue",
              name: say(locale, { en: "Revenue", de: "Umsatz" }),
              steps: [
                analysis(
                  locale,
                  "revenue_trend",
                  { en: "Analyse the revenue", de: "Umsatz analysieren" },
                  {
                    en: "Compares the revenue with the months before.",
                    de: "Vergleicht den Umsatz mit den Vormonaten."
                  }
                )
              ]
            },
            {
              id: "costs",
              name: say(locale, { en: "Costs", de: "Kosten" }),
              steps: [
                {
                  id: "cost_groups",
                  type: "code",
                  name: say(locale, { en: "Group the costs", de: "Kosten gruppieren" }),
                  description: say(locale, {
                    en: "Sums the costs per account.",
                    de: "Summiert die Kosten je Konto."
                  }),
                  file: "groups.ts",
                  input: { bookings: { ref: { step: "load", path: "items" } } },
                  inputSchema: OBJECT,
                  outputSchema: OBJECT
                },
                analysis(
                  locale,
                  "cost_outliers",
                  { en: "Find outliers", de: "Ausreißer finden" },
                  {
                    en: "Looks for costs far from the usual.",
                    de: "Sucht Kosten, die weit vom Üblichen abweichen."
                  }
                )
              ]
            },
            {
              id: "risks",
              name: say(locale, { en: "Risks", de: "Risiken" }),
              steps: [
                analysis(
                  locale,
                  "risk_rating",
                  { en: "Rate the risks", de: "Risiken bewerten" },
                  {
                    en: "Rates how risky the month's bookings are.",
                    de: "Bewertet, wie riskant die Buchungen des Monats sind."
                  }
                )
              ]
            }
          ]
        },
        {
          id: "high_risk",
          type: "condition",
          name: say(locale, { en: "High risk?", de: "Hohes Risiko?" }),
          when: { ref: { step: "analyses", path: "risks.level" }, op: "equals", value: "high" },
          then: [tell(locale, "warn_team", { en: "Warn the tax team", de: "Steuerteam warnen" })],
          else: [
            {
              id: "medium_risk",
              type: "condition",
              name: say(locale, { en: "Medium risk?", de: "Mittleres Risiko?" }),
              when: {
                ref: { step: "analyses", path: "risks.level" },
                op: "equals",
                value: "medium"
              },
              then: [
                tell(locale, "mark_review", {
                  en: "Mark for review",
                  de: "Zur Prüfung vormerken"
                })
              ],
              else: []
            }
          ]
        },
        {
          id: "result",
          type: "output",
          name: say(locale, { en: "Analysis of the month", de: "Analyse des Monats" }),
          input: {}
        }
      ]
    },
    readings: { load: BOOKINGS }
  };
}

/** The Workflow a step of "Quarter close" starts. */
function sendReminders(locale: LocaleCode): SampleWorkflow {
  return {
    manifest: {
      ...base(
        locale,
        "send-reminders",
        { en: "Send reminders", de: "Erinnerungen senden" },
        {
          en: "Writes to every client with open findings.",
          de: "Schreibt jedem Mandanten mit offenen Auffälligkeiten."
        }
      ),
      steps: [
        {
          id: "start",
          type: "trigger",
          name: say(locale, { en: "Start", de: "Start" }),
          triggers: [{ kind: "parent" }, { kind: "manual" }]
        },
        {
          id: "open_findings",
          type: "operation",
          name: say(locale, { en: "Load the open findings", de: "Offene Auffälligkeiten laden" }),
          description: say(locale, {
            en: "Reads the findings nobody has answered.",
            de: "Liest die Auffälligkeiten, auf die niemand geantwortet hat."
          }),
          operation: "data_store.findings.query",
          input: {}
        },
        {
          id: "mail",
          type: "notify",
          name: say(locale, { en: "Write to the client", de: "Mandanten anschreiben" }),
          description: say(locale, {
            en: "Sends a notice count and an Inbox link to the reviewer.",
            de: "Sendet eine Mitteilungsanzahl und einen Inbox-Link an die prüfende Person."
          }),
          to: { users: ["sample-reviewer"] },
          channels: ["inbox", "mail"],
          title: { value: "Review ready" },
          text: { value: "Open the run to review what is pending." }
        },
        {
          id: "result",
          type: "output",
          name: say(locale, { en: "Reminders sent", de: "Erinnerungen gesendet" }),
          input: {}
        }
      ]
    },
    readings: { open_findings: { effect: "reading", source: "Findings" } }
  };
}

/** "New client": a person decides whether the details hold, and each decision has its path. */
function newClient(locale: LocaleCode): SampleWorkflow {
  return {
    manifest: {
      ...base(
        locale,
        "new-client",
        { en: "New client", de: "Neuer Mandant" },
        {
          en: "Checks the details of a new client and asks whoever is responsible to release them.",
          de: "Prüft die Angaben eines neuen Mandanten und bittet die zuständige Person um die Freigabe."
        }
      ),
      steps: [
        trigger(locale),
        {
          id: "details",
          type: "operation",
          name: say(locale, { en: "Read the details", de: "Angaben lesen" }),
          operation: "data_store.clients.query",
          input: {}
        },
        {
          id: "release",
          type: "approval",
          name: say(locale, { en: "Release the client", de: "Mandanten freigeben" }),
          to: { user: { ref: { step: "details", path: "responsible" } } },
          about: { dataStore: "clients" },
          text: {
            value: say(locale, { en: "Are the details right?", de: "Stimmen die Angaben?" })
          },
          input: { Name: { ref: { step: "details", path: "name" } } }
        },
        {
          id: "released",
          type: "condition",
          name: say(locale, { en: "Released?", de: "Freigegeben?" }),
          when: { ref: { step: "release", path: "decision" }, op: "equals", value: "approved" },
          then: [
            {
              id: "open",
              type: "operation",
              name: say(locale, { en: "Open the client file", de: "Mandantenakte anlegen" }),
              operation: "data_store.clients.insert",
              input: {}
            }
          ],
          else: [tell(locale, "ask_again", { en: "Ask for corrections", de: "Rückfrage stellen" })]
        },
        {
          id: "result",
          type: "output",
          name: say(locale, { en: "Client released", de: "Mandant freigegeben" }),
          input: {}
        }
      ]
    },
    readings: {
      details: { effect: "reading", source: "Clients" },
      open: { effect: "changing", source: "Clients" }
    }
  };
}

/** A Workflow without a step: what a builder has just created. */
function emptyDraft(locale: LocaleCode): SampleWorkflow {
  return {
    manifest: {
      ...base(
        locale,
        "new-workflow",
        { en: "New workflow", de: "Neuer Workflow" },
        { en: "Nothing here yet.", de: "Noch nichts hier." }
      ),
      steps: []
    },
    readings: {}
  };
}

/** The sample Workflows in one language, in the order of the list. */
export function sampleWorkflows(locale: LocaleCode): readonly SampleWorkflow[] {
  return [
    monthlyCheck(locale),
    quarterClose(locale),
    monthlyAnalysis(locale),
    sendReminders(locale),
    newClient(locale),
    emptyDraft(locale)
  ];
}
