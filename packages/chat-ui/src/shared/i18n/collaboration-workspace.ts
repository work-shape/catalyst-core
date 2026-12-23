// @rights-copy: included in the rights wording guard.
import { defineTranslations } from "./translation-area";

export const collaborationWorkspace = defineTranslations({
  en: {
    collaborationWorkspaceAccentAmber: "Amber",
    collaborationWorkspaceAccentAzure: "Azure",
    collaborationWorkspaceAccentCopper: "Copper",
    collaborationWorkspaceAccentEmerald: "Emerald",
    collaborationWorkspaceAccentGarnet: "Garnet",
    collaborationWorkspaceAccentIndigo: "Indigo",
    collaborationWorkspaceAccentJade: "Jade",
    collaborationWorkspaceAccentLabel: "Color",
    collaborationWorkspaceAccentMagenta: "Magenta",
    collaborationWorkspaceAccentMahogany: "Mahogany",
    collaborationWorkspaceAccentOlive: "Olive",
    collaborationWorkspaceAccentRose: "Rose",
    collaborationWorkspaceAccentRuby: "Ruby",
    collaborationWorkspaceAccentSapphire: "Sapphire",
    collaborationWorkspaceAccentSlate: "Slate",
    collaborationWorkspaceAccentStone: "Stone",
    collaborationWorkspaceAccentTeal: "Teal",
    collaborationWorkspaceAccentTurquoise: "Turquoise",
    collaborationWorkspaceAccentViolet: "Violet",
    collaborationWorkspaceAddMemberLabel: "Add a member by email",
    collaborationWorkspaceAddMemberPlaceholder: "person@example.com",
    collaborationWorkspaceAddMemberSubmit: "Add",
    collaborationWorkspaceApprove: "Approve",
    collaborationWorkspaceBrowse: "Browse workspaces",
    collaborationWorkspaceBrowseDescription: "Discoverable workspaces. Request access to join one.",
    collaborationWorkspaceBrowseShort: "Browse",
    collaborationWorkspaceBrowseTitle: "Browse workspaces",
    collaborationWorkspaceConversationVisibilityHelp:
      "A change applies to new conversations only. Existing ones keep their visibility.",
    collaborationWorkspaceConversationVisibilityLabel: "New conversations are",
    collaborationWorkspaceDefaultAgentHint:
      "New chats in this workspace start with this agent. With an agent of its own, the default agent for everyone no longer has to be available here.",
    collaborationWorkspaceDefaultAgentInstance: "The default agent for everyone",
    collaborationWorkspaceDefaultAgentLabel: "Default agent",
    collaborationWorkspaceConversationVisibilityPrivate: "Private to their author",
    collaborationWorkspaceConversationVisibilityPrivateHint:
      "Only the person who starts a conversation can open it.",
    collaborationWorkspaceConversationVisibilityWorkspace: "Visible to the workspace",
    collaborationWorkspaceConversationVisibilityWorkspaceHint:
      "Every member of the workspace can open them.",
    collaborationWorkspaceCreate: "Create workspace",
    collaborationWorkspaceCreateShort: "Create",
    collaborationWorkspaceCreateSubmit: "Create workspace",
    collaborationWorkspaceCreateTitle: "Create workspace",
    collaborationWorkspaceCreating: "Creating",
    collaborationWorkspaceDecline: "Decline",
    collaborationWorkspaceDelete: "Delete workspace",
    collaborationWorkspaceDeleteBack: "Back",
    collaborationWorkspaceDeleteConfirm: "Delete workspace",
    collaborationWorkspaceDeleteConfirmLabel: 'Type "{name}" to confirm',
    collaborationWorkspaceDeleteContinue: "Continue",
    collaborationWorkspaceDeleteImpactConversationOne:
      "{count} conversation is deleted, including all of its files.",
    collaborationWorkspaceDeleteImpactConversations:
      "{count} conversations are deleted, including all of their files.",
    collaborationWorkspaceDeleteImpactLoadFailed: "What this deletion removes could not be loaded.",
    collaborationWorkspaceDeleteImpactLoading: "Checking what this deletion removes…",
    collaborationWorkspaceDeleteImpactMemberOne: "{count} member loses access.",
    collaborationWorkspaceDeleteImpactMembers: "{count} members lose access.",
    collaborationWorkspaceDeleteImpactRequestOne: "{count} open access request is dropped.",
    collaborationWorkspaceDeleteImpactRequests: "{count} open access requests are dropped.",
    collaborationWorkspaceDeleteTitle: "Delete workspace?",
    collaborationWorkspaceDeleteWarning:
      'Deleting "{name}" removes it for everyone in it. This cannot be undone.',
    collaborationWorkspaceDeleting: "Deleting",
    collaborationWorkspaceDescriptionHint: "Shown to others in the workspace directory.",
    collaborationWorkspaceDescriptionLabel: "Description (optional)",
    collaborationWorkspaceDirectoryEmpty: "No discoverable workspaces yet.",
    collaborationWorkspaceDirectoryLoadFailed: "The workspace directory could not be loaded.",
    collaborationWorkspaceEmojiLabel: "Emoji (optional)",
    collaborationWorkspaceEmojiLess: "Less",
    collaborationWorkspaceEmojiMore: "More",
    collaborationWorkspaceEmojiMoreLabel: "More emoji",
    collaborationWorkspaceEmojiNone: "No emoji",
    collaborationWorkspaceEmojiSuggestions: "Suggestions",
    collaborationWorkspaceErrorAlreadyMember: "This person is already a member of the workspace.",
    collaborationWorkspaceErrorCollaborationWorkspaceBusy:
      "Work is still running in this workspace. Wait for it to finish and try again.",
    collaborationWorkspaceErrorConversationBusy:
      "This conversation still has work running. Wait for it to finish, then move it.",
    collaborationWorkspaceErrorInvalid: "This change is not allowed.",
    collaborationWorkspaceErrorInvitationsUnavailable:
      "This person can't be added. Check the email address and make sure the person has an active account. Ask them to sign in once, then try again.",
    collaborationWorkspaceErrorLastOwner: "A shared workspace has to keep at least one owner.",
    collaborationWorkspaceErrorMoveUnavailable:
      "This conversation or the chosen workspace is no longer available.",
    collaborationWorkspaceErrorMovePrivateCreatorOnly:
      "Only the person who started this conversation can make it private.",
    collaborationWorkspaceErrorNameMismatch: "This name does not match the workspace name.",
    collaborationWorkspaceErrorNotFound: "This workspace is no longer available.",
    collaborationWorkspaceErrorNotPermitted: "You are not allowed to do this in this workspace.",
    collaborationWorkspaceErrorRequestGone: "This access request is no longer open.",
    collaborationWorkspaceErrorRequestPending:
      "An access request for this workspace is already open.",
    collaborationWorkspaceErrorSignedOut: "Your session has expired. Please sign in again.",
    collaborationWorkspaceErrorUnexpected: "Something went wrong. Please try again.",
    collaborationWorkspaceErrorWaitsForApproval:
      "This change waits for an approval. Nothing has changed yet.",
    collaborationWorkspaceLeave: "Leave workspace",
    collaborationWorkspaceLeaveConfirm: "Leave",
    collaborationWorkspaceLeaveDescription:
      'You lose access to the conversations in "{name}". Nothing is deleted, and you can be added again later.',
    collaborationWorkspaceLeaveTitle: "Leave workspace?",
    collaborationWorkspaceLoadFailed: "Workspaces could not be loaded.",
    collaborationWorkspaceLinkClosed:
      "That link leads into a workspace you are not a member of, so it opened your own workspace. Ask an admin of that workspace to add you.",
    collaborationWorkspaceLinkClosedAsk:
      "That link leads into a workspace you are not a member of, so it opened your own workspace. Ask {names} to add you.",
    collaborationWorkspaceLoading: "Loading workspaces…",
    collaborationWorkspaceMemberCandidatePendingRequest: "Has requested access",
    collaborationWorkspaceMemberCandidatesLabel: "Member suggestions",
    collaborationWorkspaceMemberCandidatesLoading: "Searching people…",
    collaborationWorkspaceMembersDescription:
      "Members use this workspace's agents and apps and work in its conversations. Builders may also edit what this workspace owns, such as its agents and apps; Publishers may publish it. An admin for all workspaces grants these rights.",
    collaborationWorkspaceMembersLoadFailed: "Members could not be loaded.",
    collaborationWorkspaceMembersLoadRefused: "You may not see the members of this workspace.",
    collaborationWorkspaceNameLabel: "Name",
    collaborationWorkspaceNamePlaceholder: "For example: Product team",
    collaborationWorkspaceNameRequired: "A workspace name is required.",
    collaborationWorkspaceNoDescription: "No description",
    collaborationWorkspaceOpenSettings: "Settings for {name}",
    collaborationWorkspaceOtherHeading: "Other workspaces",
    collaborationWorkspacePendingRequestCount: "{count} open access requests",
    collaborationWorkspacePersonalName: "Personal workspace",
    collaborationWorkspacePersonalNameOf: "{name}'s workspace",
    collaborationWorkspacePersonalNameOfSibilant: "{name}'s workspace",
    collaborationWorkspaceRefusedAddMember: "You can't add members to this workspace.",
    collaborationWorkspaceRefusedApproveRequest: "You can't approve requests in this workspace.",
    collaborationWorkspaceRefusedChangeRole: "You can't change memberships in this workspace.",
    collaborationWorkspaceRefusedDeclineRequest: "You can't decline requests in this workspace.",
    collaborationWorkspaceRefusedRemoveMember: "You can't remove members from this workspace.",
    collaborationWorkspaceRemoveMember: "Remove {name}",
    collaborationWorkspaceRemoveMemberConfirm: "Remove",
    collaborationWorkspaceRemoveMemberDescription:
      "{name} loses access to this workspace immediately. Conversations and files stay in the workspace.",
    collaborationWorkspaceRemoveMemberTitle: "Remove member?",
    collaborationWorkspaceRequestAccess: "Request access",
    collaborationWorkspaceRequestPending: "Request pending",
    collaborationWorkspaceRequestedOn: "Requested {date}",
    collaborationWorkspaceRequestsLoadFailed: "Access requests could not be loaded.",
    collaborationWorkspaceRequestsLoadRefused:
      "You may not see the requests to join this workspace.",
    collaborationWorkspaceRoleAdmin: "Admin",
    collaborationWorkspaceRoleLabel: "Membership of {name}",
    collaborationWorkspaceRoleMember: "Member",
    collaborationWorkspaceRoleOwner: "Owner",
    collaborationWorkspaceRoleSuperadminOnly: "Superadmin, not a member",
    collaborationWorkspaceSelectorLabel: "Switch workspace",
    collaborationWorkspaceSettingsSaved: "Workspace updated",
    collaborationWorkspaceSharedHeading: "Shared workspaces",
    collaborationWorkspaceVisibilityDiscoverable: "Discoverable",
    collaborationWorkspaceVisibilityDiscoverableHint:
      "Everyone can find the workspace and request access.",
    collaborationWorkspaceVisibilityLabel: "Visibility",
    collaborationWorkspaceVisibilityPrivate: "Private",
    collaborationWorkspaceVisibilityPrivateHint:
      "Only members see the workspace. An owner or admin adds people directly.",
    moveConversationDescription:
      'Choose the workspace "{title}" moves to. Everyone in the current workspace who is not a member there loses access to it.',
    moveConversationDestinationLabel: "Move to",
    moveConversationMenuItem: "Move to workspace…",
    moveConversationNoDestinations: "There is no other workspace to move this conversation to.",
    moveConversationPending: "Moving",
    moveConversationSubmit: "Move",
    moveConversationTitle: "Move conversation",
    moveConversationVisibilityCreatorOnly: "Only the person who started it can make it private.",
    moveConversationVisibilityLabel: "After the move",
    moveConversationVisibilityPrivate: "Private to you",
    moveConversationVisibilityPrivateHint: "Only you can open it.",
    moveConversationVisibilityWorkspaceHint: "Every member of {name} can open it."
  },
  de: {
    collaborationWorkspaceAccentAmber: "Bernstein",
    collaborationWorkspaceAccentAzure: "Azur",
    collaborationWorkspaceAccentCopper: "Kupfer",
    collaborationWorkspaceAccentEmerald: "Smaragd",
    collaborationWorkspaceAccentGarnet: "Granat",
    collaborationWorkspaceAccentIndigo: "Indigo",
    collaborationWorkspaceAccentJade: "Jade",
    collaborationWorkspaceAccentLabel: "Farbe",
    collaborationWorkspaceAccentMagenta: "Magenta",
    collaborationWorkspaceAccentMahogany: "Mahagoni",
    collaborationWorkspaceAccentOlive: "Olive",
    collaborationWorkspaceAccentRose: "Rosé",
    collaborationWorkspaceAccentRuby: "Rubin",
    collaborationWorkspaceAccentSapphire: "Saphir",
    collaborationWorkspaceAccentSlate: "Schiefer",
    collaborationWorkspaceAccentStone: "Stein",
    collaborationWorkspaceAccentTeal: "Petrol",
    collaborationWorkspaceAccentTurquoise: "Türkis",
    collaborationWorkspaceAccentViolet: "Violett",
    collaborationWorkspaceAddMemberLabel: "Mitglied per E-Mail hinzufügen",
    collaborationWorkspaceAddMemberPlaceholder: "person@example.com",
    collaborationWorkspaceAddMemberSubmit: "Hinzufügen",
    collaborationWorkspaceApprove: "Genehmigen",
    collaborationWorkspaceBrowse: "Arbeitsbereiche durchsuchen",
    collaborationWorkspaceBrowseDescription:
      "Auffindbare Arbeitsbereiche. Fordere Zugriff an, um beizutreten.",
    collaborationWorkspaceBrowseShort: "Durchsuchen",
    collaborationWorkspaceBrowseTitle: "Arbeitsbereiche durchsuchen",
    collaborationWorkspaceConversationVisibilityHelp:
      "Eine Änderung gilt nur für neue Unterhaltungen. Bestehende behalten ihre Sichtbarkeit.",
    collaborationWorkspaceConversationVisibilityLabel: "Neue Unterhaltungen sind",
    collaborationWorkspaceDefaultAgentHint:
      "Neue Chats in diesem Arbeitsbereich beginnen mit diesem Agenten. Mit einem eigenen Standardagenten muss der Standardagent für alle hier nicht mehr verfügbar sein.",
    collaborationWorkspaceDefaultAgentInstance: "Standardagent für alle",
    collaborationWorkspaceDefaultAgentLabel: "Standardagent",
    collaborationWorkspaceConversationVisibilityPrivate:
      "Nur für die Person sichtbar, die sie beginnt",
    collaborationWorkspaceConversationVisibilityPrivateHint:
      "Nur wer eine Unterhaltung beginnt, kann sie öffnen.",
    collaborationWorkspaceConversationVisibilityWorkspace: "Für den Arbeitsbereich sichtbar",
    collaborationWorkspaceConversationVisibilityWorkspaceHint:
      "Alle Mitglieder des Arbeitsbereichs können sie öffnen.",
    collaborationWorkspaceCreate: "Arbeitsbereich erstellen",
    collaborationWorkspaceCreateShort: "Erstellen",
    collaborationWorkspaceCreateSubmit: "Arbeitsbereich erstellen",
    collaborationWorkspaceCreateTitle: "Arbeitsbereich erstellen",
    collaborationWorkspaceCreating: "Wird erstellt",
    collaborationWorkspaceDecline: "Ablehnen",
    collaborationWorkspaceDelete: "Arbeitsbereich löschen",
    collaborationWorkspaceDeleteBack: "Zurück",
    collaborationWorkspaceDeleteConfirm: "Arbeitsbereich löschen",
    collaborationWorkspaceDeleteConfirmLabel: "Gib „{name}“ ein, um zu bestätigen",
    collaborationWorkspaceDeleteContinue: "Weiter",
    collaborationWorkspaceDeleteImpactConversationOne:
      "{count} Unterhaltung wird gelöscht, samt allen zugehörigen Dateien.",
    collaborationWorkspaceDeleteImpactConversations:
      "{count} Unterhaltungen werden gelöscht, samt allen zugehörigen Dateien.",
    collaborationWorkspaceDeleteImpactLoadFailed:
      "Was diese Löschung entfernt, konnte nicht geladen werden.",
    collaborationWorkspaceDeleteImpactLoading: "Es wird geprüft, was diese Löschung entfernt…",
    collaborationWorkspaceDeleteImpactMemberOne: "{count} Mitglied verliert den Zugriff.",
    collaborationWorkspaceDeleteImpactMembers: "{count} Mitglieder verlieren den Zugriff.",
    collaborationWorkspaceDeleteImpactRequestOne: "{count} offene Zugriffsanfrage wird verworfen.",
    collaborationWorkspaceDeleteImpactRequests: "{count} offene Zugriffsanfragen werden verworfen.",
    collaborationWorkspaceDeleteTitle: "Arbeitsbereich löschen?",
    collaborationWorkspaceDeleteWarning:
      "Mit dem Löschen von „{name}“ verschwindet der Arbeitsbereich für alle darin. Das lässt sich nicht rückgängig machen.",
    collaborationWorkspaceDeleting: "Wird gelöscht",
    collaborationWorkspaceDescriptionHint:
      "Wird anderen im Verzeichnis der Arbeitsbereiche angezeigt.",
    collaborationWorkspaceDescriptionLabel: "Beschreibung (optional)",
    collaborationWorkspaceDirectoryEmpty: "Es gibt noch keine auffindbaren Arbeitsbereiche.",
    collaborationWorkspaceDirectoryLoadFailed:
      "Das Verzeichnis der Arbeitsbereiche konnte nicht geladen werden.",
    collaborationWorkspaceEmojiLabel: "Emoji (optional)",
    collaborationWorkspaceEmojiLess: "Weniger",
    collaborationWorkspaceEmojiMore: "Mehr",
    collaborationWorkspaceEmojiMoreLabel: "Weitere Emojis",
    collaborationWorkspaceEmojiNone: "Kein Emoji",
    collaborationWorkspaceEmojiSuggestions: "Vorschläge",
    collaborationWorkspaceErrorAlreadyMember:
      "Diese Person ist bereits Mitglied des Arbeitsbereichs.",
    collaborationWorkspaceErrorCollaborationWorkspaceBusy:
      "In diesem Arbeitsbereich läuft noch Arbeit. Warte, bis sie fertig ist, und versuche es erneut.",
    collaborationWorkspaceErrorConversationBusy:
      "In dieser Unterhaltung läuft noch Arbeit. Warte, bis sie fertig ist, und verschiebe sie dann.",
    collaborationWorkspaceErrorInvalid: "Diese Änderung ist nicht zulässig.",
    collaborationWorkspaceErrorInvitationsUnavailable:
      "Diese Person kann nicht hinzugefügt werden. Prüfe die E-Mail-Adresse und stelle sicher, dass die Person ein aktives Konto hat. Bitte sie, sich einmal anzumelden, und versuche es dann erneut.",
    collaborationWorkspaceErrorLastOwner:
      "Ein geteilter Arbeitsbereich muss mindestens einen Besitzer behalten.",
    collaborationWorkspaceErrorMoveUnavailable:
      "Diese Unterhaltung oder der gewählte Arbeitsbereich ist nicht mehr verfügbar.",
    collaborationWorkspaceErrorMovePrivateCreatorOnly:
      "Nur wer diese Unterhaltung begonnen hat, kann sie privat machen.",
    collaborationWorkspaceErrorNameMismatch:
      "Dieser Name stimmt nicht mit dem Namen des Arbeitsbereichs überein.",
    collaborationWorkspaceErrorNotFound: "Dieser Arbeitsbereich ist nicht mehr verfügbar.",
    collaborationWorkspaceErrorNotPermitted:
      "Du darfst das in diesem Arbeitsbereich nicht ausführen.",
    collaborationWorkspaceErrorRequestGone: "Diese Zugriffsanfrage ist nicht mehr offen.",
    collaborationWorkspaceErrorRequestPending:
      "Für diesen Arbeitsbereich ist bereits eine Zugriffsanfrage offen.",
    collaborationWorkspaceErrorSignedOut:
      "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.",
    collaborationWorkspaceErrorUnexpected:
      "Etwas ist schiefgelaufen. Bitte versuche es noch einmal.",
    collaborationWorkspaceErrorWaitsForApproval:
      "Diese Änderung wartet auf eine Freigabe. Bisher wurde nichts geändert.",
    collaborationWorkspaceLeave: "Arbeitsbereich verlassen",
    collaborationWorkspaceLeaveConfirm: "Verlassen",
    collaborationWorkspaceLeaveDescription:
      "Du verlierst den Zugriff auf die Unterhaltungen in „{name}“. Es wird nichts gelöscht und du kannst später wieder hinzugefügt werden.",
    collaborationWorkspaceLeaveTitle: "Arbeitsbereich verlassen?",
    collaborationWorkspaceLoadFailed: "Arbeitsbereiche konnten nicht geladen werden.",
    collaborationWorkspaceLinkClosed:
      "Der Link führt in einen Arbeitsbereich, in dem du kein Mitglied bist. Deshalb ist dein eigener Arbeitsbereich geöffnet. Bitte einen Admin dieses Arbeitsbereichs, dich hinzuzufügen.",
    collaborationWorkspaceLinkClosedAsk:
      "Der Link führt in einen Arbeitsbereich, in dem du kein Mitglied bist. Deshalb ist dein eigener Arbeitsbereich geöffnet. Bitte {names}, dich hinzuzufügen.",
    collaborationWorkspaceLoading: "Arbeitsbereiche werden geladen…",
    collaborationWorkspaceMemberCandidatePendingRequest: "Hat Zugriff angefragt",
    collaborationWorkspaceMemberCandidatesLabel: "Mitgliedervorschläge",
    collaborationWorkspaceMemberCandidatesLoading: "Personen werden gesucht…",
    collaborationWorkspaceMembersDescription:
      "Mitglieder verwenden die Agenten und Apps dieses Arbeitsbereichs und arbeiten in seinen Unterhaltungen. Wer das Recht zum Bearbeiten hat, darf zusätzlich bearbeiten, was dem Arbeitsbereich gehört, etwa seine Agenten und Apps; wer das Recht zum Veröffentlichen hat, darf es veröffentlichen. Beide Rechte vergibt ein Admin für alle Arbeitsbereiche.",
    collaborationWorkspaceMembersLoadFailed: "Mitglieder konnten nicht geladen werden.",
    collaborationWorkspaceMembersLoadRefused:
      "Du darfst die Mitglieder dieses Arbeitsbereichs nicht sehen.",
    collaborationWorkspaceNameLabel: "Name",
    collaborationWorkspaceNamePlaceholder: "Zum Beispiel: Produktteam",
    collaborationWorkspaceNameRequired: "Ein Name für den Arbeitsbereich ist erforderlich.",
    collaborationWorkspaceNoDescription: "Keine Beschreibung",
    collaborationWorkspaceOpenSettings: "Einstellungen für {name}",
    collaborationWorkspaceOtherHeading: "Weitere Arbeitsbereiche",
    collaborationWorkspacePendingRequestCount: "{count} offene Zugriffsanfragen",
    collaborationWorkspacePersonalName: "Persönlicher Arbeitsbereich",
    collaborationWorkspacePersonalNameOf: "{name}s Arbeitsbereich",
    collaborationWorkspacePersonalNameOfSibilant: "{name}' Arbeitsbereich",
    collaborationWorkspaceRefusedAddMember:
      "Du darfst diesem Arbeitsbereich keine Mitglieder hinzufügen.",
    collaborationWorkspaceRefusedApproveRequest:
      "Du darfst Anfragen in diesem Arbeitsbereich nicht genehmigen.",
    collaborationWorkspaceRefusedChangeRole:
      "Du darfst Mitgliedschaften in diesem Arbeitsbereich nicht ändern.",
    collaborationWorkspaceRefusedDeclineRequest:
      "Du darfst Anfragen in diesem Arbeitsbereich nicht ablehnen.",
    collaborationWorkspaceRefusedRemoveMember:
      "Du darfst keine Mitglieder aus diesem Arbeitsbereich entfernen.",
    collaborationWorkspaceRemoveMember: "{name} entfernen",
    collaborationWorkspaceRemoveMemberConfirm: "Entfernen",
    collaborationWorkspaceRemoveMemberDescription:
      "{name} verliert sofort den Zugriff auf diesen Arbeitsbereich. Unterhaltungen und Dateien bleiben im Arbeitsbereich.",
    collaborationWorkspaceRemoveMemberTitle: "Mitglied entfernen?",
    collaborationWorkspaceRequestAccess: "Zugriff anfragen",
    collaborationWorkspaceRequestPending: "Anfrage ausstehend",
    collaborationWorkspaceRequestedOn: "Angefragt am {date}",
    collaborationWorkspaceRequestsLoadFailed: "Zugriffsanfragen konnten nicht geladen werden.",
    collaborationWorkspaceRequestsLoadRefused:
      "Du darfst die Beitrittsanfragen dieses Arbeitsbereichs nicht sehen.",
    collaborationWorkspaceRoleAdmin: "Administrator",
    collaborationWorkspaceRoleLabel: "Mitgliedschaft von {name}",
    collaborationWorkspaceRoleMember: "Mitglied",
    collaborationWorkspaceRoleOwner: "Besitzer",
    collaborationWorkspaceRoleSuperadminOnly: "Superadmin, kein Mitglied",
    collaborationWorkspaceSelectorLabel: "Arbeitsbereich wechseln",
    collaborationWorkspaceSettingsSaved: "Arbeitsbereich aktualisiert",
    collaborationWorkspaceSharedHeading: "Geteilte Arbeitsbereiche",
    collaborationWorkspaceVisibilityDiscoverable: "Auffindbar",
    collaborationWorkspaceVisibilityDiscoverableHint:
      "Alle können den Arbeitsbereich finden und Zugriff anfragen.",
    collaborationWorkspaceVisibilityLabel: "Sichtbarkeit",
    collaborationWorkspaceVisibilityPrivate: "Privat",
    collaborationWorkspaceVisibilityPrivateHint:
      "Nur Mitglieder sehen den Arbeitsbereich. Besitzer oder Administratoren fügen Personen direkt hinzu.",
    moveConversationDescription:
      "Wähle den Arbeitsbereich, in den „{title}“ verschoben wird. Alle im aktuellen Arbeitsbereich, die dort kein Mitglied sind, verlieren den Zugriff darauf.",
    moveConversationDestinationLabel: "Verschieben nach",
    moveConversationMenuItem: "In Arbeitsbereich verschieben…",
    moveConversationNoDestinations:
      "Es gibt keinen anderen Arbeitsbereich, in den diese Unterhaltung verschoben werden könnte.",
    moveConversationPending: "Wird verschoben",
    moveConversationSubmit: "Verschieben",
    moveConversationTitle: "Unterhaltung verschieben",
    moveConversationVisibilityCreatorOnly: "Nur wer sie begonnen hat, kann sie privat machen.",
    moveConversationVisibilityLabel: "Nach dem Verschieben",
    moveConversationVisibilityPrivate: "Nur für dich sichtbar",
    moveConversationVisibilityPrivateHint: "Nur du kannst sie öffnen.",
    moveConversationVisibilityWorkspaceHint: "Alle Mitglieder von {name} können sie öffnen."
  }
});
