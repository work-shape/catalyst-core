import { chartGalleryText, type ChartGalleryText } from "./text-chart";
import { copyTextGalleryText, type CopyTextGalleryText } from "./text-copy-text";
import { draftGalleryText, type DraftGalleryText } from "./text-draft";
import { flowGalleryText, type FlowGalleryText } from "./text-flow";
import { layoutGalleryText, type LayoutGalleryText } from "./text-layout";
import { levelMeterGalleryText, type LevelMeterGalleryText } from "./text-level-meter";
import { timelineGalleryText, type TimelineGalleryText } from "./text-timeline";
import { mailGalleryText, type MailGalleryText } from "./text-mail";
import { progressGalleryText, type ProgressGalleryText } from "./text-progress";
import { qrCodeGalleryText, type QrCodeGalleryText } from "./text-qr-code";
import { sampleGalleryText, type SampleGalleryText } from "./text-samples";
import { skillsGalleryText, type SkillsGalleryText } from "./text-skills";
import { stepsGalleryText, type StepsGalleryText } from "./text-steps";
import { typedTextGalleryText, type TypedTextGalleryText } from "./text-typed-text";

export type GalleryLanguage = "en" | "de";

/** Every text the gallery shows, in both interface languages. Component names are not translated. */
export interface GalleryText
  extends
    LayoutGalleryText,
    SampleGalleryText,
    ChartGalleryText,
    ProgressGalleryText,
    LevelMeterGalleryText,
    TimelineGalleryText,
    QrCodeGalleryText,
    StepsGalleryText,
    TypedTextGalleryText,
    CopyTextGalleryText,
    SkillsGalleryText,
    FlowGalleryText,
    MailGalleryText,
    DraftGalleryText {
  title: string;
  mode: string;
  modeLight: string;
  modeDark: string;
  modeBoth: string;
  language: string;
  groups: string;
  groupFoundations: string;
  groupActions: string;
  groupForms: string;
  groupOverlays: string;
  groupNavigation: string;
  groupStructure: string;
  groupData: string;
  groupStatus: string;
  groupFeedback: string;
  emptyGroup: string;
  colors: string;
  typeStyles: string;
  typeSample: string;
  radius: string;
  shadows: string;
  controlHeights: string;
  icons: string;
  focus: string;
  focusHint: string;
  save: string;
  cancel: string;
  delete: string;
  publish: string;
  learnMore: string;
  saving: string;
  send: string;
  composerMessage: string;
  composerQueued: string;
  composerQueuedMessage: string;
  disabled: string;
  settings: string;
  addItem: string;
  chooseFiles: string;
  noFileChosen: string;
  openThumbnail: string;
  thumbnailOpening: string;
  moreThumbnails: string;
  openLightbox: string;
  lightboxLabel: string;
  dropFiles: string;
  chooseFolder: string;
  moreActions: string;
  chipPages: string;
  chipKnowledge: string;
  chipKnowledgeAbout: string;
  chipShowMore: string;
  name: string;
  namePlaceholder: string;
  rename: string;
  renameField: string;
  searchPlaceholder: string;
  invalidValue: string;
  password: string;
  passwordSample: string;
  instructions: string;
  instructionsSample: string;
  codeSample: string;
  role: string;
  roleMember: string;
  roleAdmin: string;
  enabled: string;
  switchMixed: string;
  notifyByEmail: string;
  notifyByEmailHint: string;
  selectAll: string;
  acceptTerms: string;
  visibility: string;
  visibilityDiscoverable: string;
  visibilityDiscoverableHint: string;
  visibilityPrivate: string;
  visibilityPrivateHint: string;
  visibilityArchived: string;
  visibilityArchivedHint: string;
  visibilityHelp: string;
  availability: string;
  availabilityAll: string;
  availabilitySelected: string;
  nameHint: string;
  chipValues: string;
  chipValuesHint: string;
  chipValuesPlaceholder: string;
  chipValuesError: string;
  advanced: string;
  address: string;
  addressHint: string;
  addressTaken: string;
  nameError: string;
  description: string;
  liveChanges: string;
  liveChangesHint: string;
  confirmDelete: string;
  confirmDeleteTitle: string;
  confirmDeleteBody: string;
  confirmPublish: string;
  confirmPublishTitle: string;
  confirmPublishBody: string;
  confirmWhileRunning: string;
  confirmFails: string;
  confirmNotYet: string;
  confirmNotYetBody: string;
  openPopover: string;
  popoverTitle: string;
  popoverBody: string;
  menuEdit: string;
  menuDuplicate: string;
  menuCopyLink: string;
  menuCopyId: string;
  menuIdCopied: string;
  menuRunNow: string;
  menuRunNowReason: string;
  menuLock: string;
  menuLockReason: string;
  menuArchive: string;
  menuView: string;
  menuShowDrafts: string;
  menuShowArchived: string;
  pickAgent: string;
  paletteOpen: string;
  paletteLabel: string;
  paletteConversations: string;
  paletteNoMatch: string;
  navRowActions: string;
  navRowMore: string;
  navRowFolds: string;
  navRowFoldsRow: string;
  navRowFoldsShow: string;
  navRowFoldsHide: string;
  skipLinkLabel: string;
  skipLinkHint: string;
  skipLinkTarget: string;
  docsLinkSentence: string;
  docsLinkLearnMore: string;
  docsLinkLearnMoreName: string;
  docsLinkNamed: string;
  docsLinkNamedName: string;
  docsLinkAfterSentence: string;
  docsLinkAlone: string;
  docsLinkNoAddress: string;
  menuDocs: string;
  menuDocsName: string;
  pickWorkspaces: string;
  pickRole: string;
  pickerInDialog: string;
  pickerAsked: string;
  pickerGroupWorkspace: string;
  pickerGroupInstance: string;
  agentSupportHint: string;
  agentSupportLongHint: string;
  /** Enough agents that their list scrolls, several of them under the same first letter. */
  manyAgents: readonly string[];
  agentResearch: string;
  agentResearchHint: string;
  agentContracts: string;
  agentContractsHint: string;
  agentPayroll: string;
  agentPayrollReason: string;
  agentPayrollAction: string;
  createAgent: string;
  workspaceMarketing: string;
  workspaceFinance: string;
  workspaceLegal: string;
  instanceName: string;
  onlyMe: string;
  personName: string;
  personNameSecond: string;
  personNameThird: string;
  personNameFourth: string;
  suggestionLabel: string;
  suggestionHeading: string;
  suggestionHasAccess: string;
  suggestionEmpty: string;
  suggestionInline: string;
  groupEditors: string;
  readOnly: string;
  avatarPerson: string;
  avatarWorkspace: string;
  avatarAgent: string;
  avatarApp: string;
  avatarWorkflow: string;
  avatarService: string;
  bannerInfo: string;
  bannerSuccess: string;
  bannerWarningTitle: string;
  bannerWarning: string;
  bannerDanger: string;
  bannerAction: string;
  bannerPage: string;
  bannerLine: string;
  bannerTitleOnly: string;
  bannerTitleOnlyAction: string;
  showAgain: string;
  noticeSaved: string;
  noticeFailed: string;
  emptyAgents: string;
  emptyAgentsAction: string;
  emptyPresetBriefing: string;
  emptyPresetReview: string;
  emptyPresetTriage: string;
  emptyInline: string;
  emptyNoRight: string;
  notFound: string;
  notFoundAction: string;
  layoutPage: string;
  layoutInline: string;
  layoutNoRight: string;
  skeletonShapes: string;
  skeletonList: string;
  skeletonPage: string;
  openDialog: string;
  dialogTitle: string;
  dialogDescription: string;
  dialogBody: string;
  openDrawerRight: string;
  openDrawerLeft: string;
  drawerTitle: string;
  drawerDescription: string;
  drawerRemove: string;
  tooltipText: string;
  hoverCardTrigger: string;
  hoverCardBody: string;
  cardTitle: string;
  cardBody: string;
  cardBodyLong: string;
  cardAction: string;
  cardEdit: string;
  cardStarted: string;
  cardEditOpened: string;
  cardActionNamed: string;
  cardChanged: string;
  cardChangedAt: string;
  tableName: string;
  tableState: string;
  tableUpdated: string;
  tableUpdatedTime: string;
  fileTreeLabel: string;
  fileTreeNotes: string;
  fileTreeChecklist: string;
  fileTreeOffer: string;
  fileTreeBrief: string;
  fileTreeDownload: string;
  rowAgent: string;
  rowWorkflow: string;
  rowServicePrincipal: string;
  rowKnowledge: string;
  countPending: string;
  countRunning: string;
  today: string;
  yesterday: string;
  /** The `TimeMarker` samples: a conversation over two days. */
  timeMarkerDays: string;
  timeMarkerYesterday: string;
  timeMarkerToday: string;
  timeMarkerFirst: string;
  timeMarkerSecond: string;
  /** The `ListMarker` sample: another revision answers from here on. */
  listMarkerRevision: string;
  stateDraft: string;
  /** What a switched-on `RunLiveOnce` says it covers. */
  liveOnceOn: string;
  stateRunning: string;
  statePublished: string;
  stateNeedsReconnect: string;
  stateFailed: string;
  stateNew: string;
  errorMessage: string;
  loadFailed: string;
}

