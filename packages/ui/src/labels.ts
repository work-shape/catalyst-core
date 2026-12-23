/**
 * The generic texts library components show or announce by themselves. Text that names an
 * object, such as an icon button's label, is a prop of the component that shows it.
 */
export interface UiLabels {
  changeNew: string;
  changeChanged: string;
  changeRemoved: string;
  changeUnsaved: string;
  valueSource: string;
  valueFixed: string;
  valuePicked: string;
  chooseValue: string;
  fieldName: string;
  fieldTitle: string;
  /** A field of a list that has no title yet, before its number. */
  field: string;
  fieldKey: string;
  fieldKind: string;
  fieldDescription: string;
  addField: string;
  moveUp: string;
  moveDown: string;
  scheduleFrequency: string;
  scheduleHour: string;
  scheduleDay: string;
  scheduleWeekday: string;
  scheduleWeek: string;
  scheduleMonth: string;
  scheduleTime: string;
  scheduleMinute: string;
  scheduleZone: string;
  scheduleDays: string;
  scheduleMonthDay: string;
  monday: string;
  tuesday: string;
  wednesday: string;
  thursday: string;
  friday: string;
  saturday: string;
  sunday: string;
  fieldChoices: string;
  fieldChoice: string;
  addChoice: string;
  /** A zone by its city, where `{city}` stands for the city: "{city} time". */
  scheduleZoneCity: string;
  scheduleZoneUtc: string;
  scheduleZoneChoose: string;
  scheduleZoneInvalid: string;
  moveHere: string;
  close: string;
  /** The arrows of a `Lightbox`: to the picture before and after. */
  previous: string;
  next: string;
  cancel: string;
  dismiss: string;
  remove: string;
  clear: string;
  search: string;
  noResults: string;
  loading: string;
  copy: string;
  copied: string;
  /** Beside the switch of a `CodeFile` that breaks long lines. */
  wrapLines: string;
  /** The button of a `PasswordInput`, while the password is hidden and while it shows. */
  passwordShow: string;
  passwordHide: string;
  showMore: string;
  showLess: string;
  expand: string;
  collapse: string;
  required: string;
  optional: string;
  /** What the marker of a `Step` in this state says to someone who does not see it. */
  stateQueued: string;
  stateRunning: string;
  stateWaiting: string;
  stateDone: string;
  /** A repeated part of a graph that ended with some of its entries failed. */
  stateDoneWithFailures: string;
  stateFailed: string;
  stateCancelled: string;
  stateLimitReached: string;
  /** A part of a graph that was not reached or lies on a path that was not taken. */
  stateSkipped: string;
  /** A step that was under way when its run was stopped. */
  stateStopped: string;
  /** What a `TargetBadge` says of a call: made for real, made against a test target, simulated. */
  targetLive: string;
  targetTest: string;
  targetSimulated: string;
  /** The button of `RunLiveOnce`. */
  runLiveOnce: string;
  /** The first line of a `DraftHeader`: what a call of a draft does. */
  draftSimulates: string;
  /** A test target a `DraftHeader` names, where `{name}` stands for the asset's name. */
  draftTestCopy: string;
  draftTestCredential: string;
  /** The live revision line of a `DraftHeader`: `{version}`, `{name}` and `{date}` are filled in. */
  draftNotPublished: string;
  draftLive: string;
  draftLiveBy: string;
  draftLiveOn: string;
  draftLiveByOn: string;
  /** What a `TextDiff` says of a line to someone who does not see its colour and sign. */
  diffAdded: string;
  diffRemoved: string;
  /** The fold of a `TextDiff` over lines both texts hold, where `{count}` stands for their number. */
  diffUnchangedOne: string;
  diffUnchangedMany: string;
  /** A `TextDiff` of two texts that hold the same lines. */
  diffSame: string;
  /** Names a `TextVersionSwitch`, where `{label}` stands for the field's label. */
  versionOf: string;
  /** The versions of a field's text a `TextVersionSwitch` offers and a `VersionedText` shows. */
  versionDraft: string;
  versionLive: string;
  versionChanges: string;
  /** The controls of a `FlowCanvas`. */
  flowZoomIn: string;
  flowZoomOut: string;
  flowFit: string;
  flowTidy: string;
  /** Names the small picture of the whole graph. */
  flowMinimap: string;
  /** In the box of a canvas whose engine could not be loaded. */
  flowLoadFailed: string;
  /** What a count beside a label says to someone who does not see it, for one and for more. */
  countOne: string;
  /** `{count}` stands for the number. */
  countMany: string;
  /** Under a chart that drew only the first rows or series of its data. */
  chartTruncated: string;
  /** In the box of a chart whose engine could not be loaded. */
  chartLoadFailed: string;
  /** Names a `PageOutline`: the list of the sections of the page it stands on. */
  onThisPage: string;
  /** Said of a section a `PageOutline` marks because a field in it has an error. */
  sectionHasError: string;
  /** Names the "…" button of a `PageHeader`, whose menu holds the actions the row has no room for. */
  moreActions: string;
  /** The button of a `LoadError` that reads again what could not be loaded. */
  tryAgain: string;
  /** What a dialog or a row says of an action that failed without a sentence of its own. */
  actionFailed: string;
  /** The rows of a `MailPreview`. */
  mailFrom: string;
  mailTo: string;
  mailCc: string;
  mailBcc: string;
  mailSubject: string;
  /** Before the subject of a test mail, which went to the tester alone. */
  mailTestPrefix: string;
  /** Over the list of whom a test mail would have reached. */
  mailTestIntended: string;
  /** In a `MailPreview` that has no mail yet. */
  mailEmpty: string;
  /** What a `RecipientField` chip is, said to someone who does not see its icon. */
  recipientPerson: string;
  recipientWorkspace: string;
  recipientAddress: string;
  /** The button of a `RecipientField` that picks people and workspaces. */
  recipientAdd: string;
  recipientPeople: string;
  recipientWorkspaces: string;
  /** What the typing place of a `RecipientField` takes. */
  recipientTypeAddress: string;
  /** Under a `RecipientField` whose value from a step takes the field alone. */
  recipientPickedAlone: string;
  /** The button of a `TemplateTextField` and a `RecipientField` that puts in a value of a step. */
  insertValue: string;
}

