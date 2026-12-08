import { defineTranslations } from "./translation-area";

// The catalogue (CAT-1): the "Dienste" cards at the top of the Connections page (CAT-PAGE) and
// the steps that install one part of an entry. `{title}` is the entry's name, such as a service's.
export const connectionCatalogue = defineTranslations({
  en: {
    "connectionCatalogue.installTitle": "Add services",
    "connectionCatalogue.installText":
      "Ready-made connections to common services. You set one up once, for everyone who should use it.",
    "connectionCatalogue.statusInstalled": "Already set up",
    "connectionCatalogue.partTools": "For agents",
    "connectionCatalogue.partSource": "As a Knowledge Base source",
    "connectionCatalogue.statusStart": "Set up now",
    "connectionCatalogue.startLabel": "Set up {title}",
    "connectionCatalogue.openLabel": "Open {title}",
    "connectionCatalogue.notOffered": "Ask the technical team",
    "connectionCatalogue.partChoice": "What to connect",
    "connectionCatalogue.examples": "Ask, for example",
    "connectionCatalogue.checklist": "Before you connect",
    "connectionCatalogue.hosts": "Reaches {hosts}.",
    "connectionCatalogue.reviewIntro":
      "{title} recommends the ticked reading tools. None is enabled until you approve.",
    "connectionCatalogue.connected": "{name} is connected.",
    "connectionCatalogue.saved":
      "{name} is saved. The shared account signs in once you approve its tools.",
    "connectionCatalogue.savedPersonal":
      "{name} is saved. Each person signs in with their own account once you approve its tools.",
    "connectionCatalogue.redirectUri": "Register this redirect URI with the provider:",
    "connectionCatalogue.redirectUriMissing":
      "No public address is set up yet, so there is no redirect URI. Ask the technical team.",
    "connectionCatalogue.widens": "Asks for more access at the next sign-in.",
    "connectionCatalogue.otherTools": "Other tools",
    "connectionCatalogue.signInAsks": "The sign-in asks for: {groups}",
    "connectionCatalogue.providerScopes": "Permissions at the provider",
    "connectionCatalogue.personalText":
      "Each person connects their own account under Settings > You > Connections. Agents read with it only in that person's private chats.",
    "connectionCatalogue.ownOptional": "Optional: your own account, which only you use.",
    "connectionCatalogue.connectOwn": "Connect your account now",
    "connectionCatalogue.ownConnected": "Your account is connected.",
    "connectionCatalogue.ownNeedsUse":
      "To connect your own account, you need the right to use this connection.",
    "connectionCatalogue.ownAccessLink": "Give it under use rights",
    "connectionCatalogue.scopesFromReview": "They follow from the tools you just approved.",
    "connectionCatalogue.recreates":
      "A deleted connection had this address. This installs it anew, with none of its earlier access.",
    "connectionCatalogue.managed":
      "No app registration needed. People sign in through the app the technical team set up.",
    "connectionCatalogue.more": "More",
    "connectionCatalogue.ownApp": "Use your own app registration",
    "connectionCatalogue.ownAppHelp":
      "For an app you registered with the provider yourself. You enter its client ID and secret.",
    "connectionCatalogue.updateTitle": "Set up from an earlier version of {title}",
    "connectionCatalogue.updateText":
      "This connection was set up from version {from}, and version {to} is available here. Until you update it, changes to it can't be saved.",
    "connectionCatalogue.updateKeeps":
      "The update takes the settings of version {to}. The tools stay as they are. Everyone stays signed in, unless version {to} signs in at other addresses: then each person connects again.",
    "connectionCatalogue.updateApply": "Update to version {version}",
    "connectionCatalogue.updateChanges": "Settings that change",
    "catalogueBrowse.search": "Search services",
    "catalogueBrowse.searchPlaceholder": "Search, e.g. invoices or calendar",
    "catalogueBrowse.category.mail": "Mail & calendar",
    "catalogueBrowse.category.files": "Files & documents",
    "catalogueBrowse.category.notes": "Notes & knowledge",
    "catalogueBrowse.category.projects": "Projects & tasks",
    "catalogueBrowse.category.crm": "CRM & sales",
    "catalogueBrowse.category.accounting": "Finance & accounting",
    "catalogueBrowse.category.payments": "Payments & banking",
    "catalogueBrowse.category.databases": "Databases",
    "catalogueBrowse.category.other": "Other",
    "catalogueBrowse.noneOwn":
      "No service matches “{search}”. If your service offers an MCP server, you can add it by its address.",
    "catalogueBrowse.noneOwnHere":
      "No service matches “{search}”. If your service offers an MCP server, enter its address below.",
    "catalogueBrowse.noneManage":
      "No service matches “{search}”. You can connect any other service as an MCP server or a REST API.",
    "catalogueBrowse.offersTitle": "Connect a service",
    "catalogueBrowse.offersText": "Pick your service and sign in with your own account."
  },
  de: {
    "connectionCatalogue.installTitle": "Dienste hinzufügen",
    "connectionCatalogue.installText":
      "Vorbereitete Verbindungen zu gängigen Diensten. Du richtest sie einmal ein, für alle, die sie nutzen sollen.",
    "connectionCatalogue.statusInstalled": "Bereits eingerichtet",
    "connectionCatalogue.partTools": "Für Agenten",
    "connectionCatalogue.partSource": "Als Quelle einer Wissensdatenbank",
    "connectionCatalogue.statusStart": "Einrichten",
    "connectionCatalogue.startLabel": "{title} einrichten",
    "connectionCatalogue.openLabel": "{title} öffnen",
    "connectionCatalogue.notOffered": "Frag das technische Team",
    "connectionCatalogue.partChoice": "Was du verbindest",
    "connectionCatalogue.examples": "Frag zum Beispiel",
    "connectionCatalogue.checklist": "Vor dem Verbinden",
    "connectionCatalogue.hosts": "Erreicht {hosts}.",
    "connectionCatalogue.reviewIntro":
      "{title} empfiehlt die angehakten Lese-Tools. Freigegeben ist keines, bis du bestätigst.",
    "connectionCatalogue.connected": "{name} ist verbunden.",
    "connectionCatalogue.saved":
      "{name} ist gespeichert. Das gemeinsame Konto meldest du an, sobald du die Tools freigegeben hast.",
    "connectionCatalogue.savedPersonal":
      "{name} ist gespeichert. Jede Person meldet sich mit ihrem eigenen Konto an, sobald du die Tools freigegeben hast.",
    "connectionCatalogue.redirectUri": "Trag diese Redirect-URI beim Anbieter ein:",
    "connectionCatalogue.redirectUriMissing":
      "Es ist noch keine öffentliche Adresse eingerichtet, daher gibt es keine Redirect-URI. Frag das technische Team.",
    "connectionCatalogue.widens": "Fragt bei der nächsten Anmeldung nach mehr Zugriff.",
    "connectionCatalogue.otherTools": "Weitere Tools",
    "connectionCatalogue.signInAsks": "Die Anmeldung fragt nach: {groups}",
    "connectionCatalogue.providerScopes": "Berechtigungen beim Anbieter",
    "connectionCatalogue.personalText":
      "Jede Person verbindet ihr eigenes Konto unter Einstellungen > Du > Verbindungen. Agenten lesen damit nur in den privaten Chats dieser Person.",
    "connectionCatalogue.ownOptional": "Optional: dein eigenes Konto, das nur du nutzt.",
    "connectionCatalogue.connectOwn": "Jetzt mit deinem Konto verbinden",
    "connectionCatalogue.ownConnected": "Dein Konto ist verbunden.",
    "connectionCatalogue.ownNeedsUse":
      "Um dein eigenes Konto zu verbinden, brauchst du das Recht, diese Verbindung zu nutzen.",
    "connectionCatalogue.ownAccessLink": "Unter Nutzungsrechten vergeben",
    "connectionCatalogue.scopesFromReview":
      "Sie ergeben sich aus den Tools, die du gerade freigegeben hast.",
    "connectionCatalogue.recreates":
      "Eine gelöschte Verbindung hatte diese Adresse. Diese Einrichtung legt sie neu an, ohne ihre früheren Rechte.",
    "connectionCatalogue.managed":
      "Keine App-Registrierung nötig. Alle melden sich über die App an, die das technische Team eingerichtet hat.",
    "connectionCatalogue.more": "Mehr",
    "connectionCatalogue.ownApp": "Eigene App-Registrierung verwenden",
    "connectionCatalogue.ownAppHelp":
      "Für eine App, die du selbst beim Anbieter registriert hast. Du gibst ihre Client-ID und ihr Client-Secret ein.",
    "connectionCatalogue.updateTitle": "Mit einer früheren Version von {title} eingerichtet",
    "connectionCatalogue.updateText":
      "Diese Verbindung wurde mit Version {from} eingerichtet, hier ist Version {to} verfügbar. Bis du sie aktualisierst, lassen sich Änderungen an ihr nicht speichern.",
    "connectionCatalogue.updateKeeps":
      "Die Aktualisierung übernimmt die Einstellungen von Version {to}. Die Tools bleiben, wie sie sind. Alle bleiben angemeldet, außer Version {to} meldet über andere Adressen an: Dann verbindet sich jede Person neu.",
    "connectionCatalogue.updateApply": "Auf Version {version} aktualisieren",
    "connectionCatalogue.updateChanges": "Einstellungen, die sich ändern",
    "catalogueBrowse.search": "Dienste durchsuchen",
    "catalogueBrowse.searchPlaceholder": "Suchen, z. B. Rechnungen oder Kalender",
    "catalogueBrowse.category.mail": "E-Mail & Kalender",
    "catalogueBrowse.category.files": "Dateien & Dokumente",
    "catalogueBrowse.category.notes": "Notizen & Wissen",
    "catalogueBrowse.category.projects": "Projekte & Aufgaben",
    "catalogueBrowse.category.crm": "CRM & Vertrieb",
    "catalogueBrowse.category.accounting": "Finanzen & Buchhaltung",
    "catalogueBrowse.category.payments": "Zahlungen & Banking",
    "catalogueBrowse.category.databases": "Datenbanken",
    "catalogueBrowse.category.other": "Sonstiges",
    "catalogueBrowse.noneOwn":
      "Kein Dienst passt zu „{search}“. Bietet dein Dienst einen MCP-Server an, kannst du ihn über seine Adresse hinzufügen.",
    "catalogueBrowse.noneOwnHere":
      "Kein Dienst passt zu „{search}“. Bietet dein Dienst einen MCP-Server an, gib unten seine Adresse ein.",
    "catalogueBrowse.noneManage":
      "Kein Dienst passt zu „{search}“. Jeden anderen Dienst kannst du als MCP-Server oder REST-API verbinden.",
    "catalogueBrowse.offersTitle": "Dienst verbinden",
    "catalogueBrowse.offersText": "Wähl deinen Dienst und melde dich mit deinem eigenen Konto an."
  }
});
