// @rights-copy: included in the rights wording guard.
import { defineTranslations } from "./translation-area";

export const connections = defineTranslations({
  en: {
    "connections.personContextAppUnavailable":
      "Person context is not available in Apps yet. Remove App exposure or the person context header.",
    "connections.description":
      "Connections give your agents access to other services, such as your own mailbox or shared folders.",
    "connections.catalogueUpdateRequired":
      "This connection was set up from an earlier version of its catalogue entry. Update it to the current version at the top of this page first.",
    "connections.releaseNotice":
      "This connection comes with the system setup. The technical team changes it there; it cannot be changed here.",
    "connections.new": "New connection",
    "myConnections.title": "My connections",
    "myConnections.description":
      "Your own accounts with other services. Only you use them. In shared chats, only you see what agents read from them until you share it.",
    "myConnections.addOwn": "Add your own server",
    "myConnections.addOwnMailbox": "Add your own mailbox",
    "myConnections.empty":
      "Nothing here needs your own account yet. An administrator sets that up.",
    "myConnections.emptyMayAdd":
      "You have not connected anything yet. When an agent needs your own account with a service, the service shows up here.",
    "myConnections.ownServerLine": "A server you added yourself. Only you use it.",
    "myConnections.usedBy": "Used by {agents}",
    "myConnections.usedByNone": "No agent uses this connection yet",
    "myConnections.inMyChats": "Use in my chats",
    "myConnections.inMyChatsOff": "Switched off for your chats. No agent uses it there.",
    "myConnections.inMyChatsFailed": "The switch could not be saved. Try again.",
    "myConnections.inSharedChats": "In shared chats",
    "myConnections.inSharedChats.showFirst": "Show me first",
    "myConnections.inSharedChats.notUsed": "Not used",
    "myConnections.inSharedChatsLocked": "Turned off for shared chats by your administration.",
    "myConnections.inSharedChatsFailed": "The setting could not be saved. Try again.",
    "sharedChatLimits.title": "Personal connections in shared chats",
    "sharedChatLimits.text":
      "In a chat others read, an agent may use a person's own account for that person. Only they see what it reads until they share it, and each change asks them first. Here you can turn that off for everyone, by service or kind of connection.",
    "sharedChatLimits.typeLine": "Every personal connection of this kind",
    "sharedChatLimits.mcp": "Own MCP servers",
    "sharedChatLimits.entryLine": "Personal connections to this service",
    "sharedChatLimits.entryOfTypeLine": "Personal connections to this service, otherwise as {type}",
    "sharedChatLimits.inherit": "As its kind",
    "sharedChatLimits.showFirst": "Show the person first",
    "sharedChatLimits.notUsed": "Not used",
    "sharedChatLimits.failed": "The limit could not be saved. Try again.",
    "myConnections.connectLabel": "Connect {title}",
    "myConnections.noToolsYet":
      "No tools chosen yet. Under “Change tools”, pick what your agents may use.",
    "connections.tabs": "Views",
    "connections.manageTab": "Manage",
    "connections.instanceTitle": "Connections set up here",
    "connections.instanceText":
      "What agents, apps and workflows work with. Each row says whose account it uses.",
    "connections.sharedTitle": "Set up by your organisation",
    "connections.sharedText":
      "These run on one shared access. There is nothing for you to connect: agents use them in your chats by themselves.",
    "connections.accountShared": "One shared access",
    "connections.accountPersonal": "Each person's own account",
    "connections.peopleConnectedShort": "connected",
    "connections.othersOwn": "Added by others",
    "connections.othersOwnText":
      "Servers other people added for themselves. Only they can use them; you can switch them off or delete them.",
    "connections.onlyFor": "Only for {name}",
    "connections.onlyForDeleted": "Only for a deleted account",
    "connections.titleLabel": "Name",
    "connections.deleteTitle": "Delete connection '{name}'?",
    "connections.deleteDescription":
      "Its credential is deleted with it, and nothing can call it afterwards. The account in the outside system stays as it is.",
    "connections.emptyReadOnly": "No connections yet.",
    "connections.create": "Create connection",
    "connections.serverTitle": "Server",
    "connections.serverDescription":
      "The remote MCP server this connection reaches. Only allowed hosts can be reached.",
    "connections.url": "Server address",
    "connections.urlHint":
      "The https address of the server with the path of its MCP endpoint, as its provider gives it. Moving to another server removes the key entered for this one.",
    "connections.authTitle": "Authentication",
    "connections.authDescription": "How the connection proves itself to the server.",
    "connections.authOAuth": "OAuth sign-in",
    "connections.authOAuthText":
      "A person signs in at the provider under Sign-in, and every call uses that account.",
    "connections.authNone": "None",
    "connections.authNoneText": "The server asks for no credential.",
    "connections.authBearer": "Bearer token",
    "connections.authBearerText": "The key is sent in the Authorization header.",
    "connections.authHeader": "Key in a header",
    "connections.authHeaderText": "The key is sent in a header the server names.",
    "connections.authOAuthClient": "OAuth client credentials",
    "connections.authOAuthClientText":
      "The connection signs in as its own client, with client ID and client secret, without a person.",
    "connections.headerName": "Header name",
    "connections.headerNameHint": "The header the server reads the key from, such as X-API-Key.",
    "connections.secret": "Key",
    "connections.secretHint":
      "Stored encrypted. Nobody can read it back, you included. To change it, enter a new one.",
    "connections.secretReplace": "Enter a new key",
    "connections.secretEnter": "Enter the key",
    "connections.secretSave": "Save key",
    "connections.secretSaved": "The key was saved.",
    "connections.secretFailed": "The key could not be saved.",
    "connections.secretCancel": "Cancel",
    "connections.testCredentialTitle": "Test credential",
    "connections.testCredentialDescription":
      "A second key, for the outside system's test or sandbox account. Drafts of Apps and Workflow test runs call the system with it, reading and changing. Published Apps, Workflow runs and agents never use it.",
    "connections.testCredentialState": "Test credential",
    "connections.testCredentialStateSet": "Set",
    "connections.testCredentialStateNotSet": "Not set",
    "connections.testCredentialStateStale": "No longer fits",
    "connections.testCredentialStaleNotice":
      "The connection's address or sign-in changed after the test credential was set. Drafts' calls are refused until you enter it again or remove it; they never use the live key instead.",
    "connections.testCredentialAccount": "Test account",
    "connections.testCredentialAccountHint":
      "How you recognise the test account, such as its user name. Optional.",
    "connections.testCredentialEndpoint": "Test address",
    "connections.testCredentialEndpointHint":
      "Where the test system answers, if not at the connection's address. An address that may not be reached is refused when you save. Optional.",
    "connections.testCredentialSetAt": "Set",
    "connections.testCredentialSetBy": "{time}, by {name}",
    "connections.testCredentialValue": "Test key",
    "connections.testCredentialValueHint":
      "Stored encrypted. Nobody can read it back, you included. To change it, enter a new one.",
    "connections.testCredentialEnter": "Enter a test credential",
    "connections.testCredentialReplace": "Enter a new test credential",
    "connections.testCredentialSave": "Save test credential",
    "connections.testCredentialSaved": "The test credential was saved.",
    "connections.testCredentialFailed": "The test credential could not be saved.",
    "connections.testCredentialRemove": "Remove test credential",
    "connections.testCredentialRemoveTitle": "Remove the test credential?",
    "connections.testCredentialRemoveBody":
      "Drafts' changing calls are simulated again, and their reading calls use the live key. The test key is deleted and cannot be brought back.",
    "connections.testCredentialRemoved": "The test credential was removed.",
    "connections.testCredentialRemoveFailed": "The test credential could not be removed.",
    "connections.settingsEdit": "Edit",
    "connections.settingsSave": "Save settings",
    "connections.settingsCancel": "Cancel",
    "connections.refusedAddress":
      "Enter the address as a web address that starts with https:// or http://, such as https://example.com/api, without user name, password, query (?) or fragment (#).",
    "connections.refusedHeaders":
      "These headers were not accepted. Check each header's name and value.",
    "connections.refusedName": "This name was not accepted. Choose another one.",
    "connections.refusedOperation": "This tool was not accepted.",
    "connections.refusedSettings":
      "These settings were not accepted. Check that the address starts with https:// or http:// and has no user name, password, query or fragment.",
    "connections.refusedTestPath":
      "Enter the test path as a path that starts with /, without query (?).",
    "connections.refusedOAuth":
      "Check the OAuth addresses: https, without user name or fragment. Extra parameters may not name a parameter of the protocol.",
    "connections.refusedOAuthEgress":
      "A network rule blocks an address of the sign-in server. Send the technical team the host named in the details.",
    "connections.refusedUnknown": "This connection was not accepted.",
    "connections.reasonWho":
      "Only people who may view the System pages, such as an admin for all workspaces, see why: here, under Technical details.",
    "connections.reasonPersonal":
      "A personal connection cannot be tested here, and its tools cannot be read here: each person's account is used only by their own agent in a private chat.",
    "connections.reasonUnavailable": "This connection cannot be used here right now.",
    "connections.reasonNotConfigured":
      "The settings of this connection do not fit its type. Check the address and how the key is sent.",
    "connections.reasonSecretStore":
      "Keys cannot be stored here yet. The technical team has to set up key storage first.",
    "connections.reasonTypeUnknown": "This kind of connection is not offered here.",
    "connections.reasonManagedClient":
      "There is no sign-in client for this service here yet. The technical team sets one up.",
    "connections.reasonCatalogue": "This service is not offered here.",
    "connections.reasonPersonContext":
      "Your account has no person context on this connection. An admin maps it on the connection's page.",
    "connections.incomplete": "Incomplete",
    "connections.incompleteRow": "Saved, but no tools yet.",
    "connections.incompleteRemove": "Remove {name}",
    "connections.writeFailed": "The change could not be saved.",
    "connections.typeToolsTitle": "Tools to approve",
    "connections.typeToolsDescription":
      "The tools its type offers that are not approved yet. None is enabled until you approve it.",
    "connections.discoveredTitle": "Discovered tools",
    "connections.discoveredDescription":
      "Tools the server offers that this connection does not accept. Nobody can call one until it is accepted.",
    "connections.discoveredEmpty": "The server offers no tool that is not accepted.",
    "connections.discoveredWaiting": "Reading the tools of the server.",
    "connections.discoveredNever": "The tools of the server have not been read yet.",
    "connections.discoveredFailed": "The tools could not be read. Test the connection to see why.",
    "connections.discoveredSignInShared":
      "Nobody is signed in to this connection yet, so its tools cannot be read. Sign in under Sign-in, and the tools are read after that.",
    "connections.discoveredSignInOwn":
      "You have not connected your own account yet, so the tools cannot be read. Connect it under Sign-in, then choose Read tools again.",
    "connections.discoveredSignInGo": "Go to sign-in",
    "connections.discoverAgain": "Read tools again",
    "connections.discoverHeld": "Reading the tools waits for approval in the Inbox.",
    "connections.discoverFailed": "The tools could not be read again.",
    "connections.removeOperation": "Remove",
    "connections.acceptNewDescription": "Accept new description",
    "connections.healthNotConfiguredNextRuntime":
      "Enter the key under Credential. Then test again.",
    "connections.healthUnauthorizedNextRuntime":
      "Enter a new key under Credential. Then test again.",
    "connections.healthUnauthorizedTextNoKey":
      "The outside system refuses access without a credential, and this connection sends none.",
    "connections.healthUnauthorizedNextNoKey":
      "The server asks for a key, and this connection sends none. Under Settings, choose Edit, set how the key is sent and save. Then enter the key.",
    "connections.secretRemove": "Remove key",
    "connections.secretRemoveTitle": "Remove the key?",
    "connections.secretRemoveAgents":
      "The key is deleted and the connection sends no key from now on. Calls of {users} are refused by a server that asks for a key.",
    "connections.secretRemoveNoAgents":
      "The key is deleted and the connection sends no key from now on. Nothing you can see uses this connection; its calls are refused by a server that asks for a key.",
    "connections.healthSecretUnreadableNextRuntime":
      "Enter the key again under Credential. Then test again.",
    "connections.healthUnavailableNextRuntime":
      "Check the address under Settings and change it if it is wrong.",
    "connections.disabled": "Disabled",
    "connections.empty": "No connections yet. A connection holds the access to an outside system.",
    "connections.healthFailed": "Failed",
    "connections.healthFailedNext": "Test again. If it fails again, ask the technical team.",
    "connections.healthFailedText": "The test failed without giving a reason.",
    "connections.healthNetworkDeniedNext":
      "The technical team allows access to this host and restarts the system. Then test again.",
    "connections.healthNotConfiguredNext":
      "The technical team supplies the credential and restarts the system. Then test again.",
    "connections.healthSecretUnreadableNext":
      "The technical team restores the key the credential was stored with, or supplies the credential again, and restarts the system. Then test again.",
    "connections.healthUnauthorizedNext":
      "The technical team sets a new credential and restarts the system. Then test again.",
    "connections.healthUnavailableNext":
      "Check the address under Settings. The technical team can change it.",
    "connections.statusDescription": "Whether the outside system can be reached.",
    "connections.accessTitle": "Who may use it",
    "connections.accessDescription":
      "The roles first, then each person, group and service principal with a right of their own, and what they may do. Workspace members use it through Available in and are not listed here.",
    "connections.accessEmpty": "No role and nobody has a right on this Connection.",
    "connections.accessFailed": "Who may use this Connection could not be loaded.",
    "connections.accessRole": "Role",
    "connections.accessGroup": "Group",
    "connections.accessServicePrincipal": "Service principal",
    "connections.accessPrincipalDisabled": "Disabled",
    "connections.accessHoldersNotShown":
      "People, groups and custom roles with a right are shown to those who manage users.",
    "connections.agentsTitle": "Used by",
    "connections.agentsDescription": "The agents that carry a tool of this connection.",
    "connections.agentsEmpty": "No agent carries a tool of this connection.",
    "connections.agentTool": "1 tool",
    "connections.agentTools": "{count} tools",
    "connections.authScheme": "Authentication",
    "connections.connectorType": "Connector type",
    "connections.credential": "Credential",
    "connections.credentialNeverShown":
      "The credential stays in protected storage. This page shows only whether it is there.",
    "connections.credentialNoneNeeded": "None needed",
    "connections.credentialNoneNeededText": "The outside system asks for no credential.",
    "connections.credentialNotSet": "Not set",
    "connections.credentialSet": "Set",
    "connections.credentialSetVersion": "Set, version {version}",
    "connections.credentialUnreadable": "Unreadable",
    "connections.descriptionLabel": "Description",
    "connections.detailFailed": "The status of this connection could not be read.",
    "connections.disabledNotice": "This connection is disabled. Nothing can call it.",
    "connections.effectChanging": "Changing",
    "connections.effectReading": "Reading",
    "connections.enabled": "Enabled",
    "connections.exposeOutside": "Outside clients (CLI, MCP)",
    "connections.exposeOutsideHint":
      "What a call returns is copied to the computer that holds the key.",
    "connections.exposureAgent": "Agents",
    "connections.exposureBridge": "Apps",
    "connections.exposureNone": "Nobody can call it",
    "connections.exposureOutside": "Outside clients",
    "connections.exposureWorkflow": "Workflows",
    "connections.healthNetworkDenied": "Network denied",
    "connections.healthNetworkDeniedText":
      "Access to this address is not allowed. Its host is not among the allowed outside addresses.",
    "connections.healthNeverTested": "Not tested",
    "connections.healthNeverTestedText": "This connection has not been tested yet.",
    "connections.healthPersonal": "Each person connects",
    "connections.healthPersonalText":
      "Each person connects their own account, in chat or under Settings > You > Connections. There is no key to enter here.",
    "connections.healthPersonalTextManaged":
      "The app registration is already set up. Each person connects their own account, in chat or under Settings > You > Connections. There is nothing to enter here.",
    "connections.healthSignInNeeded": "Sign-in needed",
    "connections.healthSignInNeededText":
      "This connection signs in at its provider with OAuth, and nobody is signed in.",
    "connections.healthSignInNeededNext":
      "An administrator signs in under Sign-in. Until then nothing can call the connection.",
    "connections.healthNotConfigured": "Not configured",
    "connections.healthNotConfiguredText":
      "The credential of this connection is missing. Until the technical team supplies it, no call reaches the outside system.",
    "connections.healthReady": "Ready",
    "connections.healthReadyText": "The outside system answered the test.",
    "connections.healthSecretUnreadable": "Credential unreadable",
    "connections.healthSecretUnreadableText":
      "A credential is stored, but it cannot be read. Until it is set again, no call reaches the outside system.",
    "connections.healthTesting": "Testing",
    "connections.healthTestingText": "Asking the outside system. This can take a moment.",
    "connections.healthUnauthorized": "Unauthorized",
    "connections.healthUnauthorizedText":
      "The outside system refused the credential. It may be wrong, expired or revoked.",
    "connections.healthUnavailable": "Unavailable",
    "connections.healthUnavailableText":
      "The outside system did not answer the test. It may be down, or its address may be wrong.",
    "connections.kind": "Connections",
    "connections.kindSingular": "Connection",
    "connections.lastTested": "Last tested {time}",
    "connections.missing": "There is no connection with the id {name}.",
    "connections.operationExposure": "Callable by",
    "connections.paging": "Paged by",
    "connections.pagingCursor": "cursor from {cursor} of each answer, sent as {param}",
    "connections.pagingNextLink": "next address from {cursor} of each answer, sent as {param}",
    "connections.pagingOffset": "row offset in {param}, {size} per page in {sizeParam}",
    "connections.pagingPage": "page number in {param}, {size} per page in {sizeParam}",
    "connections.pagingStart": "{text}, starting at {start}",
    "connections.operationsTitle": "Operations",
    "connections.operationsDescription":
      "What this connection can do in the outside system, and who may call it.",
    "connections.operationsEmpty": "Agents may not do anything with this connection yet.",
    "connections.search": "Search connections",
    "connections.settingsTitle": "Settings",
    "connections.settingsDescription":
      "How the connection reaches the outside system. No setting is a credential.",
    "connections.sharedAccountTitle": "One shared account",
    "connections.sharedAccountText":
      "Every call through this connection uses the same account in the outside system. Everyone who may use the connection sees what that account sees, whatever their own rights there are.",
    "connections.statusAwaitingDiscovery": "Awaiting discovery",
    "connections.statusAwaitingDiscoveryText":
      "This operation has not been read from the outside system yet. It cannot be called until then.",
    "connections.statusDisabled": "Disabled",
    "connections.statusDisabledText": "Switched off in the system setup.",
    "connections.statusNeedsReview": "Needs review",
    "connections.statusNeedsReviewText":
      "The outside system now describes this operation differently than was accepted. It cannot be called until someone who may change this connection accepts the new description.",
    "connections.statusNeedsReviewFingerprint": "New fingerprint:",
    "connections.statusReady": "Ready",
    "connections.statusTitle": "Status",
    "connections.statusUnknown": "Unknown",
    "connections.statusUnknownText":
      "The outside system does not offer this operation. It cannot be called.",
    "connections.test": "Test connection",
    "connections.testFailed": "The test could not be run.",
    "connections.testHeld": "The test waits for approval in the Inbox. It has not run yet.",
    "connections.testNotAllowed":
      "You can read this connection. Testing it needs the right to change connections across all workspaces.",
    "connections.testRefused": "You may not test this connection. You can read it.",
    "connections.toolsHeld": "Tools of connections this agent holds",
    "connections.personContextTitle": "Person context",
    "connections.personContextDescription":
      "The value each call sends for the person or service principal it runs for.",
    "connections.personContextHeader": "Header",
    "connections.personContextExplain":
      "Nobody is mapped automatically. Map each person and each service principal on its own. A call for someone without a mapping is refused.",
    "connections.personContextKind": "Mapping for",
    "connections.personContextKindUser": "Person",
    "connections.personContextSubjectId": "ID",
    "connections.personContextSubjectIdHint":
      "The ID assigned to the person or service principal here.",
    "connections.personContextShow": "Show mapping",
    "connections.personContextChoosePerson": "Choose a person",
    "connections.personContextChoosePrincipal": "Choose a service principal",
    "connections.personContextNoPeople": "There are no people yet.",
    "connections.personContextNoPrincipals": "There are no service principals yet.",
    "connections.personContextListFailed": "The list could not be loaded.",
    "connections.personContextPeopleHidden":
      "Choosing a person by name needs the right to manage users. Someone with that right can map people here.",
    "connections.personContextPrincipalsHidden":
      "Choosing a service principal by name needs the right to manage service principals. Someone with that right can map them here.",
    "connections.personContextEnterId": "Enter a technical ID instead",
    "connections.personContextReadFailed": "The mapping could not be read.",
    "connections.personContextMapped": "Mapped",
    "connections.personContextUnmapped": "Not mapped",
    "connections.personContextUnmappedText":
      "Calls on this connection for them are refused until you save a value.",
    "connections.personContextValue": "Value sent in {header}",
    "connections.personContextValueHint": "Only people who may change this connection see it.",
    "connections.personContextSave": "Save mapping",
    "connections.personContextRemove": "Remove mapping",
    "connections.personContextConflict":
      "Someone changed this mapping in the meantime. The current state is shown; check it and save again.",
    "connections.personContextWriteFailed": "The mapping was not saved.",
    "connections.toolsLoading": "The connections are being checked.",
    "connections.toolsOpenConnection": "Open connection",
    "connections.toolsSelected": "{selected} of {count} selected",
    "connections.toolsUnavailableText":
      "These tools are no longer offered to this agent. The agent keeps each one until you remove it.",
    "connections.toolsUnavailableTitle": "No longer available",
    "connections.toolsUnknown":
      "The connections could not be read, so this was not checked. The agent keeps it until you remove it."
  },
  de: {
    "connections.personContextAppUnavailable":
      "Personenkontext ist in Apps noch nicht verfügbar. Entfernen Sie die App-Freigabe oder den Header für den Personenkontext.",
    "connections.description":
      "Verbindungen geben deinen Agenten Zugang zu anderen Diensten, etwa zu deinem eigenen Postfach oder zu gemeinsamen Ordnern.",
    "connections.catalogueUpdateRequired":
      "Diese Verbindung wurde mit einer früheren Version ihres Katalogeintrags eingerichtet. Aktualisiere sie zuerst oben auf dieser Seite auf die aktuelle Version.",
    "connections.releaseNotice":
      "Diese Verbindung gehört zur Einrichtung des Systems. Das technische Team ändert sie dort; hier lässt sie sich nicht ändern.",
    "connections.new": "Neue Verbindung",
    "myConnections.title": "Meine Verbindungen",
    "myConnections.description":
      "Deine eigenen Konten bei anderen Diensten. Nur du nutzt sie. In geteilten Chats siehst nur du, was Agenten daraus lesen, bis du es teilst.",
    "myConnections.addOwn": "Eigenen Server hinzufügen",
    "myConnections.addOwnMailbox": "Eigenes Postfach hinzufügen",
    "myConnections.empty":
      "Noch braucht keine Verbindung dein eigenes Konto. Eine Administratorin oder ein Administrator richtet das ein.",
    "myConnections.emptyMayAdd":
      "Du hast noch nichts verbunden. Sobald ein Agent dein eigenes Konto bei einem Dienst braucht, erscheint der Dienst hier.",
    "myConnections.ownServerLine": "Ein Server, den du selbst hinzugefügt hast. Nur du nutzt ihn.",
    "myConnections.usedBy": "Genutzt von {agents}",
    "myConnections.usedByNone": "Noch kein Agent nutzt diese Verbindung",
    "myConnections.inMyChats": "In meinen Chats verwenden",
    "myConnections.inMyChatsOff": "Für deine Chats ausgeschaltet. Dort nutzt sie kein Agent.",
    "myConnections.inMyChatsFailed":
      "Der Schalter konnte nicht gespeichert werden. Versuch es noch einmal.",
    "myConnections.inSharedChats": "In geteilten Chats",
    "myConnections.inSharedChats.showFirst": "Erst mir zeigen",
    "myConnections.inSharedChats.notUsed": "Nicht verwenden",
    "myConnections.inSharedChatsLocked":
      "Von deiner Administration für geteilte Chats ausgeschaltet.",
    "myConnections.inSharedChatsFailed":
      "Die Einstellung konnte nicht gespeichert werden. Versuch es noch einmal.",
    "sharedChatLimits.title": "Persönliche Verbindungen in geteilten Chats",
    "sharedChatLimits.text":
      "In einem Chat, den andere lesen, darf ein Agent das eigene Konto einer Person für sie nutzen. Was er liest, sieht nur sie, bis sie es teilt, und jede Änderung fragt sie vorher. Hier schaltest du das für alle aus, je Dienst oder Art der Verbindung.",
    "sharedChatLimits.typeLine": "Jede persönliche Verbindung dieser Art",
    "sharedChatLimits.mcp": "Eigene MCP-Server",
    "sharedChatLimits.entryLine": "Persönliche Verbindungen zu diesem Dienst",
    "sharedChatLimits.entryOfTypeLine":
      "Persönliche Verbindungen zu diesem Dienst, sonst wie {type}",
    "sharedChatLimits.inherit": "Wie die Art",
    "sharedChatLimits.showFirst": "Erst der Person zeigen",
    "sharedChatLimits.notUsed": "Nicht verwenden",
    "sharedChatLimits.failed":
      "Die Grenze konnte nicht gespeichert werden. Versuch es noch einmal.",
    "myConnections.connectLabel": "{title} verbinden",
    "myConnections.noToolsYet":
      "Noch keine Tools ausgewählt. Wähl unter „Tools ändern“, was deine Agenten nutzen dürfen.",
    "connections.tabs": "Ansichten",
    "connections.manageTab": "Verwalten",
    "connections.instanceTitle": "Hier eingerichtete Verbindungen",
    "connections.instanceText":
      "Womit Agenten, Apps und Workflows arbeiten. Jede Zeile sagt, wessen Konto sie nutzt.",
    "connections.sharedTitle": "Von deiner Organisation eingerichtet",
    "connections.sharedText":
      "Diese Verbindungen laufen über einen gemeinsamen Zugang. Du musst nichts verbinden: Agenten nutzen sie in deinen Chats von selbst.",
    "connections.accountShared": "Gemeinsamer Zugang",
    "connections.accountPersonal": "Jede Person mit eigenem Konto",
    "connections.peopleConnectedShort": "verbunden",
    "connections.othersOwn": "Von anderen hinzugefügt",
    "connections.othersOwnText":
      "Server, die andere Personen für sich selbst hinzugefügt haben. Nur sie können sie nutzen; du kannst sie ausschalten oder löschen.",
    "connections.onlyFor": "Nur für {name}",
    "connections.onlyForDeleted": "Nur für ein gelöschtes Konto",
    "connections.titleLabel": "Name",
    "connections.deleteTitle": "Verbindung „{name}“ löschen?",
    "connections.deleteDescription":
      "Ihre Zugangsdaten werden mit ihr gelöscht, und danach kann nichts sie aufrufen. Das Konto im externen System bleibt, wie es ist.",
    "connections.emptyReadOnly": "Noch keine Verbindungen.",
    "connections.create": "Verbindung anlegen",
    "connections.serverTitle": "Server",
    "connections.serverDescription":
      "Der entfernte MCP-Server, den diese Verbindung erreicht. Nur erlaubte Hosts können erreicht werden.",
    "connections.url": "Serveradresse",
    "connections.urlHint":
      "Die https-Adresse des Servers mit dem Pfad seines MCP-Endpunkts, wie sein Anbieter sie angibt. Beim Wechsel zu einem anderen Server wird der für diesen eingegebene Schlüssel entfernt.",
    "connections.authTitle": "Authentifizierung",
    "connections.authDescription": "Wie sich die Verbindung beim Server ausweist.",
    "connections.authOAuth": "Anmeldung mit OAuth",
    "connections.authOAuthText":
      "Eine Person meldet sich unter Anmeldung beim Anbieter an, und jeder Aufruf nutzt dieses Konto.",
    "connections.authNone": "Keine",
    "connections.authNoneText": "Der Server verlangt keine Zugangsdaten.",
    "connections.authBearer": "Bearer-Token",
    "connections.authBearerText": "Der Schlüssel wird im Authorization-Header gesendet.",
    "connections.authHeader": "Schlüssel in einem Header",
    "connections.authHeaderText":
      "Der Schlüssel wird in einem Header gesendet, den der Server nennt.",
    "connections.authOAuthClient": "OAuth Client Credentials",
    "connections.authOAuthClientText":
      "Die Verbindung meldet sich mit Client-ID und Client-Secret selbst an, ohne Person.",
    "connections.headerName": "Header-Name",
    "connections.headerNameHint":
      "Der Header, aus dem der Server den Schlüssel liest, etwa X-API-Key.",
    "connections.secret": "Schlüssel",
    "connections.secretHint":
      "Wird verschlüsselt gespeichert. Niemand kann ihn wieder auslesen, auch du nicht. Zum Ändern gibst du einen neuen ein.",
    "connections.secretReplace": "Neuen Schlüssel eingeben",
    "connections.secretEnter": "Schlüssel eingeben",
    "connections.secretSave": "Schlüssel speichern",
    "connections.secretSaved": "Der Schlüssel wurde gespeichert.",
    "connections.secretFailed": "Der Schlüssel konnte nicht gespeichert werden.",
    "connections.secretCancel": "Abbrechen",
    "connections.testCredentialTitle": "Testzugang",
    "connections.testCredentialDescription":
      "Ein zweiter Schlüssel, für das Test- oder Sandbox-Konto des Systems. Entwürfe von Apps und Testläufe von Workflows rufen das System damit auf, lesend und ändernd. Veröffentlichte Apps, Workflow-Läufe und Agenten nutzen ihn nie.",
    "connections.testCredentialState": "Testzugang",
    "connections.testCredentialStateSet": "Gesetzt",
    "connections.testCredentialStateNotSet": "Nicht gesetzt",
    "connections.testCredentialStateStale": "Passt nicht mehr",
    "connections.testCredentialStaleNotice":
      "Adresse oder Anmeldung der Verbindung haben sich geändert, nachdem der Testzugang gesetzt wurde. Aufrufe von Entwürfen werden abgelehnt, bis du ihn neu eingibst oder entfernst; den Live-Schlüssel nutzen sie nie stattdessen.",
    "connections.testCredentialAccount": "Testkonto",
    "connections.testCredentialAccountHint":
      "Woran du das Testkonto erkennst, etwa sein Benutzername. Optional.",
    "connections.testCredentialEndpoint": "Testadresse",
    "connections.testCredentialEndpointHint":
      "Wo das Testsystem antwortet, falls nicht unter der Adresse der Verbindung. Eine Adresse, die nicht erreicht werden darf, wird beim Speichern abgelehnt. Optional.",
    "connections.testCredentialSetAt": "Gesetzt",
    "connections.testCredentialSetBy": "{time}, von {name}",
    "connections.testCredentialValue": "Testschlüssel",
    "connections.testCredentialValueHint":
      "Wird verschlüsselt gespeichert. Niemand kann ihn wieder auslesen, auch du nicht. Zum Ändern gibst du einen neuen ein.",
    "connections.testCredentialEnter": "Testzugang eingeben",
    "connections.testCredentialReplace": "Neuen Testzugang eingeben",
    "connections.testCredentialSave": "Testzugang speichern",
    "connections.testCredentialSaved": "Der Testzugang wurde gespeichert.",
    "connections.testCredentialFailed": "Der Testzugang konnte nicht gespeichert werden.",
    "connections.testCredentialRemove": "Testzugang entfernen",
    "connections.testCredentialRemoveTitle": "Testzugang entfernen?",
    "connections.testCredentialRemoveBody":
      "Ändernde Aufrufe von Entwürfen werden wieder simuliert, lesende nutzen den Live-Schlüssel. Der Testschlüssel wird gelöscht und lässt sich nicht zurückholen.",
    "connections.testCredentialRemoved": "Der Testzugang wurde entfernt.",
    "connections.testCredentialRemoveFailed": "Der Testzugang konnte nicht entfernt werden.",
    "connections.settingsEdit": "Bearbeiten",
    "connections.settingsSave": "Einstellungen speichern",
    "connections.settingsCancel": "Abbrechen",
    "connections.refusedAddress":
      "Gib die Adresse als Webadresse an, die mit https:// oder http:// beginnt, etwa https://example.com/api, ohne Benutzername, Passwort, Abfrage (?) oder Fragment (#).",
    "connections.refusedHeaders":
      "Diese Header wurden nicht angenommen. Prüfe Name und Wert jedes Headers.",
    "connections.refusedName": "Dieser Name wurde nicht angenommen. Wähle einen anderen.",
    "connections.refusedOperation": "Dieses Tool wurde nicht angenommen.",
    "connections.refusedSettings":
      "Diese Einstellungen wurden nicht angenommen. Prüfe, ob die Adresse mit https:// oder http:// beginnt und keinen Benutzernamen, kein Passwort, keine Abfrage und kein Fragment enthält.",
    "connections.refusedTestPath":
      "Gib den Testpfad als Pfad an, der mit / beginnt, ohne Abfrage (?).",
    "connections.refusedOAuth":
      "Prüfe die OAuth-Adressen: https, ohne Benutzername oder Fragment. Zusätzliche Parameter dürfen keinen Parameter des Protokolls nennen.",
    "connections.refusedOAuthEgress":
      "Eine Netzwerkregel sperrt eine Adresse des Anmeldeservers. Schick dem technischen Team den Host aus den Details.",
    "connections.refusedUnknown": "Diese Verbindung wurde nicht angenommen.",
    "connections.reasonWho":
      "Den Grund sehen nur Personen, die die Systemseiten ansehen dürfen, etwa ein Admin für alle Arbeitsbereiche: hier unter „Technische Details“.",
    "connections.reasonPersonal":
      "Eine persönliche Verbindung lässt sich hier nicht testen, und ihre Tools lassen sich hier nicht lesen: Das Konto einer Person nutzt nur ihr eigener Agent in einem privaten Chat.",
    "connections.reasonUnavailable": "Diese Verbindung lässt sich hier gerade nicht nutzen.",
    "connections.reasonNotConfigured":
      "Die Einstellungen dieser Verbindung passen nicht zu ihrem Typ. Prüf die Adresse und wie der Schlüssel gesendet wird.",
    "connections.reasonSecretStore":
      "Schlüssel lassen sich hier noch nicht speichern. Das technische Team muss zuerst den Schlüsselspeicher einrichten.",
    "connections.reasonTypeUnknown": "Diese Art von Verbindung wird hier nicht angeboten.",
    "connections.reasonManagedClient":
      "Für diesen Dienst gibt es hier noch keinen Anmelde-Client. Das technische Team richtet ihn ein.",
    "connections.reasonCatalogue": "Dieser Dienst wird hier nicht angeboten.",
    "connections.reasonPersonContext":
      "Deinem Konto ist bei dieser Verbindung kein Personenkontext zugeordnet. Ein Admin ordnet ihn auf der Seite der Verbindung zu.",
    "connections.incomplete": "Unvollständig",
    "connections.incompleteRow": "Gespeichert, aber noch ohne Tools.",
    "connections.incompleteRemove": "{name} entfernen",
    "connections.writeFailed": "Die Änderung konnte nicht gespeichert werden.",
    "connections.typeToolsTitle": "Freizugebende Tools",
    "connections.typeToolsDescription":
      "Die Tools ihres Typs, die noch nicht freigegeben sind. Keines ist eingeschaltet, bevor du es freigibst.",
    "connections.discoveredTitle": "Gefundene Tools",
    "connections.discoveredDescription":
      "Tools, die der Server anbietet und die diese Verbindung nicht akzeptiert. Niemand kann eines aufrufen, bevor es akzeptiert ist.",
    "connections.discoveredEmpty": "Der Server bietet kein Tool an, das nicht akzeptiert ist.",
    "connections.discoveredWaiting": "Die Tools des Servers werden gelesen.",
    "connections.discoveredNever": "Die Tools des Servers wurden noch nicht gelesen.",
    "connections.discoveredFailed":
      "Die Tools ließen sich nicht lesen. Teste die Verbindung, um den Grund zu sehen.",
    "connections.discoveredSignInShared":
      "Bei dieser Verbindung ist noch niemand angemeldet, darum lassen sich ihre Tools nicht lesen. Melde dich unter Anmeldung an, danach werden die Tools gelesen.",
    "connections.discoveredSignInOwn":
      "Du hast dein eigenes Konto noch nicht verbunden, darum lassen sich die Tools nicht lesen. Verbinde es unter Anmeldung und wähle dann Tools neu lesen.",
    "connections.discoveredSignInGo": "Zur Anmeldung",
    "connections.discoverAgain": "Tools neu lesen",
    "connections.discoverHeld": "Das Lesen der Tools wartet auf eine Freigabe im Eingang.",
    "connections.discoverFailed": "Die Tools konnten nicht neu gelesen werden.",
    "connections.removeOperation": "Entfernen",
    "connections.acceptNewDescription": "Neue Beschreibung akzeptieren",
    "connections.healthNotConfiguredNextRuntime":
      "Gib den Schlüssel unter Zugangsdaten ein. Teste danach erneut.",
    "connections.healthUnauthorizedNextRuntime":
      "Gib unter Zugangsdaten einen neuen Schlüssel ein. Teste danach erneut.",
    "connections.healthUnauthorizedTextNoKey":
      "Das externe System lässt ohne Zugangsdaten keinen Zugriff zu, und diese Verbindung sendet keine.",
    "connections.healthUnauthorizedNextNoKey":
      "Der Server verlangt einen Schlüssel, und diese Verbindung sendet keinen. Wähl unter Einstellungen Bearbeiten, leg fest, wie der Schlüssel gesendet wird, und speichere. Gib dann den Schlüssel ein.",
    "connections.secretRemove": "Schlüssel entfernen",
    "connections.secretRemoveTitle": "Schlüssel entfernen?",
    "connections.secretRemoveAgents":
      "Der Schlüssel wird gelöscht, und die Verbindung sendet ab jetzt keinen. Aufrufe von {users} lehnt ein Server ab, der einen Schlüssel verlangt.",
    "connections.secretRemoveNoAgents":
      "Der Schlüssel wird gelöscht, und die Verbindung sendet ab jetzt keinen. Nichts, was du sehen kannst, nutzt diese Verbindung; ihre Aufrufe lehnt ein Server ab, der einen Schlüssel verlangt.",
    "connections.healthSecretUnreadableNextRuntime":
      "Gib den Schlüssel unter Zugangsdaten erneut ein. Teste danach erneut.",
    "connections.healthUnavailableNextRuntime":
      "Prüfe die Adresse unter Einstellungen und ändere sie, wenn sie falsch ist.",
    "connections.healthFailed": "Fehlgeschlagen",
    "connections.healthFailedText": "Der Test ist ohne Angabe eines Grundes fehlgeschlagen.",
    "connections.healthFailedNext":
      "Teste erneut. Schlägt der Test wieder fehl, wende dich an das technische Team.",
    "connections.healthNetworkDeniedNext":
      "Das technische Team erlaubt den Zugriff auf diesen Host und startet das System neu. Teste danach erneut.",
    "connections.healthNotConfiguredNext":
      "Das technische Team stellt die Zugangsdaten bereit und startet das System neu. Teste danach erneut.",
    "connections.healthSecretUnreadableNext":
      "Das technische Team stellt den Schlüssel wieder her, mit dem die Zugangsdaten gespeichert wurden, oder stellt die Zugangsdaten erneut bereit, und startet das System neu. Teste danach erneut.",
    "connections.healthUnauthorizedNext":
      "Das technische Team setzt neue Zugangsdaten und startet das System neu. Teste danach erneut.",
    "connections.healthUnavailableNext":
      "Prüfe die Adresse unter Einstellungen. Ändern kann sie das technische Team.",
    "connections.statusDescription": "Ob das externe System erreicht wird.",
    "connections.accessTitle": "Wer sie verwenden darf",
    "connections.accessDescription":
      "Zuerst die Rollen, dann jede Person, Gruppe und jedes Technische Konto mit einem eigenen Recht, und was sie dürfen. Mitglieder eines Arbeitsbereichs verwenden sie über „Verfügbar in“ und stehen nicht hier.",
    "connections.accessEmpty": "Keine Rolle und niemand hat ein Recht auf dieser Verbindung.",
    "connections.accessFailed": "Wer diese Verbindung verwenden darf, konnte nicht geladen werden.",
    "connections.accessRole": "Rolle",
    "connections.accessGroup": "Gruppe",
    "connections.accessServicePrincipal": "Technisches Konto",
    "connections.accessPrincipalDisabled": "Deaktiviert",
    "connections.accessHoldersNotShown":
      "Personen, Gruppen und eigene Rollen mit einem Recht sieht nur, wer Benutzer verwaltet.",
    "connections.agentsTitle": "Verwendet von",
    "connections.agentsDescription": "Die Agenten, die ein Tool dieser Verbindung führen.",
    "connections.agentsEmpty": "Kein Agent führt ein Tool dieser Verbindung.",
    "connections.agentTool": "1 Tool",
    "connections.agentTools": "{count} Tools",
    "connections.authScheme": "Authentifizierung",
    "connections.connectorType": "Konnektortyp",
    "connections.credential": "Zugangsdaten",
    "connections.credentialNeverShown":
      "Die Zugangsdaten bleiben im geschützten Speicher. Diese Seite zeigt nur, ob sie vorhanden sind.",
    "connections.credentialNoneNeeded": "Nicht nötig",
    "connections.credentialNoneNeededText": "Das externe System verlangt keine Zugangsdaten.",
    "connections.credentialNotSet": "Nicht gesetzt",
    "connections.credentialSet": "Gesetzt",
    "connections.credentialSetVersion": "Gesetzt, Version {version}",
    "connections.credentialUnreadable": "Nicht lesbar",
    "connections.descriptionLabel": "Beschreibung",
    "connections.detailFailed": "Der Status dieser Verbindung konnte nicht gelesen werden.",
    "connections.disabled": "Deaktiviert",
    "connections.disabledNotice": "Diese Verbindung ist deaktiviert. Nichts kann sie aufrufen.",
    "connections.effectChanging": "Ändernd",
    "connections.effectReading": "Lesend",
    "connections.empty":
      "Noch keine Verbindungen. Eine Verbindung hält den Zugang zu einem externen System.",
    "connections.enabled": "Aktiv",
    "connections.exposeOutside": "Externe Clients (CLI, MCP)",
    "connections.exposeOutsideHint":
      "Was ein Aufruf zurückgibt, wird auf den Rechner kopiert, der den Schlüssel hat.",
    "connections.exposureAgent": "Agenten",
    "connections.exposureBridge": "Apps",
    "connections.exposureNone": "Niemand kann sie aufrufen",
    "connections.exposureOutside": "Externe Clients",
    "connections.exposureWorkflow": "Workflows",
    "connections.healthNetworkDenied": "Netzwerk gesperrt",
    "connections.healthNetworkDeniedText":
      "Der Zugriff auf diese Adresse ist nicht erlaubt. Ihr Host gehört nicht zu den erlaubten externen Adressen.",
    "connections.healthNeverTested": "Nicht getestet",
    "connections.healthNeverTestedText": "Diese Verbindung wurde noch nicht getestet.",
    "connections.healthPersonal": "Jede Person verbindet sich",
    "connections.healthPersonalText":
      "Jede Person verbindet ihr eigenes Konto, im Chat oder unter Einstellungen > Du > Verbindungen. Hier ist kein Schlüssel einzutragen.",
    "connections.healthPersonalTextManaged":
      "Die App-Registrierung ist bereits eingerichtet. Jede Person verbindet ihr eigenes Konto, im Chat oder unter Einstellungen > Du > Verbindungen. Hier ist nichts einzutragen.",
    "connections.healthSignInNeeded": "Anmeldung nötig",
    "connections.healthSignInNeededText":
      "Diese Verbindung meldet sich mit OAuth beim Anbieter an, und niemand ist angemeldet.",
    "connections.healthSignInNeededNext":
      "Eine Administratorin oder ein Administrator meldet sie unter Anmeldung an. Bis dahin kann nichts die Verbindung aufrufen.",
    "connections.healthNotConfigured": "Nicht konfiguriert",
    "connections.healthNotConfiguredText":
      "Die Zugangsdaten dieser Verbindung fehlen. Bis das technische Team sie bereitstellt, erreicht kein Aufruf das externe System.",
    "connections.healthReady": "Bereit",
    "connections.healthReadyText": "Das externe System hat auf den Test geantwortet.",
    "connections.healthSecretUnreadable": "Zugangsdaten nicht lesbar",
    "connections.healthSecretUnreadableText":
      "Zugangsdaten sind gespeichert, lassen sich aber nicht lesen. Bis sie neu gesetzt sind, erreicht kein Aufruf das externe System.",
    "connections.healthTesting": "Test läuft",
    "connections.healthTestingText":
      "Das externe System wird angefragt. Das kann einen Moment dauern.",
    "connections.healthUnauthorized": "Nicht autorisiert",
    "connections.healthUnauthorizedText":
      "Das externe System hat die Zugangsdaten abgelehnt. Sie können falsch, abgelaufen oder widerrufen sein.",
    "connections.healthUnavailable": "Nicht erreichbar",
    "connections.healthUnavailableText":
      "Das externe System hat auf den Test nicht geantwortet. Es kann ausgefallen sein, oder seine Adresse stimmt nicht.",
    "connections.kind": "Verbindungen",
    "connections.kindSingular": "Verbindung",
    "connections.lastTested": "Zuletzt getestet {time}",
    "connections.missing": "Es gibt keine Verbindung mit der Kennung {name}.",
    "connections.operationExposure": "Aufrufbar durch",
    "connections.paging": "Seitenweise nach",
    "connections.pagingCursor": "Cursor aus {cursor} jeder Antwort, gesendet als {param}",
    "connections.pagingNextLink":
      "nächster Adresse aus {cursor} jeder Antwort, gesendet als {param}",
    "connections.pagingOffset": "Zeilenversatz in {param}, {size} pro Seite in {sizeParam}",
    "connections.pagingPage": "Seitennummer in {param}, {size} pro Seite in {sizeParam}",
    "connections.pagingStart": "{text}, beginnend bei {start}",
    "connections.operationsTitle": "Operationen",
    "connections.operationsDescription":
      "Was diese Verbindung im externen System tun kann und wer es aufrufen darf.",
    "connections.operationsEmpty": "Agenten dürfen mit dieser Verbindung noch nichts tun.",
    "connections.search": "Verbindungen durchsuchen",
    "connections.settingsTitle": "Einstellungen",
    "connections.settingsDescription":
      "Wie die Verbindung das externe System erreicht. Keine Einstellung enthält Zugangsdaten.",
    "connections.sharedAccountTitle": "Ein gemeinsames Konto",
    "connections.sharedAccountText":
      "Jeder Aufruf über diese Verbindung nutzt dasselbe Konto im externen System. Alle, die die Verbindung nutzen dürfen, sehen, was dieses Konto sieht, unabhängig von ihren eigenen Rechten dort.",
    "connections.statusAwaitingDiscovery": "Wartet auf Erkennung",
    "connections.statusAwaitingDiscoveryText":
      "Diese Operation wurde noch nicht vom externen System gelesen. Bis dahin kann sie nicht aufgerufen werden.",
    "connections.statusDisabled": "Deaktiviert",
    "connections.statusDisabledText": "In der Einrichtung des Systems abgeschaltet.",
    "connections.statusNeedsReview": "Prüfung nötig",
    "connections.statusNeedsReviewText":
      "Das externe System beschreibt diese Operation jetzt anders als akzeptiert. Sie kann erst wieder aufgerufen werden, wenn jemand, der diese Verbindung ändern darf, die neue Beschreibung akzeptiert.",
    "connections.statusNeedsReviewFingerprint": "Neuer Fingerabdruck:",
    "connections.statusReady": "Bereit",
    "connections.statusTitle": "Status",
    "connections.statusUnknown": "Unbekannt",
    "connections.statusUnknownText":
      "Das externe System bietet diese Operation nicht an. Sie kann nicht aufgerufen werden.",
    "connections.test": "Verbindung testen",
    "connections.testFailed": "Der Test konnte nicht ausgeführt werden.",
    "connections.testHeld":
      "Der Test wartet auf eine Freigabe im Eingang. Er ist noch nicht gelaufen.",
    "connections.testNotAllowed":
      "Du kannst diese Verbindung lesen. Zum Testen brauchst du das Recht, Verbindungen in allen Arbeitsbereichen zu ändern.",
    "connections.testRefused": "Du darfst diese Verbindung nicht testen. Lesen kannst du sie.",
    "connections.toolsHeld": "Werkzeuge von Verbindungen, die dieser Agent führt",
    "connections.personContextTitle": "Personenkontext",
    "connections.personContextDescription":
      "Der Wert, den jeder Aufruf für die Person oder das technische Konto mitschickt, für die er läuft.",
    "connections.personContextHeader": "Header",
    "connections.personContextExplain":
      "Niemand wird automatisch zugeordnet. Ordne jede Person und jedes technische Konto einzeln zu. Ein Aufruf für jemanden ohne Zuordnung wird abgelehnt.",
    "connections.personContextKind": "Zuordnung für",
    "connections.personContextKindUser": "Person",
    "connections.personContextSubjectId": "ID",
    "connections.personContextSubjectIdHint":
      "Die ID, die der Person oder dem technischen Konto hier zugewiesen ist.",
    "connections.personContextShow": "Zuordnung anzeigen",
    "connections.personContextChoosePerson": "Person auswählen",
    "connections.personContextChoosePrincipal": "Technisches Konto auswählen",
    "connections.personContextNoPeople": "Es gibt noch keine Personen.",
    "connections.personContextNoPrincipals": "Es gibt noch keine technischen Konten.",
    "connections.personContextListFailed": "Die Liste ließ sich nicht laden.",
    "connections.personContextPeopleHidden":
      "Um eine Person nach Namen auszuwählen, brauchst du das Recht, Benutzer zu verwalten. Wer es hat, kann Personen hier zuordnen.",
    "connections.personContextPrincipalsHidden":
      "Um ein technisches Konto nach Namen auszuwählen, brauchst du das Recht, technische Konten zu verwalten. Wer es hat, kann sie hier zuordnen.",
    "connections.personContextEnterId": "Stattdessen eine technische ID eingeben",
    "connections.personContextReadFailed": "Die Zuordnung ließ sich nicht lesen.",
    "connections.personContextMapped": "Zugeordnet",
    "connections.personContextUnmapped": "Nicht zugeordnet",
    "connections.personContextUnmappedText":
      "Aufrufe dieser Verbindung für sie werden abgelehnt, bis du einen Wert speicherst.",
    "connections.personContextValue": "Wert in {header}",
    "connections.personContextValueHint": "Nur wer diese Verbindung ändern darf, sieht ihn.",
    "connections.personContextSave": "Zuordnung speichern",
    "connections.personContextRemove": "Zuordnung entfernen",
    "connections.personContextConflict":
      "Jemand hat diese Zuordnung inzwischen geändert. Der aktuelle Stand wird angezeigt; prüfe ihn und speichere erneut.",
    "connections.personContextWriteFailed": "Die Zuordnung wurde nicht gespeichert.",
    "connections.toolsLoading": "Die Verbindungen werden geprüft.",
    "connections.toolsOpenConnection": "Verbindung öffnen",
    "connections.toolsSelected": "{selected} von {count} ausgewählt",
    "connections.toolsUnavailableText":
      "Diese Werkzeuge werden diesem Agenten nicht mehr angeboten. Der Agent behält sie, bis du sie entfernst.",
    "connections.toolsUnavailableTitle": "Nicht mehr verfügbar",
    "connections.toolsUnknown":
      "Die Verbindungen ließen sich nicht lesen, deshalb wurde das nicht geprüft. Der Agent behält es, bis du es entfernst."
  }
});