export const uiLabelsEn: UiLabels = {
  fieldChoices: "Choices",
  fieldChoice: "Choice",
  addChoice: "Add choice",
  scheduleZoneCity: "{city} time",
  scheduleZoneUtc: "UTC",
  scheduleZoneChoose: "Choose a time zone",
  scheduleZoneInvalid: "Choose a time zone from the list.",
  moveHere: "Move here",

  changeNew: "New",
  changeChanged: "Changed",
  changeRemoved: "Removed",
  changeUnsaved: "Not saved",
  valueSource: "Value source",
  valueFixed: "Fixed",
  valuePicked: "From a step",
  chooseValue: "Choose a value",
  fieldName: "Name",
  fieldTitle: "Title",
  field: "Field",
  fieldKey: "Key",
  fieldKind: "Kind",
  fieldDescription: "Description",
  addField: "Add field",
  moveUp: "Move up",
  moveDown: "Move down",
  scheduleFrequency: "Repeats",
  scheduleHour: "Every hour",
  scheduleDay: "Every day",
  scheduleWeekday: "Every weekday",
  scheduleWeek: "Every week",
  scheduleMonth: "Every month",
  scheduleTime: "At",
  scheduleMinute: "Minute of the hour",
  scheduleZone: "Time zone",
  scheduleDays: "On these days",
  scheduleMonthDay: "Day of the month",
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
  saturday: "Saturday",
  sunday: "Sunday",

  close: "Close",
  previous: "Previous",
  next: "Next",
  cancel: "Cancel",
  dismiss: "Dismiss",
  remove: "Remove",
  clear: "Clear",
  search: "Search",
  noResults: "No results",
  loading: "Loading",
  copy: "Copy",
  copied: "Copied",
  wrapLines: "Wrap lines",
  passwordShow: "Show password",
  passwordHide: "Hide password",
  showMore: "Show more",
  showLess: "Show less",
  expand: "Expand",
  collapse: "Collapse",
  required: "Required",
  optional: "Optional",
  stateQueued: "Queued",
  stateRunning: "Running",
  stateWaiting: "Waiting",
  stateDone: "Done",
  stateDoneWithFailures: "Done with failures",
  stateFailed: "Failed",
  stateCancelled: "Cancelled",
  stateLimitReached: "Limit reached",
  stateSkipped: "Skipped",
  stateStopped: "Stopped",
  targetLive: "Live",
  targetTest: "Test",
  targetSimulated: "Simulated",
  runLiveOnce: "Run live once",
  draftSimulates: "Draft · reads live data · changes are simulated",
  draftTestCopy: "{name}: test copy",
  draftTestCredential: "{name}: test credential",
  draftNotPublished: "Not published yet",
  draftLive: "Live: version {version}",
  draftLiveBy: "Live: version {version}, published by {name}",
  draftLiveOn: "Live: version {version}, published on {date}",
  draftLiveByOn: "Live: version {version}, published by {name} on {date}",
  diffAdded: "Added",
  diffRemoved: "Removed",
  diffUnchangedOne: "1 unchanged line",
  diffUnchangedMany: "{count} unchanged lines",
  diffSame: "No differences.",
  versionOf: "{label}: version shown",
  versionDraft: "Draft",
  versionLive: "Live",
  versionChanges: "Changes",
  flowZoomIn: "Zoom in",
  flowZoomOut: "Zoom out",
  flowFit: "Show everything",
  flowTidy: "Tidy up",
  flowMinimap: "Overview",
  flowLoadFailed: "The canvas could not be loaded.",
  countOne: "1 item",
  countMany: "{count} items",
  chartTruncated: "Only part of the data is shown.",
  chartLoadFailed: "The chart could not be loaded.",
  onThisPage: "On this page",
  sectionHasError: "Has an error",
  moreActions: "More actions",
  tryAgain: "Try again",
  actionFailed: "That did not work. Try again.",
  mailFrom: "From",
  mailTo: "To",
  mailCc: "Cc",
  mailBcc: "Bcc",
  mailSubject: "Subject",
  mailTestPrefix: "[Test]",
  mailTestIntended: "Would have gone to",
  mailEmpty: "No mail to show yet.",
  recipientPerson: "Person",
  recipientWorkspace: "Workspace",
  recipientAddress: "Address",
  recipientAdd: "Add people",
  recipientPeople: "People",
  recipientWorkspaces: "Workspaces",
  recipientTypeAddress: "Type an address",
  recipientPickedAlone: "A value from a step takes this field alone.",
  insertValue: "Insert a value"
};

