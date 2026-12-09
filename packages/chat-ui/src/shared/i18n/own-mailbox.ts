import { defineTranslations } from "./translation-area";

// A person's own mailbox over IMAP (MBX-P): the add dialog, the card and the password dialog
// under "Meine Verbindungen".
export const ownMailbox = defineTranslations({
  en: {
    "ownMailbox.add": "Add your own mailbox",
    "ownMailbox.cardName": "your own mailbox",
    "ownMailbox.intro":
      "Your agents read and sort this mailbox in your private chats. They send nothing and delete nothing.",
    "ownMailbox.hostLabel": "Server",
    "ownMailbox.hostHint":
      "The IMAP server's host name, such as imap.example.com, without imaps:// or a port.",
    "ownMailbox.hostPlaceholder": "imap.example.com",
    "ownMailbox.serverHint":
      "Set up by your administration. You enter only your user name and password.",
    "ownMailbox.serverFixed":
      "Your administration sets the mail server. Ask an admin to set this mailbox up.",
    "ownMailbox.placeLabel": "Mailbox",
    "ownMailbox.placeOther": "Another mail server",
    "ownMailbox.placeOtherText": "You enter the server yourself.",
    "ownMailbox.usernamePlaceholder": "name@{domain}",
    "ownMailbox.usernameLabel": "User name",
    "ownMailbox.usernameHint": "Usually the mailbox's address.",
    "ownMailbox.passwordLabel": "Password or app password",
    "ownMailbox.passwordHint":
      "Where your mail provider offers app passwords, use one for this alone. It is stored encrypted, sent only to the mail server and never shown again.",
    "ownMailbox.details": "Technical details",
    "ownMailbox.portLabel": "Port",
    "ownMailbox.portHint": "IMAP over TLS, 993 at almost every provider.",
    "ownMailbox.connect": "Connect",
    "ownMailbox.checking": "Signing in at {host}…",
    "ownMailbox.hostEmpty": "Enter the mail server.",
    "ownMailbox.hostInvalid":
      "Enter only the host name, such as imap.example.com, without imaps://, a port or a path.",
    "ownMailbox.usernameEmpty": "Enter the user name.",
    "ownMailbox.usernameInvalid": "This user name cannot be used here.",
    "ownMailbox.passwordEmpty": "Enter the password.",
    "ownMailbox.portInvalid": "Enter a port from 1 to 65535.",
    "ownMailbox.portPlain": "Port 143 is IMAP without TLS. Use the TLS port, usually 993.",
    "ownMailbox.egress":
      "A mailbox on {host} cannot be added here. The operator lists the allowed mail servers under modules.connections.ownMailboxes.hosts.",
    "ownMailbox.loginRefused":
      "{host} refused the user name or the password. Check both and type the password again.",
    "ownMailbox.unreachable":
      "{host} did not answer as a mail server. Check the server and the port.",
    "ownMailbox.limit":
      "You have added {limit} servers and mailboxes, the most allowed here. Remove one first.",
    "ownMailbox.off": "Adding your own mailbox is switched off here.",
    "ownMailbox.failed": "Adding the mailbox did not work. Try again.",
    "ownMailbox.connected": "Signed in at {host}.",
    "ownMailbox.nameLabel": "Name",
    "ownMailbox.nameHint": "What you and your agents call this mailbox.",
    "ownMailbox.toolsText":
      "Choose what your agents may do in this mailbox in your private chats. Everything is ticked, because the mailbox is yours alone.",
    "ownMailbox.done": "Done",
    "ownMailbox.saveFailed": "Saving did not work.",
    "ownMailbox.statePassword": "Enter password again",
    "ownMailbox.offText": "Switched off. Your agents do not use it.",
    "ownMailbox.enterPassword": "Enter password",
    "ownMailbox.replacePassword": "Replace password",
    "ownMailbox.passwordTitle": "Password for {title}",
    "ownMailbox.passwordText": "Enter this mailbox's password at {host}.",
    "ownMailbox.passwordFailed": "The password could not be saved.",
    "ownMailbox.passwordUnchecked":
      "The password is saved, but {host} did not answer. Try again later.",
    "ownMailbox.removeText":
      "Your agents can no longer use this mailbox. Your password is deleted here. The mailbox itself and its mail stay as they are."
  },
  de: {
    "ownMailbox.add": "Eigenes Postfach hinzufügen",
    "ownMailbox.cardName": "Eigenes Postfach",
    "ownMailbox.intro":
      "Deine Agenten lesen und sortieren dieses Postfach in deinen privaten Chats. Sie senden nichts und löschen nichts.",
    "ownMailbox.hostLabel": "Server",
    "ownMailbox.hostHint":
      "Der Hostname des IMAP-Servers, etwa imap.example.com, ohne imaps:// und ohne Port.",
    "ownMailbox.hostPlaceholder": "imap.example.com",
    "ownMailbox.serverHint":
      "Von deiner Administration eingerichtet. Du gibst nur deinen Benutzernamen und dein Passwort ein.",
    "ownMailbox.serverFixed":
      "Den Mailserver legt deine Administration fest. Bitte einen Admin, dieses Postfach einzurichten.",
    "ownMailbox.placeLabel": "Postfach",
    "ownMailbox.placeOther": "Anderer Mailserver",
    "ownMailbox.placeOtherText": "Du gibst den Server selbst ein.",
    "ownMailbox.usernamePlaceholder": "name@{domain}",
    "ownMailbox.usernameLabel": "Benutzername",
    "ownMailbox.usernameHint": "Meist die Adresse des Postfachs.",
    "ownMailbox.passwordLabel": "Passwort oder App-Passwort",
    "ownMailbox.passwordHint":
      "Wo dein Mail-Anbieter App-Passwörter anbietet, nimm eines nur hierfür. Es wird verschlüsselt gespeichert, nur an den Mailserver gesendet und nie wieder angezeigt.",
    "ownMailbox.details": "Technische Details",
    "ownMailbox.portLabel": "Port",
    "ownMailbox.portHint": "IMAP über TLS, bei fast jedem Anbieter 993.",
    "ownMailbox.connect": "Verbinden",
    "ownMailbox.checking": "Anmeldung bei {host} …",
    "ownMailbox.hostEmpty": "Gib den Mailserver ein.",
    "ownMailbox.hostInvalid":
      "Gib nur den Hostnamen ein, etwa imap.example.com, ohne imaps://, Port oder Pfad.",
    "ownMailbox.usernameEmpty": "Gib den Benutzernamen ein.",
    "ownMailbox.usernameInvalid": "Dieser Benutzername lässt sich hier nicht verwenden.",
    "ownMailbox.passwordEmpty": "Gib das Passwort ein.",
    "ownMailbox.portInvalid": "Gib einen Port von 1 bis 65535 ein.",
    "ownMailbox.portPlain": "Port 143 ist IMAP ohne TLS. Nimm den TLS-Port, meist 993.",
    "ownMailbox.egress":
      "Ein Postfach auf {host} lässt sich hier nicht hinzufügen. Der Betreiber nennt die erlaubten Mailserver unter modules.connections.ownMailboxes.hosts.",
    "ownMailbox.loginRefused":
      "{host} hat den Benutzernamen oder das Passwort abgelehnt. Prüf beides und gib das Passwort noch einmal ein.",
    "ownMailbox.unreachable":
      "{host} hat nicht als Mailserver geantwortet. Prüf den Server und den Port.",
    "ownMailbox.limit":
      "Du hast {limit} Server und Postfächer hinzugefügt, mehr sind hier nicht erlaubt. Entferne zuerst eines.",
    "ownMailbox.off": "Eigene Postfächer sind hier abgeschaltet.",
    "ownMailbox.failed": "Das Hinzufügen hat nicht geklappt. Versuch es noch einmal.",
    "ownMailbox.connected": "Bei {host} angemeldet.",
    "ownMailbox.nameLabel": "Name",
    "ownMailbox.nameHint": "So heißt das Postfach für dich und deine Agenten.",
    "ownMailbox.toolsText":
      "Wähle, was deine Agenten in deinen privaten Chats in diesem Postfach tun dürfen. Alles ist angehakt, weil das Postfach nur dir gehört.",
    "ownMailbox.done": "Fertig",
    "ownMailbox.saveFailed": "Das Speichern hat nicht geklappt.",
    "ownMailbox.statePassword": "Passwort neu eingeben",
    "ownMailbox.offText": "Abgeschaltet. Deine Agenten nutzen es nicht.",
    "ownMailbox.enterPassword": "Passwort eingeben",
    "ownMailbox.replacePassword": "Passwort ersetzen",
    "ownMailbox.passwordTitle": "Passwort für {title}",
    "ownMailbox.passwordText": "Gib das Passwort dieses Postfachs bei {host} ein.",
    "ownMailbox.passwordFailed": "Das Passwort ließ sich nicht speichern.",
    "ownMailbox.passwordUnchecked":
      "Das Passwort ist gespeichert, aber {host} hat nicht geantwortet. Versuch es später noch einmal.",
    "ownMailbox.removeText":
      "Deine Agenten können dieses Postfach dann nicht mehr nutzen. Dein Passwort wird hier gelöscht. Das Postfach selbst und seine Mails bleiben, wie sie sind."
  }
});
