import { defineTranslations } from "./translation-area";

// The New connection dialog and the approval of a Connection's tools, as the mock in
// docs/design/connection-create says them.
export const connectionCreate = defineTranslations({
  en: {
    "connectionCreate.title": "New connection",
    "connectionCreate.back": "Back",
    "connectionCreate.typesLabel": "What to connect",
    "connectionCreate.ownTitle": "Your own connection (for developers)",
    "connectionCreate.mcpTitle": "MCP server",
    "connectionCreate.mcpText": "Names its tools itself.",
    "connectionCreate.restTitle": "REST API",
    "connectionCreate.restText": "You decide what it reads.",
    "connectionCreate.mcpHeading": "Connect an MCP server",
    "connectionCreate.restHeading": "Connect a REST API",
    "connectionCreate.name": "Name",
    "connectionCreate.serverUrl": "Server address",
    "connectionCreate.baseUrl": "Base address",
    "connectionCreate.baseUrlHint": "Every request starts with this address.",
    "connectionCreate.key": "Key",
    "connectionCreate.keyHint": "Stored encrypted. Nobody can read it back.",
    "connectionCreate.keyHintMcp":
      "Stored encrypted. Nobody can read it back. Leave empty if the server needs none.",
    "connectionCreate.details": "Technical details",
    "connectionCreate.id": "Id",
    "connectionCreate.idHint": "Tools are named after it. It stays when you rename the connection.",
    "connectionCreate.sendAs": "Send the key as",
    "connectionCreate.sendAsBearer": "Authorization: Bearer",
    "connectionCreate.sendAsHeader": "Own header",
    "connectionCreate.headerName": "Header name",
    "connectionCreate.headers": "Fixed headers",
    "connectionCreate.headersHint":
      "Sent with every request. No secrets: a key belongs in the Key field.",
    "connectionCreate.headerRowName": "Header",
    "connectionCreate.headerRowValue": "Value",
    "connectionCreate.headerAdd": "Add header",
    "connectionCreate.headerRemove": "Remove header {name}",
    "connectionCreate.testPath": "Test path",
    "connectionCreate.testPathHint": "Without it the base address is requested.",
    "connectionCreate.personContextHeader": "Person context header",
    "connectionCreate.personContextHeaderHint":
      "Calls send the value mapped to the person or service principal in this header. Calls for anyone without a mapping are refused.",
    "connectionCreate.cancel": "Cancel",
    "connectionCreate.connect": "Connect",
    "connectionCreate.connecting": "Connecting",
    "connectionCreate.steps": "Connecting",
    "connectionCreate.stepServer": "Server reached",
    "connectionCreate.stepKey": "Checking the key",
    "connectionCreate.stepTools": "Read tools",
    "connectionCreate.errorUrl": "No server answers at this address. Check it and connect again.",
    "connectionCreate.errorTestPath":
      "The test path gave no successful answer. Check the address, the key and the test path, then connect again.",
    "connectionCreate.errorEgress":
      "A network rule blocks this destination. To have it allowed, send the technical team the host {host}.",
    "connectionCreate.errorKey":
      "The server refused the key. Enter it again or create a new one there.",
    "connectionCreate.errorKeyMissing": "The server asks for a key. Enter it and connect again.",
    "connectionCreate.errorIdTaken": "A connection with the id {name} exists already.",
    "connectionCreate.idTaken": "The id {name} is taken. Choose another id.",
    "connectionCreate.idTakenBy": "The id {name} is taken by the connection {title}.",
    "connectionCreate.takenTitle": "{title} has this id already",
    "connectionCreate.takenIncomplete": "It is incomplete: saved, but with no tools yet.",
    "connectionCreate.takenOther": "For a second connection, choose another id.",
    "connectionCreate.takenOpen": "Open",
    "connectionCreate.takenReconnect": "Connect again",
    "connectionCreate.takenReplace": "Replace",
    "connectionCreate.replaceTitle": "Replace {title}?",
    "connectionCreate.replaceText":
      "{title} is deleted with its key and its tools. Then this connection is connected under the id {name}.",
    "connectionCreate.replaceFailed": "{title} could not be deleted, so nothing was replaced.",
    "connectionCreate.savedOpen": "Open connection",
    "connectionCreate.errorFailed": "The connection could not be made. Try again.",
    "connectionCreate.held":
      "Waiting for an approval in the Inbox. The connection is in the list and connects once it is approved.",
    "connectionCreate.heldTitle": "Waiting for an approval",
    "connectionCreate.close": "Close",
    "connectionCreate.discardTitle": "Discard this connection?",
    "connectionCreate.discardText":
      "It was saved while connecting and has no tools. Discarding deletes it.",
    "connectionCreate.discardConfirm": "Discard",
    "connectionCreate.saved":
      "{name} is saved already and is in the list, with no tools yet. Correct the field and connect again.",
    "connectionCreate.savedDiscardable":
      "{name} is saved already and is in the list, with no tools yet. Correct the field and connect again, or cancel to discard it.",
    "connectionCreate.approveHeading": "Approve tools",
    "connectionCreate.connectedMcp": "Connected to {name}. It offers {count} tools.",
    "connectionCreate.connectedMcpOne": "Connected to {name}. It offers 1 tool.",
    "connectionCreate.connectedMcpNone": "Connected to {name}. It offers no tools yet.",
    "connectionCreate.connectedMcpWaiting":
      "Connected to {name}. Its tools are still being read; you find them on the connection's page.",
    "connectionCreate.connectedRest": "Connected to {name}. The key was accepted.",
    "connectionCreate.connectedRestNoKey": "Connected to {name}.",
    "connectionCreate.auth": "Authentication",
    "connectionCreate.authKey": "Key",
    "connectionCreate.authOAuth": "OAuth sign-in",
    "connectionCreate.authOAuthClient": "OAuth client credentials",
    "connectionCreate.authOAuthHint":
      "After Connect a person signs in at the provider. Every call uses that account.",
    "connectionCreate.authOAuthClientHint":
      "The connection signs in as its own client, with client ID and client secret, without a person.",
    "connectionCreate.oauthAuthorizationUrl": "Authorization URL",
    "connectionCreate.oauthAuthorizationUrlHint": "The provider's page where a person signs in.",
    "connectionCreate.oauthTokenUrl": "Token URL",
    "connectionCreate.oauthTokenUrlHint": "Where the connection fetches its tokens.",
    "connectionCreate.oauthClientId": "Client ID",
    "connectionCreate.oauthClientSecret": "Client secret",
    "connectionCreate.oauthClientSecretHint":
      "Stored encrypted. Nobody can read it back. Leave empty if the provider issued none.",
    "connectionCreate.oauthClientSecretRequired": "Stored encrypted. Nobody can read it back.",
    "connectionCreate.oauthScopes": "Permissions (scopes)",
    "connectionCreate.oauthScopesHint": "Separated by spaces, as the provider names them.",
    "connectionCreate.oauthRevocationUrl": "Revocation URL",
    "connectionCreate.oauthRevocationUrlHint":
      "Disconnecting revokes the sign-in there. Without it, only the access stored here is deleted.",
    "connectionCreate.oauthAuthMethod": "Client authentication",
    "connectionCreate.oauthAuthMethodPost": "In the request body (client_secret_post)",
    "connectionCreate.oauthAuthMethodBasic": "HTTP Basic (client_secret_basic)",
    "connectionCreate.oauthParams": "Extra parameters",
    "connectionCreate.oauthParamsHint":
      "Added to the authorization URL, such as prompt=consent. No secrets.",
    "connectionCreate.oauthParamName": "Parameter",
    "connectionCreate.oauthParamValue": "Value",
    "connectionCreate.oauthParamAdd": "Add parameter",
    "connectionCreate.oauthParamRemove": "Remove parameter {name}",
    "connectionCreate.oauthSettings": "OAuth",
    "connectionCreate.stepClient": "Checking the client",
    "connectionCreate.errorClient":
      "The provider refused the client ID or the client secret. Check both and connect again.",
    "connectionCreate.connectedRestOAuth":
      "Connected to {name}. Calls use the account that signed in.",
    "connectionCreate.connectedRestClient":
      "Connected to {name}. The provider accepted the client.",
    "connectionCreate.mayUse": "May use them",
    "connectionCreate.surfaceAgent": "Agents",
    "connectionCreate.surfaceBridge": "Apps",
    "connectionCreate.surfaceWorkflow": "Workflows",
    "connectionCreate.selected": "{selected} of {count} selected",
    "connectionCreate.onlyReading": "Only reading ones",
    "connectionCreate.reads": "reads",
    "connectionCreate.changes": "changes",
    "connectionCreate.changingNote": "Changing tools ask before every call.",
    "connectionCreate.readsOnly": "This connection only reads.",
    "connectionCreate.outsideReadingCutOne":
      "This connection only reads: an operation that changes data or does not use GET cannot be approved. 1 operation cannot be selected.",
    "connectionCreate.outsideReadingCut":
      "This connection only reads: an operation that changes data or does not use GET cannot be approved. {count} operations cannot be selected.",
    "connectionCreate.effectOf": "Effect of {name}",
    "connectionCreate.effectHint":
      "The server's hint proposes whether a tool reads or changes. Set a tool to reads only if you know it changes nothing.",
    "connectionCreate.approve": "Approve {count} tools",
    "connectionCreate.approveOne": "Approve 1 tool",
    "connectionCreate.later": "Later",
    "connectionCreate.discard": "Discard",
    "connectionCreate.showYaml": "Show as YAML",
    "connectionCreate.hideYaml": "Hide YAML",
    "connectionCreate.addHeading": "Add tools",
    "connectionCreate.addText":
      "A REST API does not name its tools. Decide what this connection reads.",
    "connectionCreate.draftTitle": "Draft with the agent",
    "connectionCreate.draftText":
      "It reads the API description and proposes tools. You review them.",
    "connectionCreate.draftRequest":
      "Draft read-only tools for the connection {title} (id {name}, base address {url}) as a card for me to approve, from the OpenAPI at ",
    "connectionCreate.pasteTitle": "Paste",
    "connectionCreate.pasteText": "You already have the tools as YAML.",
    "connectionCreate.pasteHeading": "Paste tools",
    "connectionCreate.pasteField": "Tools as YAML",
    "connectionCreate.pasteHint":
      "A list of operations, each with name, description, path and its parameters. They read with GET.",
    "connectionCreate.pasteCheck": "Review",
    "connectionCreate.pasteEmpty": "Paste at least one operation.",
    "connectionCreate.pasteShape": "This is no list of operations.",
    "connectionCreate.pasteUnnamed": "Entry {index} names no operation: it needs a name.",
    "connectionCreate.pasteDuplicate": "The operation {name} is listed twice.",
    "connectionCreate.pasteYaml": "This is no valid YAML: {message}",
    "connectionCreate.pasteYamlLine": "This is no valid YAML (line {line}): {message}",
    "connectionCreate.approveRefused": "The tools were not approved:",
    "connectionCreate.toolsLabel": "Tools to approve",
    "connectionCreate.pathParameter": "Path parameter: {name}",
    "connectionCreate.queryParameter": "Query parameter: {name}",
    "connectionCreate.allowedValues": "Allowed values",
    "connectionCreate.draftedIntro": "Drafted in the chat for {title}.",
    "connectionCreate.draftCardTitle": "Tools the agent drafted for the {title} API",
    "connectionCreate.draftCardTitleApi": "Tools the agent drafted for the {title}",
    "connectionCreate.draftCardMeta": "Not connected yet · {count} reading tools",
    "connectionCreate.draftCardMetaOne": "Not connected yet · 1 reading tool",
    "connectionCreate.draftCardOpen": "Review and approve",
    "connectionCreate.draftCardNote": "Nothing is saved before you approve.",
    "connectionCreate.draftCardReader": "Someone who may edit connections approves these tools.",
    "connectionCreate.draftCardNotRest":
      "{name} is no REST API connection: these tools do not fit it.",
    "connectionCreate.draftCardFailed": "The connection could not be read. Try again.",
    "connectionCreate.proposalCardTitle": "Connect {title}",
    "connectionCreate.proposalCardMcp": "MCP server · {address}",
    "connectionCreate.proposalCardRest": "REST API · {address}",
    "connectionCreate.proposalCardOpen": "Set up connection",
    "connectionCreate.proposalCardNote":
      "You enter the key or sign in there. Nothing is saved before you press Connect.",
    "connectionCreate.proposalCardReader": "Someone who may edit connections connects it.",
    "connectionCreate.proposalCardExists": "{title} exists already. Its page is open.",
    "connectionCreate.connectCardReconnectTitle": "Sign in to {title} again",
    "connectionCreate.connectCardConnectText":
      "The agent then works in {title} with your own account. Nobody else uses it.",
    "connectionCreate.connectCardReconnectText":
      "Your sign-in at {title} has ended. Sign in again and the agent carries on.",
    "connectionCreate.connectCardSetupText":
      "{title} is not set up here yet. Set it up, then connect your account.",
    "connectionCreate.connectCardSetup": "Set up",
    "connectionCreate.connectCardAskAdmin":
      "{title} is not set up here yet; ask your administration.",
    "connectionCreate.connectCardAskAdminUse":
      "You may not use {title} here yet; ask your administration.",
    "connectionCreate.connectCardTold": "{title} is connected.",
    "connectionCreate.connectMineReader": "Only the person who asked connects their own account.",
    "connectionCreate.connectMinePassword":
      "Enter the password again under your connections. The agent then carries on.",
    "connectionCreate.connectMineToken":
      "Paste the token again under your connections. The agent then carries on.",
    "connectionCreate.connectMinePasswordFirst":
      "Enter the password under your connections. The agent then carries on.",
    "connectionCreate.connectMineTokenFirst":
      "Paste the token under your connections. The agent then carries on.",
    "connectionCreate.readyTools":
      "{title} is connected ({name}), {count} tools approved for {surfaces}: {tools}.",
    "connectionCreate.readyToolsOne":
      "{title} is connected ({name}), 1 tool approved for {surfaces}: {tools}.",
    "connectionCreate.readyNoTools": "{title} is connected ({name}), no tools approved yet.",
    "connectionCreate.readyDraft": "{title} is connected ({name}). Please draft its tools.",
    "connectionCreate.readySurfaceAgent": "agents",
    "connectionCreate.readySurfaceBridge": "Apps",
    "connectionCreate.readySurfaceWorkflow": "Workflows",
    "connectionCreate.readyAnd": "and"
  },
  de: {
    "connectionCreate.title": "Neue Verbindung",
    "connectionCreate.back": "Zurück",
    "connectionCreate.typesLabel": "Was du verbindest",
    "connectionCreate.ownTitle": "Eigene Verbindung (für Entwickler)",
    "connectionCreate.mcpTitle": "MCP-Server",
    "connectionCreate.mcpText": "Nennt seine Tools selbst.",
    "connectionCreate.restTitle": "REST-API",
    "connectionCreate.restText": "Du legst fest, was sie liest.",
    "connectionCreate.mcpHeading": "MCP-Server verbinden",
    "connectionCreate.restHeading": "REST-API verbinden",
    "connectionCreate.name": "Name",
    "connectionCreate.serverUrl": "Serveradresse",
    "connectionCreate.baseUrl": "Basisadresse",
    "connectionCreate.baseUrlHint": "Jede Abfrage beginnt mit dieser Adresse.",
    "connectionCreate.key": "Schlüssel",
    "connectionCreate.keyHint": "Wird verschlüsselt gespeichert, niemand kann ihn auslesen.",
    "connectionCreate.keyHintMcp":
      "Wird verschlüsselt gespeichert, niemand kann ihn auslesen. Leer lassen, wenn der Server keinen braucht.",
    "connectionCreate.details": "Technische Details",
    "connectionCreate.id": "Id",
    "connectionCreate.idHint": "Die Tools heißen danach. Sie bleibt, wenn du den Namen änderst.",
    "connectionCreate.sendAs": "Schlüssel senden als",
    "connectionCreate.sendAsBearer": "Authorization: Bearer",
    "connectionCreate.sendAsHeader": "Eigener Header",
    "connectionCreate.headerName": "Name des Headers",
    "connectionCreate.headers": "Feste Header",
    "connectionCreate.headersHint":
      "Gehen mit jeder Abfrage mit. Keine Geheimnisse, ein Schlüssel gehört ins Feld Schlüssel.",
    "connectionCreate.headerRowName": "Header",
    "connectionCreate.headerRowValue": "Wert",
    "connectionCreate.headerAdd": "Header hinzufügen",
    "connectionCreate.headerRemove": "Header {name} entfernen",
    "connectionCreate.testPath": "Testpfad",
    "connectionCreate.testPathHint": "Ohne ihn wird die Basisadresse angefragt.",
    "connectionCreate.personContextHeader": "Header für den Personenkontext",
    "connectionCreate.personContextHeaderHint":
      "Aufrufe schicken in diesem Header den Wert mit, der der Person oder dem technischen Konto zugeordnet ist. Aufrufe für jemanden ohne Zuordnung werden abgelehnt.",
    "connectionCreate.cancel": "Abbrechen",
    "connectionCreate.connect": "Verbinden",
    "connectionCreate.connecting": "Verbinde",
    "connectionCreate.steps": "Verbinden",
    "connectionCreate.stepServer": "Server erreicht",
    "connectionCreate.stepKey": "Schlüssel wird geprüft",
    "connectionCreate.stepTools": "Tools lesen",
    "connectionCreate.errorUrl":
      "Unter dieser Adresse antwortet kein Server. Prüf sie und verbinde erneut.",
    "connectionCreate.errorTestPath":
      "Der Testpfad hat nicht erfolgreich geantwortet. Prüf Adresse, Schlüssel und Testpfad und verbinde erneut.",
    "connectionCreate.errorEgress":
      "Eine Netzwerkregel sperrt dieses Ziel. Damit es erlaubt wird, schick dem technischen Team den Host {host}.",
    "connectionCreate.errorKey":
      "Der Server hat den Schlüssel abgelehnt. Gib ihn erneut ein oder erzeuge dort einen neuen.",
    "connectionCreate.errorKeyMissing":
      "Der Server verlangt einen Schlüssel. Gib ihn ein und verbinde erneut.",
    "connectionCreate.errorIdTaken": "Eine Verbindung mit der Id {name} gibt es schon.",
    "connectionCreate.idTaken": "Die Id {name} ist vergeben. Wähle eine andere Id.",
    "connectionCreate.idTakenBy": "Die Id {name} gehört schon der Verbindung „{title}“.",
    "connectionCreate.takenTitle": "„{title}“ hat diese Id schon",
    "connectionCreate.takenIncomplete": "Sie ist unvollständig: gespeichert, aber noch ohne Tools.",
    "connectionCreate.takenOther": "Für eine zweite Verbindung wähle eine andere Id.",
    "connectionCreate.takenOpen": "Öffnen",
    "connectionCreate.takenReconnect": "Erneut verbinden",
    "connectionCreate.takenReplace": "Ersetzen",
    "connectionCreate.replaceTitle": "„{title}“ ersetzen?",
    "connectionCreate.replaceText":
      "„{title}“ wird mit ihrem Schlüssel und ihren Tools gelöscht. Danach wird diese Verbindung unter der Id {name} verbunden.",
    "connectionCreate.replaceFailed":
      "„{title}“ ließ sich nicht löschen, deshalb wurde nichts ersetzt.",
    "connectionCreate.savedOpen": "Verbindung öffnen",
    "connectionCreate.errorFailed":
      "Die Verbindung konnte nicht hergestellt werden. Versuch es erneut.",
    "connectionCreate.held":
      "Wartet auf eine Freigabe im Eingang. Die Verbindung steht in der Liste und verbindet sich, sobald sie freigegeben ist.",
    "connectionCreate.heldTitle": "Wartet auf eine Freigabe",
    "connectionCreate.close": "Schließen",
    "connectionCreate.discardTitle": "Diese Verbindung verwerfen?",
    "connectionCreate.discardText":
      "Sie wurde beim Verbinden gespeichert und hat keine Tools. Verwerfen löscht sie.",
    "connectionCreate.discardConfirm": "Verwerfen",
    "connectionCreate.saved":
      "{name} ist schon gespeichert und steht in der Liste, noch ohne Tools. Korrigiere das Feld und verbinde erneut.",
    "connectionCreate.savedDiscardable":
      "{name} ist schon gespeichert und steht in der Liste, noch ohne Tools. Korrigiere das Feld und verbinde erneut, oder brich ab, um sie zu verwerfen.",
    "connectionCreate.approveHeading": "Tools freigeben",
    "connectionCreate.connectedMcp": "Mit {name} verbunden. Es bietet {count} Tools.",
    "connectionCreate.connectedMcpOne": "Mit {name} verbunden. Es bietet 1 Tool.",
    "connectionCreate.connectedMcpNone": "Mit {name} verbunden. Es bietet noch keine Tools.",
    "connectionCreate.connectedMcpWaiting":
      "Mit {name} verbunden. Seine Tools werden noch gelesen, du findest sie auf der Seite der Verbindung.",
    "connectionCreate.connectedRest": "Mit {name} verbunden. Der Schlüssel wurde angenommen.",
    "connectionCreate.connectedRestNoKey": "Mit {name} verbunden.",
    "connectionCreate.auth": "Anmeldung",
    "connectionCreate.authKey": "Schlüssel",
    "connectionCreate.authOAuth": "OAuth-Anmeldung",
    "connectionCreate.authOAuthClient": "OAuth Client Credentials",
    "connectionCreate.authOAuthHint":
      "Nach dem Verbinden meldet sich eine Person beim Anbieter an. Jeder Aufruf nutzt dieses Konto.",
    "connectionCreate.authOAuthClientHint":
      "Die Verbindung meldet sich mit Client-ID und Client-Secret selbst an, ohne Person.",
    "connectionCreate.oauthAuthorizationUrl": "Autorisierungs-URL",
    "connectionCreate.oauthAuthorizationUrlHint":
      "Die Seite des Anbieters, auf der sich eine Person anmeldet.",
    "connectionCreate.oauthTokenUrl": "Token-URL",
    "connectionCreate.oauthTokenUrlHint": "Hier holt die Verbindung ihre Tokens.",
    "connectionCreate.oauthClientId": "Client-ID",
    "connectionCreate.oauthClientSecret": "Client-Secret",
    "connectionCreate.oauthClientSecretHint":
      "Wird verschlüsselt gespeichert, niemand kann es auslesen. Leer lassen, wenn der Anbieter keines ausgegeben hat.",
    "connectionCreate.oauthClientSecretRequired":
      "Wird verschlüsselt gespeichert, niemand kann es auslesen.",
    "connectionCreate.oauthScopes": "Berechtigungen (Scopes)",
    "connectionCreate.oauthScopesHint": "Durch Leerzeichen getrennt, wie der Anbieter sie nennt.",
    "connectionCreate.oauthRevocationUrl": "Widerrufs-URL",
    "connectionCreate.oauthRevocationUrlHint":
      "Beim Trennen wird die Anmeldung dort widerrufen. Ohne sie wird nur der hier gespeicherte Zugang gelöscht.",
    "connectionCreate.oauthAuthMethod": "Client-Authentifizierung",
    "connectionCreate.oauthAuthMethodPost": "Im Anfragetext (client_secret_post)",
    "connectionCreate.oauthAuthMethodBasic": "HTTP Basic (client_secret_basic)",
    "connectionCreate.oauthParams": "Zusätzliche Parameter",
    "connectionCreate.oauthParamsHint":
      "Werden an die Autorisierungs-URL gehängt, etwa prompt=consent. Keine Geheimnisse.",
    "connectionCreate.oauthParamName": "Parameter",
    "connectionCreate.oauthParamValue": "Wert",
    "connectionCreate.oauthParamAdd": "Parameter hinzufügen",
    "connectionCreate.oauthParamRemove": "Parameter {name} entfernen",
    "connectionCreate.oauthSettings": "OAuth",
    "connectionCreate.stepClient": "Client wird geprüft",
    "connectionCreate.errorClient":
      "Der Anbieter hat Client-ID oder Client-Secret abgelehnt. Prüfe beide und verbinde erneut.",
    "connectionCreate.connectedRestOAuth":
      "Mit {name} verbunden. Aufrufe nutzen das angemeldete Konto.",
    "connectionCreate.connectedRestClient":
      "Mit {name} verbunden. Der Anbieter hat den Client angenommen.",
    "connectionCreate.mayUse": "Nutzen dürfen",
    "connectionCreate.surfaceAgent": "Agenten",
    "connectionCreate.surfaceBridge": "Apps",
    "connectionCreate.surfaceWorkflow": "Workflows",
    "connectionCreate.selected": "{selected} von {count} ausgewählt",
    "connectionCreate.onlyReading": "Nur lesende",
    "connectionCreate.reads": "liest",
    "connectionCreate.changes": "ändert",
    "connectionCreate.changingNote": "Ändernde Tools fragen vor jedem Aufruf nach.",
    "connectionCreate.readsOnly": "Diese Verbindung liest nur.",
    "connectionCreate.outsideReadingCutOne":
      "Diese Verbindung liest nur: Eine Operation, die Daten ändert oder nicht GET nutzt, lässt sich nicht freigeben. 1 Operation ist nicht auswählbar.",
    "connectionCreate.outsideReadingCut":
      "Diese Verbindung liest nur: Eine Operation, die Daten ändert oder nicht GET nutzt, lässt sich nicht freigeben. {count} Operationen sind nicht auswählbar.",
    "connectionCreate.effectOf": "Wirkung von {name}",
    "connectionCreate.effectHint":
      "Der Hinweis des Servers schlägt vor, ob ein Tool liest oder ändert. Stell ein Tool nur auf liest, wenn du weißt, dass es nichts ändert.",
    "connectionCreate.approve": "{count} Tools freigeben",
    "connectionCreate.approveOne": "1 Tool freigeben",
    "connectionCreate.later": "Später",
    "connectionCreate.discard": "Verwerfen",
    "connectionCreate.showYaml": "Als YAML ansehen",
    "connectionCreate.hideYaml": "YAML ausblenden",
    "connectionCreate.addHeading": "Tools hinzufügen",
    "connectionCreate.addText":
      "Eine REST-API nennt ihre Tools nicht selbst. Leg fest, was diese Verbindung liest.",
    "connectionCreate.draftTitle": "Mit dem Agenten entwerfen",
    "connectionCreate.draftText":
      "Liest die API-Beschreibung und schlägt Tools vor. Du prüfst sie.",
    "connectionCreate.draftRequest":
      "Entwirf Lese-Tools für die Verbindung {title} (Id {name}, Basisadresse {url}) als Karte zum Freigeben, aus der OpenAPI unter ",
    "connectionCreate.pasteTitle": "Einfügen",
    "connectionCreate.pasteText": "Du hast die Tools schon als YAML.",
    "connectionCreate.pasteHeading": "Tools einfügen",
    "connectionCreate.pasteField": "Tools als YAML",
    "connectionCreate.pasteHint":
      "Eine Liste von Operationen, jede mit name, description, path und ihren Parametern. Sie lesen mit GET.",
    "connectionCreate.pasteCheck": "Prüfen",
    "connectionCreate.pasteEmpty": "Füge mindestens eine Operation ein.",
    "connectionCreate.pasteShape": "Das ist keine Liste von Operationen.",
    "connectionCreate.pasteUnnamed": "Eintrag {index} nennt keine Operation: Ihm fehlt name.",
    "connectionCreate.pasteDuplicate": "Die Operation {name} steht zweimal in der Liste.",
    "connectionCreate.pasteYaml": "Das ist kein gültiges YAML: {message}",
    "connectionCreate.pasteYamlLine": "Das ist kein gültiges YAML (Zeile {line}): {message}",
    "connectionCreate.approveRefused": "Die Tools wurden nicht freigegeben:",
    "connectionCreate.toolsLabel": "Tools zum Freigeben",
    "connectionCreate.pathParameter": "Pfadparameter: {name}",
    "connectionCreate.queryParameter": "Abfrageparameter: {name}",
    "connectionCreate.allowedValues": "Erlaubte Werte",
    "connectionCreate.draftedIntro": "Entwurf aus dem Chat für {title}.",
    "connectionCreate.draftCardTitle": "Werkzeuge, die der Agent für die {title}-API entworfen hat",
    "connectionCreate.draftCardTitleApi": "Werkzeuge, die der Agent für die {title} entworfen hat",
    "connectionCreate.draftCardMeta": "Noch nicht verbunden · {count} lesende Werkzeuge",
    "connectionCreate.draftCardMetaOne": "Noch nicht verbunden · 1 lesendes Werkzeug",
    "connectionCreate.draftCardOpen": "Prüfen und freigeben",
    "connectionCreate.draftCardNote": "Gespeichert wird erst mit deiner Freigabe.",
    "connectionCreate.draftCardReader": "Freigeben kann, wer Verbindungen bearbeiten darf.",
    "connectionCreate.draftCardNotRest":
      "{name} ist keine REST-API-Verbindung: Diese Tools passen nicht zu ihr.",
    "connectionCreate.draftCardFailed":
      "Die Verbindung ließ sich nicht lesen. Versuch es noch einmal.",
    "connectionCreate.proposalCardTitle": "{title} verbinden",
    "connectionCreate.proposalCardMcp": "MCP-Server · {address}",
    "connectionCreate.proposalCardRest": "REST-API · {address}",
    "connectionCreate.proposalCardOpen": "Verbindung einrichten",
    "connectionCreate.proposalCardNote":
      "Den Schlüssel gibst du dort ein oder meldest dich an. Gespeichert wird erst mit Verbinden.",
    "connectionCreate.proposalCardReader": "Verbinden kann, wer Verbindungen bearbeiten darf.",
    "connectionCreate.proposalCardExists": "{title} gibt es schon. Ihre Seite ist offen.",
    "connectionCreate.connectCardReconnectTitle": "Bei {title} neu anmelden",
    "connectionCreate.connectCardConnectText":
      "Der Agent arbeitet dann mit deinem eigenen Konto in {title}. Niemand sonst nutzt es.",
    "connectionCreate.connectCardReconnectText":
      "Deine Anmeldung bei {title} ist abgelaufen. Melde dich neu an, dann macht der Agent weiter.",
    "connectionCreate.connectCardSetupText":
      "{title} ist hier noch nicht eingerichtet. Richte es ein, danach verbindest du dein Konto.",
    "connectionCreate.connectCardSetup": "Einrichten",
    "connectionCreate.connectCardAskAdmin":
      "{title} ist hier noch nicht eingerichtet; frag deine Administration.",
    "connectionCreate.connectCardAskAdminUse":
      "Du darfst {title} hier noch nicht nutzen; frag deine Administration.",
    "connectionCreate.connectCardTold": "{title} ist verbunden.",
    "connectionCreate.connectMineReader":
      "Nur die Person, die danach gefragt hat, verbindet ihr eigenes Konto.",
    "connectionCreate.connectMinePassword":
      "Gib das Passwort unter deinen Verbindungen neu ein. Danach macht der Agent weiter.",
    "connectionCreate.connectMineToken":
      "Füg den Token unter deinen Verbindungen neu ein. Danach macht der Agent weiter.",
    "connectionCreate.connectMinePasswordFirst":
      "Gib das Passwort unter deinen Verbindungen ein. Danach macht der Agent weiter.",
    "connectionCreate.connectMineTokenFirst":
      "Füg den Token unter deinen Verbindungen ein. Danach macht der Agent weiter.",
    "connectionCreate.readyTools":
      "{title} ist verbunden ({name}), {count} Werkzeuge freigegeben für {surfaces}: {tools}.",
    "connectionCreate.readyToolsOne":
      "{title} ist verbunden ({name}), 1 Werkzeug freigegeben für {surfaces}: {tools}.",
    "connectionCreate.readyNoTools":
      "{title} ist verbunden ({name}), noch keine Werkzeuge freigegeben.",
    "connectionCreate.readyDraft": "{title} ist verbunden ({name}). Entwirf bitte die Werkzeuge.",
    "connectionCreate.readySurfaceAgent": "Agenten",
    "connectionCreate.readySurfaceBridge": "Apps",
    "connectionCreate.readySurfaceWorkflow": "Workflows",
    "connectionCreate.readyAnd": "und"
  }
});