export const uiLabelsDe: UiLabels = {
  fieldChoices: "Auswahlwerte",
  fieldChoice: "Auswahlwert",
  addChoice: "Auswahlwert hinzufügen",
  scheduleZoneCity: "Ortszeit {city}",
  scheduleZoneUtc: "UTC",
  scheduleZoneChoose: "Zeitzone auswählen",
  scheduleZoneInvalid: "Wähle eine Zeitzone aus der Liste.",
  moveHere: "Hierher verschieben",

  changeNew: "Neu",
  changeChanged: "Geändert",
  changeRemoved: "Entfernt",
  changeUnsaved: "Nicht gespeichert",
  valueSource: "Wertquelle",
  valueFixed: "Fest",
  valuePicked: "Aus einem Schritt",
  chooseValue: "Wert auswählen",
  fieldName: "Name",
  fieldTitle: "Titel",
  field: "Feld",
  fieldKey: "Schlüssel",
  fieldKind: "Art",
  fieldDescription: "Beschreibung",
  addField: "Feld hinzufügen",
  moveUp: "Nach oben",
  moveDown: "Nach unten",
  scheduleFrequency: "Wiederholt sich",
  scheduleHour: "Jede Stunde",
  scheduleDay: "Jeden Tag",
  scheduleWeekday: "Montag bis Freitag",
  scheduleWeek: "Jede Woche",
  scheduleMonth: "Jeden Monat",
  scheduleTime: "Um",
  scheduleMinute: "Minute der Stunde",
  scheduleZone: "Zeitzone",
  scheduleDays: "An diesen Tagen",
  scheduleMonthDay: "Tag des Monats",
  monday: "Montag",
  tuesday: "Dienstag",
  wednesday: "Mittwoch",
  thursday: "Donnerstag",
  friday: "Freitag",
  saturday: "Samstag",
  sunday: "Sonntag",

  close: "Schließen",
  previous: "Zurück",
  next: "Weiter",
  cancel: "Abbrechen",
  dismiss: "Ausblenden",
  remove: "Entfernen",
  clear: "Leeren",
  search: "Suchen",
  noResults: "Keine Ergebnisse",
  loading: "Lädt",
  copy: "Kopieren",
  copied: "Kopiert",
  wrapLines: "Zeilen umbrechen",
  passwordShow: "Passwort anzeigen",
  passwordHide: "Passwort verbergen",
  showMore: "Mehr anzeigen",
  showLess: "Weniger anzeigen",
  expand: "Aufklappen",
  collapse: "Zuklappen",
  required: "Pflichtfeld",
  optional: "Optional",
  stateQueued: "Wartet auf den Start",
  stateRunning: "Läuft",
  stateWaiting: "Wartet",
  stateDone: "Fertig",
  stateDoneWithFailures: "Fertig mit Fehlern",
  stateFailed: "Fehlgeschlagen",
  stateCancelled: "Abgebrochen",
  stateLimitReached: "Limit erreicht",
  stateSkipped: "Übersprungen",
  stateStopped: "Angehalten",
  targetLive: "Live",
  targetTest: "Test",
  targetSimulated: "Simuliert",
  runLiveOnce: "Einmal live ausführen",
  draftSimulates: "Entwurf · liest Live-Daten · Änderungen werden simuliert",
  draftTestCopy: "{name}: Testkopie",
  draftTestCredential: "{name}: Test-Zugang",
  draftNotPublished: "Noch nicht veröffentlicht",
  draftLive: "Live: Version {version}",
  draftLiveBy: "Live: Version {version}, veröffentlicht von {name}",
  draftLiveOn: "Live: Version {version}, veröffentlicht am {date}",
  draftLiveByOn: "Live: Version {version}, veröffentlicht von {name} am {date}",
  diffAdded: "Hinzugefügt",
  diffRemoved: "Entfernt",
  diffUnchangedOne: "1 unveränderte Zeile",
  diffUnchangedMany: "{count} unveränderte Zeilen",
  diffSame: "Keine Unterschiede.",
  versionOf: "{label}: gezeigte Fassung",
  versionDraft: "Entwurf",
  versionLive: "Live",
  versionChanges: "Unterschiede",
  flowZoomIn: "Vergrößern",
  flowZoomOut: "Verkleinern",
  flowFit: "Alles zeigen",
  flowTidy: "Aufräumen",
  flowMinimap: "Übersicht",
  flowLoadFailed: "Die Ansicht konnte nicht geladen werden.",
  countOne: "1 Eintrag",
  countMany: "{count} Einträge",
  chartTruncated: "Nur ein Teil der Daten wird angezeigt.",
  chartLoadFailed: "Das Diagramm konnte nicht geladen werden.",
  onThisPage: "Auf dieser Seite",
  sectionHasError: "Enthält einen Fehler",
  moreActions: "Weitere Aktionen",
  tryAgain: "Erneut versuchen",
  actionFailed: "Das hat nicht geklappt. Versuche es erneut.",
  mailFrom: "Von",
  mailTo: "An",
  mailCc: "Cc",
  mailBcc: "Bcc",
  mailSubject: "Betreff",
  mailTestPrefix: "[Test]",
  mailTestIntended: "Wäre gegangen an",
  mailEmpty: "Noch keine E-Mail zum Anzeigen.",
  recipientPerson: "Person",
  recipientWorkspace: "Workspace",
  recipientAddress: "Adresse",
  recipientAdd: "Personen hinzufügen",
  recipientPeople: "Personen",
  recipientWorkspaces: "Workspaces",
  recipientTypeAddress: "Adresse eingeben",
  recipientPickedAlone: "Ein Wert aus einem Schritt steht allein in diesem Feld.",
  insertValue: "Wert einfügen"
};
