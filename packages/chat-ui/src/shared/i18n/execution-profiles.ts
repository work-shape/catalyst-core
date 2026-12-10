import { defineTranslations } from "./translation-area";

/** Settings > Instance > Execution profiles (AW-5b): what the box of an agent step gets. */
export const executionProfiles = defineTranslations({
  en: {
    "settings.executionProfiles": "Execution profiles",
    "executionProfiles.description":
      "What the box of a workflow's agent step gets: its image, its limits and the hosts it may reach. A step names a profile; without one it runs in standard.",
    "executionProfiles.loadFailed": "The execution profiles could not be loaded.",
    "executionProfiles.new": "New profile",
    "executionProfiles.fromRelease": "From the release",
    "executionProfiles.standardNote":
      "The release ships this profile. Nobody changes or removes it, and its limits are the most any profile may have.",
    "executionProfiles.empty":
      "No profiles of this instance yet. Every agent step runs in standard.",
    "executionProfiles.noNetwork": "No network",
    "executionProfiles.hostsOne": "1 host",
    "executionProfiles.hostsOther": "{count} hosts",
    "executionProfiles.revision": "Revision {revision}",
    "executionProfiles.editLabel": "Edit {name}",
    "executionProfiles.delete": "Remove",
    "executionProfiles.deleteLabel": "Remove {name}",
    "executionProfiles.detail.description": "Description",
    "executionProfiles.detail.image": "Image",
    "executionProfiles.detail.network": "Network",
    "executionProfiles.detail.hosts": "Hosts a box reaches",
    "executionProfiles.detail.changed": "Last changed",
    "executionProfiles.detail.releaseLimit": "{amount} (the release's)",
    "executionProfiles.networkRefusedBanner":
      "No profile of this instance can have network. The instance holds production data, and boxes with network run only on a separate sandbox host, which the technical team sets up.",
    "executionProfiles.unsandboxedTitle": "Boxes with network run without the sandboxed runtime",
    "executionProfiles.unsandboxedBadge": "No sandboxed runtime",
    "executionProfiles.unsandboxed":
      "The release config switches allowNetworkWithoutSandboxedRuntime on. That is for development machines only: a box that reaches the network is not isolated as it is in production.",
    "executionProfiles.createTitle": "New execution profile",
    "executionProfiles.editTitle": "Edit {name}",
    "executionProfiles.dialogDescription":
      "A change holds from the next box that starts. A box that already runs keeps what it started with.",
    "executionProfiles.create": "Add profile",
    "executionProfiles.save": "Save",
    "executionProfiles.name": "Name",
    "executionProfiles.nameHint":
      "What an agent step writes as its profile, such as python-packages. It cannot be changed later.",
    "executionProfiles.descriptionField": "Description",
    "executionProfiles.image": "Image",
    "executionProfiles.imageHint": "One of the images this release ships.",
    "executionProfiles.limits": "Limits",
    "executionProfiles.limitsHint":
      "Each limit may be at most the release's. Leave a field empty to use the release's.",
    "executionProfiles.limit.cpu": "CPUs",
    "executionProfiles.limit.memoryBytes": "Memory in GiB",
    "executionProfiles.limit.pids": "Processes",
    "executionProfiles.limit.diskBytes": "Disk in GiB",
    "executionProfiles.limit.commandTimeoutSeconds": "Command timeout in minutes",
    "executionProfiles.limit.lifetimeSeconds": "Lifetime in minutes",
    "executionProfiles.limit.idleTimeoutSeconds": "Idle timeout in minutes",
    "executionProfiles.limitName.cpu": "CPUs",
    "executionProfiles.limitName.memoryBytes": "Memory",
    "executionProfiles.limitName.pids": "Processes",
    "executionProfiles.limitName.diskBytes": "Disk",
    "executionProfiles.limitName.commandTimeoutSeconds": "Command timeout",
    "executionProfiles.limitName.lifetimeSeconds": "Lifetime",
    "executionProfiles.limitName.idleTimeoutSeconds": "Idle timeout",
    "executionProfiles.ceiling": "At most {ceiling}",
    "executionProfiles.amount.count": "{amount}",
    "executionProfiles.amount.gib": "{amount} GiB",
    "executionProfiles.amount.minutes": "{amount} min",
    "executionProfiles.network": "Network",
    "executionProfiles.networkNone": "No network",
    "executionProfiles.networkNoneHint": "The box reaches nothing outside itself.",
    "executionProfiles.networkAllowlist": "Allowlist",
    "executionProfiles.networkAllowlistHint":
      "The box reaches only the hosts listed here, through its egress proxy.",
    "executionProfiles.networkRefused":
      "Not available on this instance: it holds production data, and boxes with network run only on a separate sandbox host.",
    "executionProfiles.allowlist": "Hosts the box may reach",
    "executionProfiles.hostNumbered": "Host {number}",
    "executionProfiles.hostPlaceholder": "pypi.org or *.example.org",
    "executionProfiles.port": "Port",
    "executionProfiles.portNumbered": "Port of host {number}",
    "executionProfiles.addHost": "Add host",
    "executionProfiles.removeHost": "Remove host {number}",
    "executionProfiles.allowlistHint":
      "A host name, or *. for exactly one label under a name. Never an address or a range. An empty port is 443.",
    "executionProfiles.allowlistScopeTitle":
      "An allowlist bounds where a box can reach, not what it can say there",
    "executionProfiles.allowlistScope":
      "The proxy sees the host a box connects to, never the content. Many sites share one content network, and a connection to an allowed host on it can be passed on to another site there (domain fronting). List only hosts you would trust with the data in the box.",
    "executionProfiles.republishTitle":
      "Published workflows keep the network they were published with",
    "executionProfiles.republish":
      "Publishing a workflow pins the hosts of the profiles its steps name. More hosts here reach a published workflow only after it is published again. Fewer hosts hold at once.",
    "executionProfiles.mirrors": "Package mirrors",
    "executionProfiles.mirrorsHint":
      "Where pip and npm in the box fetch packages. Each mirror's host joins the allowlist. Only with an allowlist.",
    "executionProfiles.mirror.pypi": "PyPI mirror",
    "executionProfiles.mirror.npm": "npm mirror",
    "executionProfiles.mirrorPlaceholder.pypi": "https://pypi.mirror.example/simple",
    "executionProfiles.mirrorPlaceholder.npm": "https://npm.mirror.example",
    "executionProfiles.mirrorHint": "An https address without a user, password or token.",
    "executionProfiles.deleteTitle": "Remove {name}?",
    "executionProfiles.deleteBody":
      "A step that names this profile fails at its next box start, until a profile of this name is added again. Published workflows are not changed.",
    "executionProfiles.deleteFailed": "The profile was not removed. Try again.",
    "executionProfiles.error.saveFailed": "The profile was not saved. Try again.",
    "executionProfiles.error.fields": "Check the marked fields.",
    "executionProfiles.error.name":
      "Use lowercase letters, digits and hyphens, starting with a letter, at most 63 characters.",
    "executionProfiles.error.releaseProfile":
      "standard is the release's profile. Choose another name.",
    "executionProfiles.error.image": "This release does not ship that image.",
    "executionProfiles.error.nameTaken":
      "A profile of this name exists. Choose another name or edit it.",
    "executionProfiles.error.number": "Enter a number above 0.",
    "executionProfiles.error.whole": "Enter a whole number above 0.",
    "executionProfiles.error.aboveCeiling": "At most {ceiling}, the release's limit.",
    "executionProfiles.error.hostMissing": "Enter a host name.",
    "executionProfiles.error.hostIsAddress":
      "An address is not allowed. Enter a host name such as pypi.org.",
    "executionProfiles.error.hostIsRange": "A range is not allowed. Enter a host name.",
    "executionProfiles.error.hostNotAName":
      "This is no host name. Use a name such as pypi.org, or *.example.org for one label under a name.",
    "executionProfiles.error.port": "A port is a whole number from 1 to 65535.",
    "executionProfiles.error.allowlistEmpty": "Add at least one host or a package mirror.",
    "executionProfiles.error.mirrorNeedsNetwork":
      "A package mirror is a host the box reaches. Choose the allowlist.",
    "executionProfiles.error.mirrorNotHttps": "A mirror's address must be an https address.",
    "executionProfiles.error.mirrorCredentials":
      "Leave the user and the password out of the address: no secret enters a box this way.",
    "executionProfiles.error.mirrorQuery":
      "Leave out the question mark and what follows it: a token does not belong in the address.",
    "executionProfiles.error.mirrorHostNotAName":
      "The mirror's host must be a name, not an address.",
    "executionProfiles.error.mirrorNotAUrl": "This is no web address.",
    "executionProfiles.error.noBoxes": "This instance runs no boxes for agent steps."
  },
  de: {
    "settings.executionProfiles": "Ausführungsprofile",
    "executionProfiles.description":
      "Was die Box eines Agentenschritts in einem Workflow bekommt: ihr Image, ihre Limits und die Hosts, die sie erreichen darf. Ein Schritt nennt ein Profil; ohne läuft er in standard.",
    "executionProfiles.loadFailed": "Die Ausführungsprofile konnten nicht geladen werden.",
    "executionProfiles.new": "Neues Profil",
    "executionProfiles.fromRelease": "Aus dem Release",
    "executionProfiles.standardNote":
      "Das Release liefert dieses Profil mit. Niemand ändert oder entfernt es, und seine Limits sind das Höchste, was ein Profil haben darf.",
    "executionProfiles.empty":
      "Noch keine eigenen Profile dieser Instanz. Jeder Agentenschritt läuft in standard.",
    "executionProfiles.noNetwork": "Kein Netzwerk",
    "executionProfiles.hostsOne": "1 Host",
    "executionProfiles.hostsOther": "{count} Hosts",
    "executionProfiles.revision": "Revision {revision}",
    "executionProfiles.editLabel": "{name} bearbeiten",
    "executionProfiles.delete": "Entfernen",
    "executionProfiles.deleteLabel": "{name} entfernen",
    "executionProfiles.detail.description": "Beschreibung",
    "executionProfiles.detail.image": "Image",
    "executionProfiles.detail.network": "Netzwerk",
    "executionProfiles.detail.hosts": "Hosts, die eine Box erreicht",
    "executionProfiles.detail.changed": "Zuletzt geändert",
    "executionProfiles.detail.releaseLimit": "{amount} (vom Release)",
    "executionProfiles.networkRefusedBanner":
      "Kein Profil dieser Instanz kann Netzwerk haben. Die Instanz hält Produktionsdaten, und Boxen mit Netzwerk laufen nur auf einem getrennten Sandbox-Host, den das technische Team einrichtet.",
    "executionProfiles.unsandboxedTitle":
      "Boxen mit Netzwerk laufen ohne die abgeschottete Laufzeit",
    "executionProfiles.unsandboxedBadge": "Ohne abgeschottete Laufzeit",
    "executionProfiles.unsandboxed":
      "Die Release-Konfiguration schaltet allowNetworkWithoutSandboxedRuntime ein. Das ist nur für Entwicklungsrechner gedacht: Eine Box, die das Netzwerk erreicht, ist nicht so isoliert wie in Produktion.",
    "executionProfiles.createTitle": "Neues Ausführungsprofil",
    "executionProfiles.editTitle": "{name} bearbeiten",
    "executionProfiles.dialogDescription":
      "Eine Änderung gilt ab der nächsten Box, die startet. Eine Box, die schon läuft, behält, womit sie gestartet ist.",
    "executionProfiles.create": "Profil hinzufügen",
    "executionProfiles.save": "Speichern",
    "executionProfiles.name": "Name",
    "executionProfiles.nameHint":
      "Was ein Agentenschritt als sein Profil angibt, etwa python-packages. Er lässt sich später nicht ändern.",
    "executionProfiles.descriptionField": "Beschreibung",
    "executionProfiles.image": "Image",
    "executionProfiles.imageHint": "Eines der Images, die dieses Release mitliefert.",
    "executionProfiles.limits": "Limits",
    "executionProfiles.limitsHint":
      "Jedes Limit darf höchstens das des Release sein. Lass ein Feld leer, um das des Release zu nehmen.",
    "executionProfiles.limit.cpu": "CPUs",
    "executionProfiles.limit.memoryBytes": "Arbeitsspeicher in GiB",
    "executionProfiles.limit.pids": "Prozesse",
    "executionProfiles.limit.diskBytes": "Speicherplatz in GiB",
    "executionProfiles.limit.commandTimeoutSeconds": "Zeitlimit je Befehl in Minuten",
    "executionProfiles.limit.lifetimeSeconds": "Lebensdauer in Minuten",
    "executionProfiles.limit.idleTimeoutSeconds": "Leerlauf-Zeitlimit in Minuten",
    "executionProfiles.limitName.cpu": "CPUs",
    "executionProfiles.limitName.memoryBytes": "Arbeitsspeicher",
    "executionProfiles.limitName.pids": "Prozesse",
    "executionProfiles.limitName.diskBytes": "Speicherplatz",
    "executionProfiles.limitName.commandTimeoutSeconds": "Zeitlimit je Befehl",
    "executionProfiles.limitName.lifetimeSeconds": "Lebensdauer",
    "executionProfiles.limitName.idleTimeoutSeconds": "Leerlauf-Zeitlimit",
    "executionProfiles.ceiling": "Höchstens {ceiling}",
    "executionProfiles.amount.count": "{amount}",
    "executionProfiles.amount.gib": "{amount} GiB",
    "executionProfiles.amount.minutes": "{amount} min",
    "executionProfiles.network": "Netzwerk",
    "executionProfiles.networkNone": "Kein Netzwerk",
    "executionProfiles.networkNoneHint": "Die Box erreicht nichts außerhalb von sich.",
    "executionProfiles.networkAllowlist": "Erlaubnisliste",
    "executionProfiles.networkAllowlistHint":
      "Die Box erreicht nur die hier genannten Hosts, über ihren Egress-Proxy.",
    "executionProfiles.networkRefused":
      "Auf dieser Instanz nicht verfügbar: Sie hält Produktionsdaten, und Boxen mit Netzwerk laufen nur auf einem getrennten Sandbox-Host.",
    "executionProfiles.allowlist": "Hosts, die die Box erreichen darf",
    "executionProfiles.hostNumbered": "Host {number}",
    "executionProfiles.hostPlaceholder": "pypi.org oder *.example.org",
    "executionProfiles.port": "Port",
    "executionProfiles.portNumbered": "Port von Host {number}",
    "executionProfiles.addHost": "Host hinzufügen",
    "executionProfiles.removeHost": "Host {number} entfernen",
    "executionProfiles.allowlistHint":
      "Ein Hostname, oder *. für genau ein Label unter einem Namen. Nie eine Adresse oder ein Bereich. Ein leerer Port ist 443.",
    "executionProfiles.allowlistScopeTitle":
      "Eine Erlaubnisliste begrenzt, wohin eine Box gelangt, nicht, was sie dort sagt",
    "executionProfiles.allowlistScope":
      "Der Proxy sieht den Host, mit dem sich eine Box verbindet, nie den Inhalt. Viele Seiten teilen sich ein Content-Netzwerk, und eine Verbindung zu einem erlaubten Host darin kann dort an eine andere Seite weitergereicht werden (Domain-Fronting). Nenne nur Hosts, denen du die Daten in der Box anvertrauen würdest.",
    "executionProfiles.republishTitle":
      "Veröffentlichte Workflows behalten das Netzwerk, mit dem sie veröffentlicht wurden",
    "executionProfiles.republish":
      "Das Veröffentlichen eines Workflows hält die Hosts der Profile fest, die seine Schritte nennen. Mehr Hosts hier erreichen einen veröffentlichten Workflow erst, wenn er erneut veröffentlicht wird. Weniger Hosts gelten sofort.",
    "executionProfiles.mirrors": "Paket-Mirrors",
    "executionProfiles.mirrorsHint":
      "Woher pip und npm in der Box Pakete holen. Der Host jedes Mirrors kommt auf die Erlaubnisliste. Nur mit einer Erlaubnisliste.",
    "executionProfiles.mirror.pypi": "PyPI-Mirror",
    "executionProfiles.mirror.npm": "npm-Mirror",
    "executionProfiles.mirrorPlaceholder.pypi": "https://pypi.mirror.example/simple",
    "executionProfiles.mirrorPlaceholder.npm": "https://npm.mirror.example",
    "executionProfiles.mirrorHint": "Eine https-Adresse ohne Benutzer, Passwort oder Token.",
    "executionProfiles.deleteTitle": "{name} entfernen?",
    "executionProfiles.deleteBody":
      "Ein Schritt, der dieses Profil nennt, schlägt beim nächsten Start seiner Box fehl, bis wieder ein Profil mit diesem Namen hinzugefügt wird. Veröffentlichte Workflows werden nicht geändert.",
    "executionProfiles.deleteFailed": "Das Profil wurde nicht entfernt. Versuche es erneut.",
    "executionProfiles.error.saveFailed": "Das Profil wurde nicht gespeichert. Versuche es erneut.",
    "executionProfiles.error.fields": "Prüfe die markierten Felder.",
    "executionProfiles.error.name":
      "Nutze Kleinbuchstaben, Ziffern und Bindestriche, beginnend mit einem Buchstaben, höchstens 63 Zeichen.",
    "executionProfiles.error.releaseProfile":
      "standard ist das Profil des Release. Wähle einen anderen Namen.",
    "executionProfiles.error.image": "Dieses Release liefert dieses Image nicht mit.",
    "executionProfiles.error.nameTaken":
      "Ein Profil mit diesem Namen gibt es schon. Wähle einen anderen Namen oder bearbeite es.",
    "executionProfiles.error.number": "Gib eine Zahl über 0 ein.",
    "executionProfiles.error.whole": "Gib eine ganze Zahl über 0 ein.",
    "executionProfiles.error.aboveCeiling": "Höchstens {ceiling}, das Limit des Release.",
    "executionProfiles.error.hostMissing": "Gib einen Hostnamen ein.",
    "executionProfiles.error.hostIsAddress":
      "Eine Adresse ist nicht erlaubt. Gib einen Hostnamen ein, etwa pypi.org.",
    "executionProfiles.error.hostIsRange":
      "Ein Bereich ist nicht erlaubt. Gib einen Hostnamen ein.",
    "executionProfiles.error.hostNotAName":
      "Das ist kein Hostname. Nutze einen Namen wie pypi.org, oder *.example.org für ein Label unter einem Namen.",
    "executionProfiles.error.port": "Ein Port ist eine ganze Zahl von 1 bis 65535.",
    "executionProfiles.error.allowlistEmpty":
      "Füge mindestens einen Host oder einen Paket-Mirror hinzu.",
    "executionProfiles.error.mirrorNeedsNetwork":
      "Ein Paket-Mirror ist ein Host, den die Box erreicht. Wähle die Erlaubnisliste.",
    "executionProfiles.error.mirrorNotHttps":
      "Die Adresse eines Mirrors muss eine https-Adresse sein.",
    "executionProfiles.error.mirrorCredentials":
      "Lass Benutzer und Passwort aus der Adresse weg: So gelangt kein Geheimnis in eine Box.",
    "executionProfiles.error.mirrorQuery":
      "Lass das Fragezeichen und alles danach weg: Ein Token gehört nicht in die Adresse.",
    "executionProfiles.error.mirrorHostNotAName":
      "Der Host des Mirrors muss ein Name sein, keine Adresse.",
    "executionProfiles.error.mirrorNotAUrl": "Das ist keine Webadresse.",
    "executionProfiles.error.noBoxes": "Diese Instanz führt keine Boxen für Agentenschritte aus."
  }
});