export const galleryText: Record<GalleryLanguage, GalleryText> = {
  en: {
    title: "UI library",
    mode: "Mode",
    modeLight: "Light",
    modeDark: "Dark",
    modeBoth: "Both",
    language: "Language",
    groups: "Component groups",
    groupFoundations: "Foundations",
    groupActions: "Actions",
    groupForms: "Forms",
    groupOverlays: "Overlays",
    groupNavigation: "Navigation",
    groupStructure: "Page structure",
    groupData: "Data",
    groupStatus: "Status",
    groupFeedback: "Feedback",
    emptyGroup: "This group has no components yet.",
    colors: "Colours",
    typeStyles: "Type styles",
    typeSample: "The quick brown fox jumps over the lazy dog",
    radius: "Radius",
    shadows: "Shadows",
    controlHeights: "Control heights",
    icons: "Icons",
    focus: "Focus",
    focusHint: "Press Tab to move the focus line through these controls.",
    save: "Save",
    cancel: "Cancel",
    delete: "Delete",
    publish: "Publish",
    learnMore: "Learn more",
    saving: "Saving",
    send: "Send",
    composerMessage: "Message",
    composerQueued: "Queued",
    composerQueuedMessage: "Also list the open offers.",
    disabled: "Disabled",
    settings: "Settings",
    addItem: "Add",
    chooseFiles: "Choose files",
    noFileChosen: "No file chosen",
    openThumbnail: "Open preview for screenshot.png",
    thumbnailOpening: "Opening preview for screenshot.png",
    moreThumbnails: "Show 4 more pictures",
    openLightbox: "Open lightbox",
    lightboxLabel: "Pictures",
    dropFiles: "Drop a folder or files here",
    chooseFolder: "Choose folder",
    moreActions: "More actions",
    chipPages: "p. 7, 79",
    chipKnowledge: "Knowledge",
    chipKnowledgeAbout: "Every product, its options and its prices, as sales tells them.",
    chipShowMore: "Show more",
    name: "Name",
    namePlaceholder: "Support assistant",
    rename: "Rename",
    renameField: "New name",
    searchPlaceholder: "Search agents",
    invalidValue: "Not a valid name",
    password: "Password",
    passwordSample: "correct horse battery",
    instructions: "Instructions",
    instructionsSample: "Answer briefly and name your sources.",
    codeSample: "name: support-assistant\nmodel: default",
    role: "Role",
    roleMember: "Member",
    roleAdmin: "Administrator",
    enabled: "Enabled",
    switchMixed: "Some on",
    notifyByEmail: "Notify me by email",
    notifyByEmailHint: "One message per finished run.",
    selectAll: "Select all",
    acceptTerms: "I have read the usage rules",
    visibility: "Visibility",
    visibilityDiscoverable: "Discoverable",
    visibilityDiscoverableHint: "Everyone in the organisation can find and join it.",
    visibilityPrivate: "Private",
    visibilityPrivateHint: "Only invited members see it.",
    visibilityArchived: "Archived",
    visibilityArchivedHint: "Not available in your plan.",
    visibilityHelp: "You can change this later in the workspace settings.",
    availability: "Available in",
    availabilityAll: "All workspaces",
    availabilitySelected: "Selected workspaces",
    nameHint: "Shown in the agent list and in every conversation.",
    chipValues: "Client numbers",
    chipValuesHint: "Enter or a comma adds a value.",
    chipValuesPlaceholder: "e.g. 10101",
    chipValuesError: "Enter at least one value.",
    advanced: "Advanced",
    address: "Address",
    addressHint: "It cannot be changed later.",
    addressTaken: "This address is taken. Choose another name or address.",
    nameError: "Enter a name with at least three characters.",
    description: "Description",
    liveChanges: "Live changes",
    liveChangesHint: "Actions in the draft change real data.",
    confirmDelete: "Delete agent",
    confirmDeleteTitle: "Delete Support assistant?",
    confirmDeleteBody:
      "The agent is removed for everyone in this workspace. This cannot be undone.",
    confirmPublish: "Publish changes",
    confirmPublishTitle: "Publish Support assistant?",
    confirmPublishBody: "Everyone in this workspace gets the new version at once.",
    confirmWhileRunning: "While it runs",
    confirmFails: "When it fails",
    confirmNotYet: "Not yet answerable",
    confirmNotYetBody: "What this publish makes live is still being read.",
    openPopover: "Open popover",
    popoverTitle: "Filter by state",
    popoverBody: "Only agents in the chosen state are listed.",
    menuEdit: "Edit",
    menuDuplicate: "Duplicate",
    menuCopyLink: "Copy link",
    menuCopyId: "Copy ID",
    menuIdCopied: "ID copied",
    menuRunNow: "Run now",
    menuRunNowReason: "A run is still in progress.",
    menuLock: "Lock",
    menuLockReason: "2 people are editing. Ask them to close it first.",
    menuArchive: "Archive",
    menuView: "View",
    menuShowDrafts: "Show drafts",
    menuShowArchived: "Show archived",
    pickAgent: "Choose agent",
    paletteOpen: "Open palette",
    paletteLabel: "Search",
    paletteConversations: "Conversations",
    paletteNoMatch: "No results.",
    navRowActions: "With marks and actions",
    navRowMore: "More actions",
    navRowFolds: "Row that folds its items",
    navRowFoldsRow: "Projects",
    navRowFoldsShow: "Show projects",
    navRowFoldsHide: "Hide projects",
    skipLinkLabel: "Skip to content",
    skipLinkHint: "The link shows while it holds the focus: press Tab from here.",
    skipLinkTarget: "Content",
    docsLinkSentence: "A workspace owns the agents and skills made in it.",
    docsLinkLearnMore: "Learn more",
    docsLinkLearnMoreName: "Learn more about workspaces, opens in a new tab",
    docsLinkNamed: "How rights work",
    docsLinkNamedName: "How rights work, opens in a new tab",
    docsLinkAfterSentence: "After a sentence",
    docsLinkAlone: "Alone, with a name of its own",
    docsLinkNoAddress: "Without a documentation address: the sentence stands alone",
    menuDocs: "Documentation",
    menuDocsName: "Documentation, opens in a new tab",
    pickWorkspaces: "Workspaces",
    pickRole: "Choose role",
    pickerInDialog: "Picker in a dialog",
    pickerAsked: "Agents asked for while typing",
    pickerGroupWorkspace: "This workspace",
    pickerGroupInstance: "Instance",
    agentSupportHint: "Answers questions from the handbook",
    agentSupportLongHint:
      "Answers questions from the handbook, names the page it found the answer on and says so when the handbook has none",
    manyAgents: [
      "Accounting",
      "Archive",
      "Audit",
      "Billing",
      "Budget",
      "Compliance",
      "Contracts",
      "Customer care",
      "Data protection",
      "Delivery",
      "Events",
      "Facilities",
      "Finance",
      "Handbook",
      "Hiring",
      "Insurance",
      "Legal",
      "Marketing",
      "Onboarding",
      "Payroll",
      "Procurement",
      "Quality",
      "Research",
      "Sales",
      "Travel",
      "Warehouse"
    ],
    agentResearch: "Research assistant",
    agentResearchHint: "Searches the web and cites its sources",
    agentContracts: "Contract check",
    agentContractsHint: "Compares a contract with the template",
    agentPayroll: "Payroll assistant",
    agentPayrollReason: "Needs a connection that is not set up",
    agentPayrollAction: "Set up…",
    createAgent: "Create new agent",
    workspaceMarketing: "Marketing",
    workspaceFinance: "Finance",
    workspaceLegal: "Legal",
    instanceName: "Acme",
    onlyMe: "Only me",
    personName: "Maria Schmidt",
    personNameSecond: "Jonas Weber",
    personNameThird: "Lea Fischer",
    personNameFourth: "Tom Becker",
    suggestionLabel: "People",
    suggestionHeading: "Likely people",
    suggestionHasAccess: "has access",
    suggestionEmpty: "No member of this workspace matches.",
    suggestionInline: "Inline, in a panel",
    groupEditors: "Editors",
    readOnly: "Read-only",
    avatarPerson: "Person",
    avatarWorkspace: "Workspace",
    avatarAgent: "Agent",
    avatarApp: "App",
    avatarWorkflow: "Workflow",
    avatarService: "Service principal",
    bannerInfo: "This agent comes from the instance and is read-only here.",
    bannerSuccess: "Your profile was saved.",
    bannerWarningTitle: "2 steps need a connection",
    bannerWarning: "The workflow cannot run until every step has one.",
    bannerDanger: "The monthly limit is reached. New runs are refused.",
    bannerAction: "Connect",
    bannerPage: "You are working on the staging instance.",
    bannerLine: "Will be deleted automatically on Friday, October 16.",
    bannerTitleOnly: "Draft · not published",
    bannerTitleOnlyAction: "Publish",
    showAgain: "Show again",
    noticeSaved: "Saved",
    noticeFailed: "The connection test failed.",
    emptyAgents:
      "No agents in this workspace. Instance agents are available here; create one to specialise.",
    emptyAgentsAction: "New agent",
    emptyPresetBriefing: "Daily briefing",
    emptyPresetReview: "Weekly review",
    emptyPresetTriage: "Mail triage",
    emptyInline: "Nothing scheduled.",
    emptyNoRight: "No apps yet. A builder of this workspace can add one.",
    notFound: "There is no agent at this address.",
    notFoundAction: "Back to Agents",
    layoutPage: "Page",
    layoutInline: "Inline",
    layoutNoRight: "Without the right to act",
    skeletonShapes: "Shapes",
    skeletonList: "List",
    skeletonPage: "Page",
    openDialog: "Open dialog",
    dialogTitle: "Delete agent",
    dialogDescription: "The agent and its history are removed for everyone in this workspace.",
    dialogBody: "Conversations that used this agent stay readable.",
    openDrawerRight: "Open drawer",
    openDrawerLeft: "Open drawer on the left",
    drawerTitle: "Edit agent",
    drawerDescription: "The page stays behind the panel, and the changes apply when you save.",
    drawerRemove: "Delete agent",
    tooltipText: "Copy the link",
    hoverCardTrigger: "Context",
    hoverCardBody: "About a third of the context window is in use.",
    cardTitle: "Support assistant",
    cardBody: "Answers questions from the product handbook.",
    cardBodyLong:
      "Answers questions from the product handbook, looks up orders and drafts the reply to the customer.",
    cardAction: "Start chat",
    cardEdit: "Edit",
    cardStarted: "The chat started.",
    cardEditOpened: "The editor opened.",
    cardActionNamed: "Start chat with Support assistant",
    cardChanged: "Changed yesterday",
    cardChangedAt: "13 October 2026, 09:12",
    tableName: "Name",
    tableState: "State",
    tableUpdated: "Updated",
    tableUpdatedTime: "9:41 AM",
    fileTreeLabel: "Project files",
    fileTreeNotes: "notes",
    fileTreeChecklist: "checklist.md",
    fileTreeOffer: "offer.pdf",
    fileTreeBrief: "brief.md",
    fileTreeDownload: "Download",
    rowAgent: "Support assistant",
    rowWorkflow: "Invoice check",
    rowServicePrincipal: "Monthly check",
    rowKnowledge: "Product handbook",
    ...layoutGalleryText.en,
    ...sampleGalleryText.en,
    ...chartGalleryText.en,
    ...progressGalleryText.en,
    ...levelMeterGalleryText.en,
    ...timelineGalleryText.en,
    ...qrCodeGalleryText.en,
    ...stepsGalleryText.en,
    ...typedTextGalleryText.en,
    ...copyTextGalleryText.en,
    ...skillsGalleryText.en,
    ...flowGalleryText.en,
    ...mailGalleryText.en,
    ...draftGalleryText.en,
    countPending: "3 requests wait",
    countRunning: "An answer is being written",
    today: "Today",
    yesterday: "Yesterday",
    timeMarkerDays: "A conversation over two days",
    timeMarkerYesterday: "Yesterday 4:12 PM",
    timeMarkerToday: "Today 10:47 AM",
    timeMarkerFirst: "Which offers came in this week?",
    timeMarkerSecond: "And which of them are still open?",
    listMarkerRevision: "Now running draft revision 4",
    stateDraft: "Draft",
    liveOnceOn: "Your next call runs live.",
    stateRunning: "Running",
    statePublished: "Published",
    stateNeedsReconnect: "Needs reconnect",
    stateFailed: "Failed",
    stateNew: "New",
    errorMessage: "The changes could not be saved. Try again.",
    loadFailed: "The agents could not be loaded."
  },
  de: {
    title: "UI-Bibliothek",
    mode: "Modus",
    modeLight: "Hell",
    modeDark: "Dunkel",
    modeBoth: "Beide",
    language: "Sprache",
    groups: "Komponentengruppen",
    groupFoundations: "Grundlagen",
    groupActions: "Aktionen",
    groupForms: "Formulare",
    groupOverlays: "Überlagerungen",
    groupNavigation: "Navigation",
    groupStructure: "Seitenaufbau",
    groupData: "Daten",
    groupStatus: "Status",
    groupFeedback: "Rückmeldung",
    emptyGroup: "Diese Gruppe enthält noch keine Komponenten.",
    colors: "Farben",
    typeStyles: "Schriftstile",
    typeSample: "Zwölf Boxkämpfer jagen Viktor quer über den großen Sylter Deich",
    radius: "Radius",
    shadows: "Schatten",
    controlHeights: "Höhen der Bedienelemente",
    icons: "Symbole",
    focus: "Fokus",
    focusHint: "Drücke Tab, um die Fokuslinie durch diese Bedienelemente zu bewegen.",
    save: "Speichern",
    cancel: "Abbrechen",
    delete: "Löschen",
    publish: "Veröffentlichen",
    learnMore: "Mehr erfahren",
    saving: "Wird gespeichert",
    send: "Senden",
    composerMessage: "Nachricht",
    composerQueued: "In der Warteschlange",
    composerQueuedMessage: "Liste auch die offenen Angebote auf.",
    disabled: "Deaktiviert",
    settings: "Einstellungen",
    addItem: "Hinzufügen",
    chooseFiles: "Dateien auswählen",
    noFileChosen: "Keine Datei ausgewählt",
    openThumbnail: "Vorschau für screenshot.png öffnen",
    thumbnailOpening: "Vorschau für screenshot.png wird geöffnet",
    moreThumbnails: "4 weitere Bilder anzeigen",
    openLightbox: "Lightbox öffnen",
    lightboxLabel: "Bilder",
    dropFiles: "Ordner oder Dateien hier ablegen",
    chooseFolder: "Ordner auswählen",
    moreActions: "Weitere Aktionen",
    chipPages: "S. 7, 79",
    chipKnowledge: "Wissen",
    chipKnowledgeAbout: "Alle Produkte, ihre Optionen und Preise, wie der Vertrieb sie nennt.",
    chipShowMore: "Mehr anzeigen",
    name: "Name",
    namePlaceholder: "Support-Assistent",
    rename: "Umbenennen",
    renameField: "Neuer Name",
    searchPlaceholder: "Agenten suchen",
    invalidValue: "Kein gültiger Name",
    password: "Passwort",
    passwordSample: "korrekt Pferd Batterie",
    instructions: "Anweisungen",
    instructionsSample: "Antworte kurz und nenne deine Quellen.",
    codeSample: "name: support-assistent\nmodel: default",
    role: "Rolle",
    roleMember: "Mitglied",
    roleAdmin: "Administrator",
    enabled: "Aktiviert",
    switchMixed: "Teilweise an",
    notifyByEmail: "Per E-Mail benachrichtigen",
    notifyByEmailHint: "Eine Nachricht pro abgeschlossenem Lauf.",
    selectAll: "Alle auswählen",
    acceptTerms: "Ich habe die Nutzungsregeln gelesen",
    visibility: "Sichtbarkeit",
    visibilityDiscoverable: "Auffindbar",
    visibilityDiscoverableHint: "Alle in der Organisation können ihn finden und beitreten.",
    visibilityPrivate: "Privat",
    visibilityPrivateHint: "Nur eingeladene Mitglieder sehen ihn.",
    visibilityArchived: "Archiviert",
    visibilityArchivedHint: "In deinem Tarif nicht verfügbar.",
    visibilityHelp: "Du kannst das später in den Workspace-Einstellungen ändern.",
    availability: "Verfügbar in",
    availabilityAll: "Allen Workspaces",
    availabilitySelected: "Ausgewählten Workspaces",
    nameHint: "Erscheint in der Agentenliste und in jeder Unterhaltung.",
    chipValues: "Mandantennummern",
    chipValuesHint: "Enter oder ein Komma fügt einen Wert hinzu.",
    chipValuesPlaceholder: "z. B. 10101",
    chipValuesError: "Gib mindestens einen Wert ein.",
    advanced: "Erweitert",
    address: "Adresse",
    addressHint: "Sie lässt sich später nicht ändern.",
    addressTaken: "Diese Adresse ist vergeben. Wähle einen anderen Namen oder eine andere Adresse.",
    nameError: "Gib einen Namen mit mindestens drei Zeichen ein.",
    description: "Beschreibung",
    liveChanges: "Live-Änderungen",
    liveChangesHint: "Aktionen im Entwurf ändern echte Daten.",
    confirmDelete: "Agent löschen",
    confirmDeleteTitle: "Support-Assistent löschen?",
    confirmDeleteBody:
      "Der Agent wird für alle in diesem Workspace entfernt. Das lässt sich nicht rückgängig machen.",
    confirmPublish: "Änderungen veröffentlichen",
    confirmPublishTitle: "Support-Assistent veröffentlichen?",
    confirmPublishBody: "Alle in diesem Workspace erhalten sofort die neue Version.",
    confirmWhileRunning: "Während es läuft",
    confirmFails: "Wenn es fehlschlägt",
    confirmNotYet: "Noch nicht beantwortbar",
    confirmNotYetBody: "Was diese Veröffentlichung live schaltet, wird noch gelesen.",
    openPopover: "Popover öffnen",
    popoverTitle: "Nach Status filtern",
    popoverBody: "Es werden nur Agenten im gewählten Status angezeigt.",
    menuEdit: "Bearbeiten",
    menuDuplicate: "Duplizieren",
    menuCopyLink: "Link kopieren",
    menuCopyId: "ID kopieren",
    menuIdCopied: "ID kopiert",
    menuRunNow: "Jetzt ausführen",
    menuRunNowReason: "Ein Lauf ist noch nicht abgeschlossen.",
    menuLock: "Sperren",
    menuLockReason: "2 Personen bearbeiten es gerade. Bitte sie, es zuerst zu schließen.",
    menuArchive: "Archivieren",
    menuView: "Ansicht",
    menuShowDrafts: "Entwürfe anzeigen",
    menuShowArchived: "Archivierte anzeigen",
    pickAgent: "Agent wählen",
    paletteOpen: "Palette öffnen",
    paletteLabel: "Suchen",
    paletteConversations: "Unterhaltungen",
    paletteNoMatch: "Keine Treffer.",
    navRowActions: "Mit Marken und Aktionen",
    navRowMore: "Weitere Aktionen",
    navRowFolds: "Zeile, die ihre Einträge einklappt",
    navRowFoldsRow: "Projekte",
    navRowFoldsShow: "Projekte anzeigen",
    navRowFoldsHide: "Projekte ausblenden",
    skipLinkLabel: "Zum Inhalt springen",
    skipLinkHint: "Der Link erscheint, solange er den Fokus hat: von hier aus Tab drücken.",
    skipLinkTarget: "Inhalt",
    docsLinkSentence: "Einem Arbeitsbereich gehören die Agenten und Skills, die in ihm entstehen.",
    docsLinkLearnMore: "Mehr erfahren",
    docsLinkLearnMoreName: "Mehr erfahren über Arbeitsbereiche, öffnet in neuem Tab",
    docsLinkNamed: "So funktionieren Rechte",
    docsLinkNamedName: "So funktionieren Rechte, öffnet in neuem Tab",
    docsLinkAfterSentence: "Nach einem Satz",
    docsLinkAlone: "Allein, mit eigenem Namen",
    docsLinkNoAddress: "Ohne Adresse der Dokumentation: Der Satz steht allein",
    menuDocs: "Dokumentation",
    menuDocsName: "Dokumentation, öffnet in neuem Tab",
    pickWorkspaces: "Workspaces",
    pickRole: "Rolle wählen",
    pickerInDialog: "Auswahl in einem Dialog",
    pickerAsked: "Agenten, beim Tippen abgefragt",
    pickerGroupWorkspace: "Dieser Workspace",
    pickerGroupInstance: "Instanz",
    agentSupportHint: "Beantwortet Fragen aus dem Handbuch",
    agentSupportLongHint:
      "Beantwortet Fragen aus dem Handbuch, nennt die Seite mit der Antwort und sagt es, wenn das Handbuch keine hat",
    manyAgents: [
      "Abrechnung",
      "Archiv",
      "Audit",
      "Beschaffung",
      "Budget",
      "Compliance",
      "Datenschutz",
      "Einkauf",
      "Events",
      "Finanzen",
      "Gebäude",
      "Handbuch",
      "Inventar",
      "Kundendienst",
      "Lager",
      "Lieferung",
      "Marketing",
      "Onboarding",
      "Personal",
      "Qualität",
      "Recherche",
      "Recht",
      "Reisen",
      "Versicherung",
      "Vertrieb",
      "Verträge"
    ],
    agentResearch: "Recherche-Assistent",
    agentResearchHint: "Durchsucht das Web und nennt Quellen",
    agentContracts: "Vertragsprüfung",
    agentContractsHint: "Vergleicht einen Vertrag mit der Vorlage",
    agentPayroll: "Lohn-Assistent",
    agentPayrollReason: "Braucht eine Verbindung, die nicht eingerichtet ist",
    agentPayrollAction: "Einrichten…",
    createAgent: "Neuen Agenten erstellen",
    workspaceMarketing: "Marketing",
    workspaceFinance: "Finanzen",
    workspaceLegal: "Recht",
    instanceName: "Acme",
    onlyMe: "Nur ich",
    personName: "Maria Schmidt",
    personNameSecond: "Jonas Weber",
    personNameThird: "Lea Fischer",
    personNameFourth: "Tom Becker",
    suggestionLabel: "Personen",
    suggestionHeading: "Wahrscheinliche Personen",
    suggestionHasAccess: "hat Zugriff",
    suggestionEmpty: "Kein Mitglied dieses Arbeitsbereichs passt.",
    suggestionInline: "Eingebettet, in einem Bereich",
    groupEditors: "Redaktion",
    readOnly: "Schreibgeschützt",
    avatarPerson: "Person",
    avatarWorkspace: "Workspace",
    avatarAgent: "Agent",
    avatarApp: "App",
    avatarWorkflow: "Workflow",
    avatarService: "Service principal",
    bannerInfo: "Dieser Agent stammt aus der Instanz und ist hier schreibgeschützt.",
    bannerSuccess: "Dein Profil wurde gespeichert.",
    bannerWarningTitle: "2 Schritte brauchen eine Verbindung",
    bannerWarning: "Der Workflow kann erst laufen, wenn jeder Schritt eine hat.",
    bannerDanger: "Das Monatslimit ist erreicht. Neue Läufe werden abgelehnt.",
    bannerAction: "Verbinden",
    bannerPage: "Du arbeitest auf der Staging-Instanz.",
    bannerLine: "Wird am Freitag, 16. Oktober automatisch gelöscht.",
    bannerTitleOnly: "Entwurf · nicht veröffentlicht",
    bannerTitleOnlyAction: "Veröffentlichen",
    showAgain: "Wieder anzeigen",
    noticeSaved: "Gespeichert",
    noticeFailed: "Der Verbindungstest ist fehlgeschlagen.",
    emptyAgents:
      "Keine Agenten in diesem Workspace. Instanz-Agenten sind hier verfügbar; erstelle einen eigenen für spezielle Aufgaben.",
    emptyAgentsAction: "Neuer Agent",
    emptyPresetBriefing: "Tägliches Briefing",
    emptyPresetReview: "Wochenrückblick",
    emptyPresetTriage: "E-Mail-Vorsortierung",
    emptyInline: "Nichts geplant.",
    emptyNoRight: "Noch keine Apps. Ein Builder dieses Workspace kann eine hinzufügen.",
    notFound: "Unter dieser Adresse gibt es keinen Agenten.",
    notFoundAction: "Zurück zu Agenten",
    layoutPage: "Seite",
    layoutInline: "Eingebettet",
    layoutNoRight: "Ohne Recht zu handeln",
    skeletonShapes: "Formen",
    skeletonList: "Liste",
    skeletonPage: "Seite",
    openDialog: "Dialog öffnen",
    dialogTitle: "Agent löschen",
    dialogDescription: "Der Agent und sein Verlauf werden für alle in diesem Workspace entfernt.",
    dialogBody: "Unterhaltungen mit diesem Agenten bleiben lesbar.",
    openDrawerRight: "Seitenleiste öffnen",
    openDrawerLeft: "Seitenleiste links öffnen",
    drawerTitle: "Agent bearbeiten",
    drawerDescription:
      "Die Seite bleibt hinter der Leiste, und die Änderungen gelten ab dem Speichern.",
    drawerRemove: "Agent löschen",
    tooltipText: "Link kopieren",
    hoverCardTrigger: "Kontext",
    hoverCardBody: "Etwa ein Drittel des Kontextfensters ist belegt.",
    cardTitle: "Support-Assistent",
    cardBody: "Beantwortet Fragen aus dem Produkthandbuch.",
    cardBodyLong:
      "Beantwortet Fragen aus dem Produkthandbuch, schlägt Bestellungen nach und entwirft die Antwort an den Kunden.",
    cardAction: "Chat starten",
    cardEdit: "Bearbeiten",
    cardStarted: "Der Chat hat begonnen.",
    cardEditOpened: "Der Editor ist offen.",
    cardActionNamed: "Chat starten mit Support-Assistent",
    cardChanged: "Gestern geändert",
    cardChangedAt: "13. Oktober 2026, 09:12",
    tableName: "Name",
    tableState: "Status",
    tableUpdated: "Geändert",
    tableUpdatedTime: "09:41",
    fileTreeLabel: "Projektdateien",
    fileTreeNotes: "notizen",
    fileTreeChecklist: "checkliste.md",
    fileTreeOffer: "angebot.pdf",
    fileTreeBrief: "briefing.md",
    fileTreeDownload: "Herunterladen",
    rowAgent: "Support-Assistent",
    rowWorkflow: "Rechnungsprüfung",
    rowServicePrincipal: "Monatsprüfung",
    rowKnowledge: "Produkthandbuch",
    ...layoutGalleryText.de,
    ...sampleGalleryText.de,
    ...chartGalleryText.de,
    ...progressGalleryText.de,
    ...levelMeterGalleryText.de,
    ...timelineGalleryText.de,
    ...qrCodeGalleryText.de,
    ...stepsGalleryText.de,
    ...typedTextGalleryText.de,
    ...copyTextGalleryText.de,
    ...skillsGalleryText.de,
    ...flowGalleryText.de,
    ...mailGalleryText.de,
    ...draftGalleryText.de,
    countPending: "3 Anfragen warten",
    countRunning: "Eine Antwort wird geschrieben",
    today: "Heute",
    yesterday: "Gestern",
    timeMarkerDays: "Eine Unterhaltung über zwei Tage",
    timeMarkerYesterday: "Gestern 16:12",
    timeMarkerToday: "Heute 10:47",
    timeMarkerFirst: "Welche Angebote kamen diese Woche?",
    timeMarkerSecond: "Und welche davon sind noch offen?",
    listMarkerRevision: "Läuft jetzt mit Entwurfsrevision 4",
    stateDraft: "Entwurf",
    liveOnceOn: "Dein nächster Aufruf läuft live.",
    stateRunning: "Läuft",
    statePublished: "Veröffentlicht",
    stateNeedsReconnect: "Neu verbinden",
    stateFailed: "Fehlgeschlagen",
    stateNew: "Neu",
    errorMessage: "Die Änderungen konnten nicht gespeichert werden. Versuche es erneut.",
    loadFailed: "Die Agenten konnten nicht geladen werden."
  }
};
