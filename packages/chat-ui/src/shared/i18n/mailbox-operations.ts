import { defineTranslations } from "./translation-area";

// What a call of a mailbox over IMAP did, in the line of the call and on its confirmation.
// A read names what it read inside "Read {operation} from {name}"; a change has its sentences.
export const mailboxOperations = defineTranslations({
  en: {
    "mailboxOperation.folders": "folders",
    "mailboxOperation.messages": "messages",
    "mailboxOperation.message": "a message",
    "mailboxOperation.attachments": "attachments",
    "mailboxOperation.createDraft.running": "Saving a draft in {name}",
    "mailboxOperation.createDraft.completed": "Saved a draft in {name}",
    "mailboxOperation.createDraft.failed": "Could not save a draft in {name}",
    "mailboxOperation.createDraft.title": "Save a draft in {name}",
    "mailboxOperation.moveMessage.running": "Moving a message in {name}",
    "mailboxOperation.moveMessage.completed": "Moved a message in {name}",
    "mailboxOperation.moveMessage.failed": "Could not move a message in {name}",
    "mailboxOperation.moveMessage.title": "Move a message in {name}",
    "mailboxOperation.markRead.running": "Marking messages as read or unread in {name}",
    "mailboxOperation.markRead.completed": "Marked messages as read or unread in {name}",
    "mailboxOperation.markRead.failed": "Could not mark messages in {name}",
    "mailboxOperation.markRead.title": "Mark messages as read or unread in {name}",
    "mailboxOperation.flagMessages.running": "Flagging messages in {name}",
    "mailboxOperation.flagMessages.completed": "Flagged messages in {name}",
    "mailboxOperation.flagMessages.failed": "Could not flag messages in {name}",
    "mailboxOperation.flagMessages.title": "Flag messages in {name}",
    "mailboxOperation.createFolder.running": "Creating a folder in {name}",
    "mailboxOperation.createFolder.completed": "Created a folder in {name}",
    "mailboxOperation.createFolder.failed": "Could not create a folder in {name}",
    "mailboxOperation.createFolder.title": "Create a folder in {name}"
  },
  de: {
    "mailboxOperation.folders": "Ordner",
    "mailboxOperation.messages": "Nachrichten",
    "mailboxOperation.message": "eine Nachricht",
    "mailboxOperation.attachments": "Anhänge",
    "mailboxOperation.createDraft.running": "Speichert einen Entwurf in {name}",
    "mailboxOperation.createDraft.completed": "Entwurf in {name} gespeichert",
    "mailboxOperation.createDraft.failed": "Konnte keinen Entwurf in {name} speichern",
    "mailboxOperation.createDraft.title": "Entwurf in {name} speichern",
    "mailboxOperation.moveMessage.running": "Verschiebt eine Nachricht in {name}",
    "mailboxOperation.moveMessage.completed": "Nachricht in {name} verschoben",
    "mailboxOperation.moveMessage.failed": "Konnte keine Nachricht in {name} verschieben",
    "mailboxOperation.moveMessage.title": "Nachricht in {name} verschieben",
    "mailboxOperation.markRead.running":
      "Markiert Nachrichten in {name} als gelesen oder ungelesen",
    "mailboxOperation.markRead.completed":
      "Nachrichten in {name} als gelesen oder ungelesen markiert",
    "mailboxOperation.markRead.failed": "Konnte Nachrichten in {name} nicht markieren",
    "mailboxOperation.markRead.title": "Nachrichten in {name} als gelesen oder ungelesen markieren",
    "mailboxOperation.flagMessages.running": "Kennzeichnet Nachrichten in {name}",
    "mailboxOperation.flagMessages.completed": "Nachrichten in {name} gekennzeichnet",
    "mailboxOperation.flagMessages.failed": "Konnte Nachrichten in {name} nicht kennzeichnen",
    "mailboxOperation.flagMessages.title": "Nachrichten in {name} kennzeichnen",
    "mailboxOperation.createFolder.running": "Legt einen Ordner in {name} an",
    "mailboxOperation.createFolder.completed": "Ordner in {name} angelegt",
    "mailboxOperation.createFolder.failed": "Konnte keinen Ordner in {name} anlegen",
    "mailboxOperation.createFolder.title": "Ordner in {name} anlegen"
  }
});
