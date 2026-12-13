import { defineTranslations } from "./translation-area";

// The folders a shared Connection's operations work in, on the Connection's page: what agents
// see through it, the folder chooser's own words and how a pattern is written.

export const connectionFolders = defineTranslations({
  en: {
    "connectionFolders.title": "Shared folders",
    "connectionFolders.description":
      "What agents see through this connection. Each shared folder counts with everything in it. Anything not listed stays hidden, folders added later included.",
    "connectionFolders.reachNone":
      "Nothing is shared. Agents see no files through this connection.",
    "connectionFolders.reachFolder": "Agents see 1 folder with everything in it.",
    "connectionFolders.reachFolders": "Agents see {count} folders, each with everything in it.",
    "connectionFolders.reachWhole": "Agents see everything the signed-in account sees.",
    "connectionFolders.reachExceptOne": "1 exception keeps files or folders hidden.",
    "connectionFolders.reachExcept": "{count} exceptions keep files or folders hidden.",
    "connectionFolders.wholeHint": "Choose folders to share only those.",
    "connectionFolders.folderUnread":
      "This folder was not found. It may be deleted, or the sign-in no longer reaches it.",
    "connectionFolders.edit": "Change",
    "connectionFolders.choose": "Choose folders",
    "connectionFolders.noFolders": "No folder is shared yet.",
    "connectionFolders.removeFolder": "Stop sharing {name}",
    "connectionFolders.tooManyFolders":
      "At most {max} folders. Share a folder above them and leave out what should stay hidden.",
    "connectionFolders.pickTitle": "Share folders",
    "connectionFolders.pickDescription":
      "Agents see everything in a ticked folder, with the folders below it and those added there later. Untick a folder below it to keep that one hidden, in every shared folder that holds one of that name.",
    "connectionFolders.excludeTitle": "Exceptions",
    "connectionFolders.excludeCountOne": "1 exception",
    "connectionFolders.excludeCount": "{count} exceptions",
    "connectionFolders.excludeHelp":
      "What stays hidden inside the shared folders. Each exception is a pattern on the path below a shared folder: * stands for any text within a name, ** for any number of folders. An exception counts in every shared folder.",
    "connectionFolders.exampleFolderPattern": "Archive/**",
    "connectionFolders.exampleFolder":
      "the folder Archive directly in a shared folder, with everything in it",
    "connectionFolders.exampleNamePattern": "**/*confidential*",
    "connectionFolders.exampleName":
      "every file and folder with “confidential” in its name, wherever it lies",
    "connectionFolders.exampleTypePattern": "**/*.xlsx",
    "connectionFolders.exampleType": "every Excel file",
    "connectionFolders.excludeNew": "New exception",
    "connectionFolders.excludeAdd": "Add",
    "connectionFolders.excludeEmpty": "No exceptions: everything in the shared folders is visible.",
    "connectionFolders.removeExclude": "Remove the exception {pattern}",
    "connectionFolders.tooManyExcludes": "At most {max} exceptions.",
    "connectionFolders.afterSave": "After saving:",
    "connectionFolders.widens": "That is more than agents see now.",
    "connectionFolders.unhides": "No longer hidden, in any shared folder: {patterns}.",
    "connectionFolders.unhidesMore": "{patterns} and {count} more",
    "connectionFolders.noneDropsExcludes": "The exceptions are removed with the last folder.",
    "connectionFolders.signInStays": "Sign-in and credentials stay as they are."
  },
  de: {
    "connectionFolders.title": "Freigegebene Ordner",
    "connectionFolders.description":
      "Was Agenten über diese Verbindung sehen. Jeder freigegebene Ordner zählt mit allem darin. Was hier nicht steht, bleibt verborgen, auch später angelegte Ordner.",
    "connectionFolders.reachNone":
      "Nichts ist freigegeben. Agenten sehen über diese Verbindung keine Dateien.",
    "connectionFolders.reachFolder": "Agenten sehen 1 Ordner mit allem darin.",
    "connectionFolders.reachFolders": "Agenten sehen {count} Ordner, jeweils mit allem darin.",
    "connectionFolders.reachWhole": "Agenten sehen alles, was das angemeldete Konto sieht.",
    "connectionFolders.reachExceptOne": "1 Ausnahme hält Dateien oder Ordner verborgen.",
    "connectionFolders.reachExcept": "{count} Ausnahmen halten Dateien oder Ordner verborgen.",
    "connectionFolders.wholeHint": "Wähle Ordner, um nur diese freizugeben.",
    "connectionFolders.folderUnread":
      "Dieser Ordner wurde nicht gefunden. Vielleicht wurde er gelöscht, oder die Anmeldung erreicht ihn nicht mehr.",
    "connectionFolders.edit": "Ändern",
    "connectionFolders.choose": "Ordner wählen",
    "connectionFolders.noFolders": "Noch ist kein Ordner freigegeben.",
    "connectionFolders.removeFolder": "{name} nicht mehr freigeben",
    "connectionFolders.tooManyFolders":
      "Höchstens {max} Ordner. Gib einen Ordner darüber frei und nimm aus, was verborgen bleiben soll.",
    "connectionFolders.pickTitle": "Ordner freigeben",
    "connectionFolders.pickDescription":
      "Agenten sehen alles in einem angehakten Ordner, mit den Ordnern darunter und denen, die dort später dazukommen. Ein Ordner darunter ohne Haken bleibt verborgen, und zwar in jedem freigegebenen Ordner, der einen gleichnamigen enthält.",
    "connectionFolders.excludeTitle": "Ausnahmen",
    "connectionFolders.excludeCountOne": "1 Ausnahme",
    "connectionFolders.excludeCount": "{count} Ausnahmen",
    "connectionFolders.excludeHelp":
      "Was in den freigegebenen Ordnern verborgen bleibt. Jede Ausnahme ist ein Muster auf dem Pfad unterhalb eines freigegebenen Ordners: * steht für beliebigen Text in einem Namen, ** für beliebig viele Ordner. Eine Ausnahme gilt in jedem freigegebenen Ordner.",
    "connectionFolders.exampleFolderPattern": "Archiv/**",
    "connectionFolders.exampleFolder":
      "der Ordner Archiv direkt in einem freigegebenen Ordner, mit allem darin",
    "connectionFolders.exampleNamePattern": "**/*vertraulich*",
    "connectionFolders.exampleName":
      "jede Datei und jeder Ordner mit „vertraulich“ im Namen, egal wo",
    "connectionFolders.exampleTypePattern": "**/*.xlsx",
    "connectionFolders.exampleType": "jede Excel-Datei",
    "connectionFolders.excludeNew": "Neue Ausnahme",
    "connectionFolders.excludeAdd": "Hinzufügen",
    "connectionFolders.excludeEmpty":
      "Keine Ausnahmen: Alles in den freigegebenen Ordnern ist sichtbar.",
    "connectionFolders.removeExclude": "Ausnahme {pattern} entfernen",
    "connectionFolders.tooManyExcludes": "Höchstens {max} Ausnahmen.",
    "connectionFolders.afterSave": "Nach dem Speichern:",
    "connectionFolders.widens": "Das ist mehr, als Agenten jetzt sehen.",
    "connectionFolders.unhides":
      "Nicht mehr verborgen, in keinem freigegebenen Ordner: {patterns}.",
    "connectionFolders.unhidesMore": "{patterns} und {count} weitere",
    "connectionFolders.noneDropsExcludes": "Mit dem letzten Ordner entfallen auch die Ausnahmen.",
    "connectionFolders.signInStays": "Anmeldung und Zugangsdaten bleiben, wie sie sind."
  }
});
