import type { LocaleCode } from "@work-shape/catalyst-api-client";

/** Both languages hold the same keys: one that a language lacks does not compile. */
function inBothLanguages<Key extends string>(
  messages: Record<LocaleCode, Record<Key, string>>
): Record<LocaleCode, Record<Key, string>> {
  return messages;
}

/** Every message of the package. */
export const workflowMessages = inBothLanguages({
  en: {
    "workflows.reason.confirmationUnattended":
      "The agent asked for confirmation, but nobody is present to confirm it.",
    "workflows.reason.confirmationUnattendedNamed":
      "The agent called “{operation}”, which needs a confirmation, but nobody is present to confirm it.",
    "workflows.advice.confirmationUnattended":
      "Ask an administrator to require approval for this action, then start a new run.",
    "workflows.panel.agentTools": "Tools",
    "workflows.panel.noAgentTools": "No tools",
    "workflows.panel.agentUsage": "Tokens used",
    "workflows.pin.openRun": "Open that run",
    "workflows.pin.used":
      "This test run took the step's output from an earlier run and did not run it.",
    "workflows.rerun.of": "This run runs an earlier run again from “{step}”.",
    "workflows.rerun.openOriginal": "Open the earlier run",
    "workflows.rerun.reused":
      "This step was not run again: its output is taken from the run this one runs again.",
    "workflows.simulated.wouldAskConfirmation":
      "Live, the call would have asked for a confirmation.",
    "workflows.simulated.wouldAskApproval":
      "Live, the call would have waited for another person's approval.",
    "workflows.simulated.would":
      "Simulated: nothing was changed. Live, this step would have called “{operation}” with these values.",
    "workflows.simulated.nothing": "Simulated: nothing was changed.",
    "workflows.run.publishedAsksShort": "Asks for approval when published",
    "workflows.run.publishedAsksApproval": "A published run asks for approval here",
    "workflows.advice.testerMissingRight":
      "Ask an administrator for the right, or ask someone who holds it to test the workflow.",
    "workflows.reason.testerMissingRight":
      "You may not do this: a test run acts as you, and you lack a right.",
    "workflows.reason.testerMissingRightNamed":
      "You may not do this: a test run acts as you, and you lack the right “{right}”.",
    "workflows.reason.testerKeyUnusable":
      "The API key this test run was started with has been revoked or has expired, so the run stopped.",
    "workflows.advice.testerKeyUnusable":
      "Test the workflow again here in the app, or start the test run with a key that is still valid.",
    "workflows.reason.testerKeyScope":
      "The API key this test run was started with may not do this. You hold the right yourself, the key does not.",
    "workflows.reason.testerKeyScopeNamed":
      "The API key this test run was started with lacks the right “{right}”, which you hold yourself.",
    "workflows.advice.testerKeyScope":
      "Test the workflow here in the app, or start the test run with a key that has this right.",
    "workflows.reason.testerKeyCannotCarry":
      "No API key can be given the right this step needs, so a test run started with a key cannot run it.",
    "workflows.reason.testerKeyCannotCarryNamed":
      "No API key can be given the right “{right}”, so a test run started with a key cannot run this step.",
    "workflows.advice.testerKeyCannotCarry": "Test the workflow here in the app.",
    "workflows.run.testBadge": "Test run",
    "workflows.run.testFromApp": "Test · from App draft “{app}”",
    "workflows.run.testLine":
      "Test run of the draft. It reads live data as {person}; steps that change something are simulated unless they run live once.",
    "workflows.run.testTitle": "Test run of {date}",
    "workflows.target.label": "Target",
    "workflows.advice.accountInactive":
      "An administrator restores the account or switches it on under {place}, or you choose another active account in the workflow.",
    "workflows.advice.crashed":
      "Run it again. If it breaks off again, pass the technical details to an administrator.",
    "workflows.advice.dataMismatch":
      "Running it again ends the same way: whoever builds the workflow has to change the step.",
    "workflows.advice.durationLimit":
      "Run it again when there is less to do, or have the workflow split into smaller ones.",
    "workflows.advice.usageLimit":
      "Start it again once the limit has reset, or when an admin for all workspaces has raised it.",
    "workflows.advice.guardrail":
      "An administrator can say which rule it was and whether it should apply here.",
    "workflows.advice.approvalExpired":
      "Run the workflow again, or start it again from this step, and tell whoever decides.",
    "workflows.advice.nobodyToAsk":
      "Check who is responsible and whether they may see what this is about, then run the workflow again.",
    "workflows.advice.interrupted":
      "Look at what the step writes to before you run the workflow again, so nothing is done twice.",
    "workflows.advice.stillRunning":
      "Nothing needs undoing: the work ends by itself. Run the workflow again once it has, or give the step a longer timeout.",
    "workflows.advice.loopEntry": "Open a failed entry to read why, then run the workflow again.",
    "workflows.advice.missingRight":
      "Ask an administrator to give the workflow that right, then run it again.",
    "workflows.advice.missingRightAdmin":
      "Under {place}, give the workflow's account this right, then run the workflow again.",
    "workflows.advice.missingRightAdminAccount":
      "Under {place}, give the account “{account}” this right, then run the workflow again.",
    "workflows.advice.connectionUseAdmin":
      "Under {place}, allow the account “{account}” to use the Connection “{connection}”, then run the workflow again.",
    "workflows.advice.needsApproval":
      "Whoever builds the workflow has to change the step, or an administrator the rule that asks for the approval.",
    "workflows.advice.notExposed":
      "Running it again ends the same way: whoever builds the workflow has to change the step.",
    "workflows.advice.notExposedWorkflow":
      "Whoever manages the Connection “{connection}” can add “{surface}” under “{field}” for this operation on its page. Then run the workflow again.",
    "workflows.advice.notExposedOutside":
      "Whoever manages the Connection “{connection}” can add “{surface}” under “{field}” for this operation on its page. Or start the workflow here, not from an outside client.",
    "workflows.advice.notExposedOutsideOfStep":
      "Start the workflow here, not from an outside client.",
    "workflows.advice.notSupported": "Whoever builds the workflow has to replace the step.",
    "workflows.advice.operationMissing":
      "Whoever builds the workflow has to point the step at something that exists.",
    "workflows.advice.other":
      "Run it again. If it fails again, pass the technical details to whoever builds the workflow.",
    "workflows.advice.outputInvalid":
      "Running it again ends the same way: whoever builds the workflow has to change what it returns.",
    "workflows.advice.policy": "An administrator can allow it in the policy for all workspaces.",
    "workflows.advice.reachPersonOnly":
      "A person signed in to Catalyst publishes the workflow again, or has the operations it calls exposed to outside clients on the Connection's page.",
    "workflows.advice.runKeyCycle":
      "Running it again ends the same way: whoever builds the workflow has to give the started workflow a different key, or stop it from calling back into its own chain.",
    "workflows.advice.stepLimit":
      "Have the workflow work on fewer entries at once, then run it again.",
    "workflows.advice.tooMuchData":
      "Whoever builds the workflow has to make the step work on less at once.",
    "workflows.canvas.atATime": "{count} at a time.",
    "workflows.canvas.condition": "If",
    "workflows.canvas.empty": "This workflow has no steps yet.",
    "workflows.canvas.exitElse": "Otherwise",
    "workflows.canvas.exitElseIf": "Otherwise if: {name}",
    "workflows.canvas.exitThen": "If so",
    "workflows.canvas.find": "Find a step",
    "workflows.canvas.joinAll": "Goes on when all have ended",
    "workflows.canvas.label": "Steps of “{name}”",
    "workflows.canvas.loop": "Loop",
    "workflows.canvas.notReached": "Not reached",
    "workflows.canvas.open": "Open",
    "workflows.canvas.childHidden":
      "Starts a workflow you may not read, so it does not open from here.",
    "workflows.canvas.orByHand": "Or when someone starts it.",
    "workflows.canvas.parallel": "Parallel",
    "workflows.canvas.showEntries": "Show the entries",
    "workflows.canvas.showFailed": "Show the {count} failed",
    "workflows.canvas.stepsCount": "{done} of {total} steps",
    "workflows.canvas.workflow": "Workflow",
    "workflows.replay.at": "Moment {index} of {count} · {time}",
    "workflows.replay.back": "One moment back",
    "workflows.replay.empty": "No step of this run has started yet.",
    "workflows.replay.ended": "Ends: {names}",
    "workflows.replay.first": "To the start",
    "workflows.replay.forward": "One moment on",
    "workflows.replay.label": "Timeline of the run",
    "workflows.replay.open": "Timeline",
    "workflows.replay.pause": "Pause",
    "workflows.replay.play": "Replay",
    "workflows.replay.running": "{name}: since {start}, {took} so far",
    "workflows.replay.span": "{name}: {start} to {end}, {took}",
    "workflows.replay.started": "Starts: {names}",
    "workflows.replay.whole": "Whole run",
    "workflows.dataset.columns": "Columns",
    "workflows.dataset.deleted": "Removed",
    "workflows.dataset.heading": "Datasets",
    "workflows.dataset.kind.list": "List",
    "workflows.dataset.kind.number": "Number",
    "workflows.dataset.kind.record": "Record",
    "workflows.dataset.kind.text": "Text",
    "workflows.dataset.kind.value": "Any value",
    "workflows.dataset.kind.wholeNumber": "Whole number",
    "workflows.dataset.kind.yesNo": "Yes or no",
    "workflows.dataset.size": "{rows} rows, {size}",
    "workflows.dataset.unnamed": "Dataset",
    "workflows.dataset.writing": "Being written",
    "workflows.failed": "The workflow could not be loaded.",
    "workflows.panel.atOnce": "At once",
    "workflows.panel.attempts": "Attempts",
    "workflows.panel.byHand": "by hand",
    "workflows.panel.bySchedule": "on its schedule",
    "workflows.panel.forEach": "For each",
    "workflows.panel.asks": "Decides",
    "workflows.panel.recipients": "Recipients",
    "workflows.panel.delivered": "Delivered",
    "workflows.panel.viaInbox": "In the Inbox",
    "workflows.panel.viaMail": "In the Inbox and by email",
    "workflows.panel.notReached": "Not reached yet.",
    "workflows.panel.nothingMore": "The workflow says nothing more about this step.",
    "workflows.panel.openRun": "Open its run",
    "workflows.panel.openWorkflow": "Open the workflow",
    "workflows.panel.paths": "Paths",
    "workflows.panel.perEntry":
      "This step runs once for each entry. Open the loop to see the entries.",
    "workflows.panel.readsFrom": "Reads from",
    "workflows.panel.receives": "Receives",
    "workflows.panel.reserved": "This kind of step is shown here and cannot be run yet.",
    "workflows.panel.run": "This run",
    "workflows.panel.started": "Started",
    "workflows.panel.startedBy": "Started",
    "workflows.panel.state": "State",
    "workflows.panel.tabs": "Views of the step",
    "workflows.panel.passesOn": "Passes on",
    "workflows.panel.passesOnTo": "{count} to “{step}”",
    "workflows.panel.took": "Took",
    "workflows.panel.what": "What it does",
    "workflows.panel.settings": "Settings",
    "workflows.panel.worksOn": "Works on",
    "workflows.panel.childHidden": "A workflow you may not read",
    "workflows.panel.writesTo": "Writes to",
    "workflows.reason.accountInactive":
      "The account the workflow works with no longer exists or is switched off.",
    "workflows.reason.crashed": "The step broke off several times in a row.",
    "workflows.reason.dataMismatch":
      "The step did not get the data it needs from the steps before it.",
    "workflows.reason.durationLimit": "The run took longer than a run may and was stopped.",
    "workflows.reason.usageLimit": "A usage limit stopped the run.",
    "workflows.reason.guardrail": "A safety rule for all workspaces stopped this step.",
    "workflows.reason.interrupted":
      "The run was interrupted while this step was changing data. The change may or may not have happened, and the step was not repeated.",
    "workflows.reason.stillRunning":
      "The step stopped waiting at its time limit. The work it started goes on by itself.",
    "workflows.reason.stillRunningNamed": "The step stopped waiting at its time limit: {sentence}",
    "workflows.reason.loopEntry": "A step failed for one of the entries.",
    "workflows.reason.missingRight": "The workflow may not do this: it lacks a right.",
    "workflows.reason.missingRightNamed":
      "The workflow may not do this: its account lacks the right “{right}”.",
    "workflows.reason.missingRightAccount":
      "The workflow may not do this: its account “{account}” lacks the right “{right}”.",
    "workflows.reason.connectionUse":
      "The workflow may not do this: its account may not use the Connection “{connection}”.",
    "workflows.reason.connectionUseNamed":
      "The workflow may not do this: its account “{account}” may not use the Connection “{connection}”.",
    "workflows.reason.connectionUseOfStep":
      "The workflow may not do this: its account may not use the Connection that one of its steps calls.",
    "workflows.reason.connectionUseOfStepNamed":
      "The workflow may not do this: its account “{account}” may not use the Connection that one of its steps calls.",
    "workflows.reason.approvalExpired": "Nobody decided within 7 days.",
    "workflows.reason.nobodyToAsk":
      "There was nobody to ask or tell: whoever the step names is not active or may not see what it is about.",
    "workflows.reason.needsApproval":
      "This step would wait for an approval, which a run cannot do.",
    "workflows.reason.notExposed": "What this step calls is not open to this run.",
    "workflows.reason.notExposedWorkflow":
      "The Connection “{connection}” does not let Workflows call this operation.",
    "workflows.reason.notExposedWorkflowOfStep": "What this step calls is not open to Workflows.",
    "workflows.reason.notExposedOutside":
      "An outside client started this run, and the Connection “{connection}” does not let outside clients call this operation.",
    "workflows.reason.notExposedOutsideOfStep":
      "An outside client started this run, and this step reads data that is not open to outside clients.",
    "workflows.reason.notSupported": "This kind of step cannot be run here yet.",
    "workflows.reason.operationMissing": "What this step uses no longer exists here.",
    "workflows.reason.other": "The step failed.",
    "workflows.reason.outputInvalid": "The result does not have the form the workflow promises.",
    "workflows.reason.policy":
      "The policy for all workspaces does not allow this step in a workflow.",
    "workflows.reason.reachPersonOnly":
      "The workflow was published with an API key or a technical account, and it, the workflow that starts it, or an earlier run whose data it takes over reads data that is not open to outside clients.",
    "workflows.reason.runKeyCycle":
      "The key for the workflow this step starts is held by a run in its own call chain.",
    "workflows.reason.runKeyCycleNamed":
      "The key for Workflow “{workflow}” is held by a run in its own call chain.",
    "workflows.reason.stepLimit": "The run took more steps than a run may and was stopped.",
    "workflows.reason.tooMuchData": "The step had more data than a run may carry.",
    "workflows.run.atStep": "at “{step}”",
    "workflows.run.cancelled": "Cancelled",
    "workflows.run.earlierRevision":
      "This run started on an earlier version of the Workflow. The steps shown are the current ones.",
    "workflows.run.cancelledLine": "Cancelled at {time}. What was written before stays.",
    "workflows.run.continued": "Continued",
    "workflows.run.count": "{done} of {total}",
    "workflows.recipients.otherPeople": "{count} other people",
    "workflows.recipients.otherPeopleOne": "{count} other person",
    "workflows.recipients.otherWorkspaces": "{count} other workspaces",
    "workflows.recipients.otherWorkspacesOne": "{count} other workspace",
    "workflows.recipients.people": "{count} people",
    "workflows.recipients.peopleOne": "{count} person",
    "workflows.recipients.workspaces": "{count} workspaces",
    "workflows.recipients.workspacesOne": "{count} workspace",
    "workflows.run.countDone": "{count} done",
    "workflows.run.countFailed": "{count} failed",
    "workflows.run.countLeft": "{count} to go",
    "workflows.run.countRunning": "{count} running",
    "workflows.run.done": "Done",
    "workflows.run.doneWithFailures": "Done with failures",
    "workflows.run.entries": "Entries",
    "workflows.run.entriesFailed": "The entries could not be loaded.",
    "workflows.run.entry": "Entry {number}",
    "workflows.run.failed": "Failed",
    "workflows.run.failedChildRunsOne": "{count} of {total} child runs failed.",
    "workflows.run.failedChildRunsMany": "{count} of {total} child runs failed.",
    "workflows.run.failedEntriesOne": "{count} of {total} entries failed.",
    "workflows.run.failedEntriesMany": "{count} of {total} entries failed.",
    "workflows.run.failedDescendantRunsOne": "{count} child run further down has failures.",
    "workflows.run.failedDescendantRunsMany": "{count} child runs further down have failures.",
    "workflows.run.failedItemsOne": "{count} entry failed.",
    "workflows.run.failedItemsMany": "{count} entries failed.",
    "workflows.run.failedToLoad": "The run could not be loaded.",
    "workflows.run.filter": "Entries shown",
    "workflows.run.filterAll": "All",
    "workflows.run.filterFailed": "Failed",
    "workflows.run.filterRunning": "Running",
    "workflows.run.limitReached": "Stopped: limit reached",
    "workflows.run.missing": "There is no run at this address.",
    "workflows.run.noEntries": "No entries here.",
    "workflows.run.output": "What it returned",
    "workflows.run.outputText": "The output as text",
    "workflows.run.queued": "Waiting to start",
    "workflows.run.queuedLine": "Waiting to start. It begins by itself.",
    "workflows.run.rowsAll": "{shown} rows.",
    "workflows.run.rowsFirst": "The first {shown} rows. The run keeps the whole output.",
    "workflows.run.rowsOf": "{shown} of {total} rows shown.",
    "workflows.run.running": "Running",
    "workflows.run.shortened": "Shortened. The run keeps the whole output.",
    "workflows.run.showFailedChildRuns": "Show failed child runs",
    "workflows.run.showFailedEntries": "Show failed entries",
    "workflows.run.soFar": "{duration} so far",
    "workflows.run.stale": "The page has received no update for {seconds} s. Trying again.",
    "workflows.run.startStepPerson": "Started by {person}",
    "workflows.run.startStepSchedule": "Started by the schedule",
    "workflows.run.stepsFailedToLoad": "The steps could not be loaded.",
    "workflows.run.stopping": "Stopping",
    "workflows.run.stoppingLine":
      "Cancelling. The call that is going now is not broken off: the run stops when it has ended.",
    "workflows.run.thisRun": "This run",
    "workflows.run.title": "Run of {date}",
    "workflows.run.unavailable": "This run is not available to you.",
    "workflows.run.waiting": "Waiting",
    "workflows.run.waitingLine":
      "Waiting for an approval. Whoever is asked decides in their Inbox.",
    "workflows.approval.holders": "Anyone with the right “{right}”",
    "workflows.approval.waitingFor": "Waiting for {person} since {time}",
    "workflows.approval.waitingForHolders":
      "Waiting for someone with the right “{right}” since {time}",
    "workflows.approval.waitingSince": "Waiting for a decision since {time}",
    "workflows.approval.where": "It is decided in the Inbox.",
    "workflows.schedule.custom": "On a schedule",
    "workflows.schedule.daily": "Every day, {time}",
    "workflows.schedule.manualOnly": "Started by hand only",
    "workflows.schedule.monthly": "Every month on the {day}, {time}",
    "workflows.schedule.weekly": "Every {weekday}, {time}",
    "workflows.schedule.yearly": "Every year on {date}, {time}",
    "workflows.schedule.zone": "{schedule} ({zone})",
    "workflows.schedule.zoneDefault": "{schedule} (UTC, the default time zone)",
    "workflows.when.daily": "Runs every day at {time}",
    "workflows.when.hourly": "Runs every hour, on the hour",
    "workflows.when.hourlyPast": "Runs every hour, {minute} minutes past the hour",
    "workflows.when.monthly": "Runs every month on the {day} at {time}",
    "workflows.when.weekdays": "Runs Monday to Friday at {time}",
    "workflows.when.weekly": "Runs every {weekday} at {time}",
    "workflows.when.yearly": "Runs every year on {date} at {time}",
    "workflows.showMore": "Show more",
    "workflows.step.agent": "AI agent",
    "workflows.step.approval": "Waits for approval",
    "workflows.step.changing": "Changes data",
    "workflows.step.code": "Script",
    "workflows.step.fallbackApproval": "Asks for a decision in the Inbox and waits for it.",
    "workflows.step.fallbackAgent": "An AI model works on what it receives.",
    "workflows.step.fallbackCode": "Works out its result from what it receives.",
    "workflows.step.fallbackInbox": "Puts a notice in the Inbox.",
    "workflows.step.fallbackMail": "Sends a mail.",
    "workflows.step.fallbackOutput": "What the run returns.",
    "workflows.step.fallbackWorkflow": "Starts another workflow and waits for its result.",
    "workflows.step.loop": "For each {item}",
    "workflows.step.notify": "Sends a message",
    "workflows.step.operation": "Step",
    "workflows.step.output": "Result",
    "workflows.step.reading": "Reads data",
    "workflows.step.sourceEntry": "the current entry",
    "workflows.step.sourceInput": "the run's input",
    "workflows.step.sourceResult": "the result of “{step}”",
    "workflows.step.trigger": "Starts",
    "workflows.technicalDetails": "Technical details",
    "workflows.title": "Workflows",
    "workflows.mail.eyebrow": "Sends an e-mail",
    "workflows.mail.fieldFrom": "{field} from “{step}”",
    "workflows.mail.fieldOfStart": "{field} of the start",
    "workflows.mail.fieldOfEntry": "{field} of the {item}",
    "workflows.mail.toOne": "To {first}",
    "workflows.mail.toMore": "To {first} and {count} more",
    "workflows.mail.nobody": "nobody",
    "workflows.mail.systemSender": "the default sender",
    "workflows.mail.systemSenderLabel": "Default sender",
    "workflows.mail.sentence": "Sends “{subject}” to {to} as {sender}.",
    "workflows.mail.sentenceNoSubject": "Sends an e-mail to {to} as {sender}.",
    "workflows.mail.simulated": "Simulated",
    "workflows.mail.sentTo": "Sent to {count}",
    "workflows.mail.sentToAt": "Sent to {count} at {time}",
    "workflows.mail.sentTest": "Sent as a test to the tester",
    "workflows.mail.sentTestAt": "Sent as a test to the tester at {time}",
    "workflows.mail.preview": "The e-mail",
    "workflows.mail.replyTo": "Replies go to",
    "workflows.mail.language": "Language",
    "workflows.mail.languageEn": "English",
    "workflows.mail.languageDe": "German",
    "workflows.mail.outside": "Outside all workspaces",
    "workflows.mail.maySendTo": "May send to {domains}",
    "workflows.mail.maySendAnywhere": "May send to any address",
    "workflows.mail.onlyInstance": "Only to people with an account here",
    "workflows.mail.draftNote":
      "Simulated in a test run; “Run live once” sends it to the tester only.",
    "workflows.mail.shortened": "Shortened: the run keeps only the start of this e-mail to show.",
    "workflows.mail.noContent":
      "What this run sent is shown only to people who may read the run's data.",
    "workflows.mail.operation": "Operation",
    "workflows.mail.recipientIds": "Recipient ids",
    "workflows.mail.stepId": "Step id",
    "workflows.mail.unnamed": "Someone you cannot see",
    "workflows.place.accounts": "Settings › API access",
    "workflows.place.exposure": "Callable by",
    "workflows.place.exposureOutside": "Outside clients",
    "workflows.place.exposureWorkflow": "Workflows",
    "workflows.deletedAccount": "Deleted account",
    "workflows.run.stepsHidden":
      "The steps of this run are not shown, because you may not open its workflow."
  },
  de: {
    "workflows.reason.confirmationUnattended":
      "Der Agent hat um eine Bestätigung gebeten, aber niemand ist anwesend, um sie zu geben.",
    "workflows.reason.confirmationUnattendedNamed":
      "Der Agent hat „{operation}“ aufgerufen. Das braucht eine Bestätigung, aber niemand ist anwesend, um sie zu geben.",
    "workflows.advice.confirmationUnattended":
      "Bitte einen Administrator, für diese Aktion eine Freigabe zu verlangen. Starte den Lauf dann erneut.",
    "workflows.panel.agentTools": "Werkzeuge",
    "workflows.panel.noAgentTools": "Keine Werkzeuge",
    "workflows.panel.agentUsage": "Verwendete Tokens",
    "workflows.pin.openRun": "Diesen Lauf öffnen",
    "workflows.pin.used":
      "Dieser Testlauf hat die Ausgabe des Schritts aus einem früheren Lauf übernommen und ihn nicht ausgeführt.",
    "workflows.rerun.of": "Dieser Lauf führt einen früheren Lauf ab „{step}“ erneut aus.",
    "workflows.rerun.openOriginal": "Früheren Lauf öffnen",
    "workflows.rerun.reused":
      "Dieser Schritt lief nicht erneut: Seine Ausgabe stammt aus dem Lauf, den dieser erneut ausführt.",
    "workflows.simulated.wouldAskConfirmation":
      "Live hätte der Aufruf nach einer Bestätigung gefragt.",
    "workflows.simulated.wouldAskApproval":
      "Live hätte der Aufruf auf die Freigabe einer anderen Person gewartet.",
    "workflows.simulated.would":
      "Simuliert: Es wurde nichts geändert. Live hätte dieser Schritt „{operation}“ mit diesen Werten aufgerufen.",
    "workflows.simulated.nothing": "Simuliert: Es wurde nichts geändert.",
    "workflows.run.publishedAsksShort": "Eine veröffentlichte Ausführung fragt hier nach Freigabe",
    "workflows.run.publishedAsksApproval":
      "Eine veröffentlichte Ausführung fragt hier nach Freigabe",
    "workflows.advice.testerMissingRight":
      "Bitte einen Administrator um das Recht, oder bitte jemanden, der es hat, den Workflow zu testen.",
    "workflows.reason.testerMissingRight":
      "Du darfst das nicht: Ein Testlauf handelt als du, und dir fehlt ein Recht.",
    "workflows.reason.testerMissingRightNamed":
      "Du darfst das nicht: Ein Testlauf handelt als du, und dir fehlt das Recht „{right}“.",
    "workflows.reason.testerKeyUnusable":
      "Der API-Schlüssel, mit dem dieser Testlauf gestartet wurde, wurde widerrufen oder ist abgelaufen. Deshalb wurde der Lauf gestoppt.",
    "workflows.advice.testerKeyUnusable":
      "Teste den Workflow hier in der App erneut, oder starte den Testlauf mit einem Schlüssel, der noch gültig ist.",
    "workflows.reason.testerKeyScope":
      "Der API-Schlüssel, mit dem dieser Testlauf gestartet wurde, darf das nicht. Du selbst hast das Recht, der Schlüssel nicht.",
    "workflows.reason.testerKeyScopeNamed":
      "Dem API-Schlüssel, mit dem dieser Testlauf gestartet wurde, fehlt das Recht „{right}“, das du selbst hast.",
    "workflows.advice.testerKeyScope":
      "Teste den Workflow hier in der App, oder starte den Testlauf mit einem Schlüssel, der dieses Recht hat.",
    "workflows.reason.testerKeyCannotCarry":
      "Kein API-Schlüssel kann das Recht erhalten, das dieser Schritt braucht. Ein Testlauf, der mit einem Schlüssel gestartet wurde, kann ihn deshalb nicht ausführen.",
    "workflows.reason.testerKeyCannotCarryNamed":
      "Kein API-Schlüssel kann das Recht „{right}“ erhalten. Ein Testlauf, der mit einem Schlüssel gestartet wurde, kann diesen Schritt deshalb nicht ausführen.",
    "workflows.advice.testerKeyCannotCarry": "Teste den Workflow hier in der App.",
    "workflows.run.testBadge": "Testlauf",
    "workflows.run.testFromApp": "Test · aus App-Entwurf „{app}“",
    "workflows.run.testLine":
      "Testlauf des Entwurfs. Er liest echte Daten als {person}; Schritte, die etwas ändern, werden simuliert, außer sie sollen einmal live laufen.",
    "workflows.run.testTitle": "Testlauf vom {date}",
    "workflows.target.label": "Ziel",
    "workflows.advice.accountInactive":
      "Ein Administrator stellt das Konto unter {place} wieder her oder schaltet es ein, oder du wählst im Workflow ein anderes aktives Konto.",
    "workflows.advice.crashed":
      "Starte ihn erneut. Bricht er wieder ab, gib die technischen Details an einen Administrator weiter.",
    "workflows.advice.dataMismatch":
      "Ein neuer Lauf endet genauso: Wer den Workflow baut, muss den Schritt ändern.",
    "workflows.advice.durationLimit":
      "Starte ihn erneut, wenn weniger zu tun ist, oder lass den Workflow in kleinere teilen.",
    "workflows.advice.usageLimit":
      "Starte ihn erneut, sobald die Grenze zurückgesetzt ist oder ein Admin für alle Arbeitsbereiche sie erhöht hat.",
    "workflows.advice.guardrail":
      "Ein Administrator kann sagen, welche Regel es war und ob sie hier gelten soll.",
    "workflows.advice.approvalExpired":
      "Starte den Workflow erneut, oder ab diesem Schritt, und sag denen Bescheid, die entscheiden.",
    "workflows.advice.nobodyToAsk":
      "Prüfe, wer zuständig ist und ob diese Person sehen darf, worum es geht. Starte den Workflow dann erneut.",
    "workflows.advice.interrupted":
      "Sieh dir an, wohin der Schritt schreibt, bevor du den Workflow erneut startest, damit nichts doppelt geschieht.",
    "workflows.advice.stillRunning":
      "Rückgängig machen musst du nichts: Die Arbeit endet von selbst. Starte den Workflow erneut, wenn sie fertig ist, oder gib dem Schritt mehr Zeit.",
    "workflows.advice.loopEntry":
      "Öffne einen fehlgeschlagenen Eintrag, um den Grund zu lesen, und starte den Workflow dann erneut.",
    "workflows.advice.missingRight":
      "Bitte einen Administrator, dem Workflow dieses Recht zu geben, und starte ihn dann erneut.",
    "workflows.advice.missingRightAdmin":
      "Gib dem Konto des Workflows unter {place} dieses Recht und starte den Workflow dann erneut.",
    "workflows.advice.missingRightAdminAccount":
      "Gib dem Konto „{account}“ unter {place} dieses Recht und starte den Workflow dann erneut.",
    "workflows.advice.connectionUseAdmin":
      "Erlaube dem Konto „{account}“ unter {place}, die Verbindung „{connection}“ zu verwenden, und starte den Workflow dann erneut.",
    "workflows.advice.needsApproval":
      "Wer den Workflow baut, muss den Schritt ändern, oder ein Administrator die Regel, die die Freigabe verlangt.",
    "workflows.advice.notExposed":
      "Ein neuer Lauf endet genauso: Wer den Workflow baut, muss den Schritt ändern.",
    "workflows.advice.notExposedWorkflow":
      "Wer die Verbindung „{connection}“ verwaltet, kann auf ihrer Seite bei dieser Operation „{surface}“ unter „{field}“ ergänzen. Starte den Workflow dann erneut.",
    "workflows.advice.notExposedOutside":
      "Wer die Verbindung „{connection}“ verwaltet, kann auf ihrer Seite bei dieser Operation „{surface}“ unter „{field}“ ergänzen. Oder starte den Workflow hier statt über einen externen Client.",
    "workflows.advice.notExposedOutsideOfStep":
      "Starte den Workflow hier statt über einen externen Client.",
    "workflows.advice.notSupported": "Wer den Workflow baut, muss den Schritt ersetzen.",
    "workflows.advice.operationMissing":
      "Wer den Workflow baut, muss den Schritt auf etwas richten, das es gibt.",
    "workflows.advice.other":
      "Starte ihn erneut. Schlägt er wieder fehl, gib die technischen Details an die Person weiter, die den Workflow baut.",
    "workflows.advice.outputInvalid":
      "Ein neuer Lauf endet genauso: Wer den Workflow baut, muss ändern, was er zurückgibt.",
    "workflows.advice.policy":
      "Ein Administrator kann es in den Richtlinien für alle Arbeitsbereiche erlauben.",
    "workflows.advice.reachPersonOnly":
      "Eine in Catalyst angemeldete Person veröffentlicht den Workflow erneut, oder lässt die Operationen, die er aufruft, auf der Seite der Verbindung für externe Clients freigeben.",
    "workflows.advice.runKeyCycle":
      "Ein neuer Lauf endet genauso: Wer den Workflow baut, muss dem gestarteten Workflow einen anderen Schlüssel geben oder verhindern, dass er in seine eigene Aufrufkette zurückruft.",
    "workflows.advice.stepLimit":
      "Lass den Workflow weniger Einträge auf einmal bearbeiten und starte ihn dann erneut.",
    "workflows.advice.tooMuchData":
      "Wer den Workflow baut, muss den Schritt weniger auf einmal bearbeiten lassen.",
    "workflows.canvas.atATime": "{count} gleichzeitig.",
    "workflows.canvas.condition": "Wenn",
    "workflows.canvas.empty": "Dieser Workflow hat noch keine Schritte.",
    "workflows.canvas.exitElse": "Sonst",
    "workflows.canvas.exitElseIf": "Sonst wenn: {name}",
    "workflows.canvas.exitThen": "Wenn ja",
    "workflows.canvas.find": "Schritt suchen",
    "workflows.canvas.joinAll": "Weiter, wenn alle fertig sind",
    "workflows.canvas.label": "Schritte von „{name}“",
    "workflows.canvas.loop": "Schleife",
    "workflows.canvas.notReached": "Nicht erreicht",
    "workflows.canvas.open": "Öffnen",
    "workflows.canvas.childHidden":
      "Startet einen Workflow, den du nicht lesen darfst. Er lässt sich von hier nicht öffnen.",
    "workflows.canvas.orByHand": "Oder wenn jemand ihn startet.",
    "workflows.canvas.parallel": "Parallel",
    "workflows.canvas.showEntries": "Einträge zeigen",
    "workflows.canvas.showFailed": "Die {count} fehlgeschlagenen zeigen",
    "workflows.canvas.stepsCount": "{done} von {total} Schritten",
    "workflows.canvas.workflow": "Workflow",
    "workflows.replay.at": "Zeitpunkt {index} von {count} · {time}",
    "workflows.replay.back": "Einen Zeitpunkt zurück",
    "workflows.replay.empty": "Noch kein Schritt dieses Laufs hat begonnen.",
    "workflows.replay.ended": "Endet: {names}",
    "workflows.replay.first": "Zum Anfang",
    "workflows.replay.forward": "Einen Zeitpunkt weiter",
    "workflows.replay.label": "Zeitverlauf des Laufs",
    "workflows.replay.open": "Zeitverlauf",
    "workflows.replay.pause": "Anhalten",
    "workflows.replay.play": "Abspielen",
    "workflows.replay.running": "{name}: seit {start}, bisher {took}",
    "workflows.replay.span": "{name}: {start} bis {end}, {took}",
    "workflows.replay.started": "Beginnt: {names}",
    "workflows.replay.whole": "Ganzer Lauf",
    "workflows.dataset.columns": "Spalten",
    "workflows.dataset.deleted": "Entfernt",
    "workflows.dataset.heading": "Datensätze",
    "workflows.dataset.kind.list": "Liste",
    "workflows.dataset.kind.number": "Zahl",
    "workflows.dataset.kind.record": "Eintrag",
    "workflows.dataset.kind.text": "Text",
    "workflows.dataset.kind.value": "Beliebiger Wert",
    "workflows.dataset.kind.wholeNumber": "Ganze Zahl",
    "workflows.dataset.kind.yesNo": "Ja oder nein",
    "workflows.dataset.size": "{rows} Zeilen, {size}",
    "workflows.dataset.unnamed": "Datensatz",
    "workflows.dataset.writing": "Wird geschrieben",
    "workflows.failed": "Der Workflow konnte nicht geladen werden.",
    "workflows.panel.atOnce": "Gleichzeitig",
    "workflows.panel.attempts": "Versuche",
    "workflows.panel.byHand": "von Hand",
    "workflows.panel.bySchedule": "nach Zeitplan",
    "workflows.panel.forEach": "Für jeden",
    "workflows.panel.asks": "Entscheidet",
    "workflows.panel.recipients": "Empfänger",
    "workflows.panel.delivered": "Zustellung",
    "workflows.panel.viaInbox": "Im Eingang",
    "workflows.panel.viaMail": "Im Eingang und per E-Mail",
    "workflows.panel.notReached": "Noch nicht erreicht.",
    "workflows.panel.nothingMore": "Der Workflow sagt nichts weiter über diesen Schritt.",
    "workflows.panel.openRun": "Seinen Lauf öffnen",
    "workflows.panel.openWorkflow": "Workflow öffnen",
    "workflows.panel.paths": "Wege",
    "workflows.panel.perEntry":
      "Dieser Schritt läuft einmal je Eintrag. Öffne die Schleife, um die Einträge zu sehen.",
    "workflows.panel.readsFrom": "Liest aus",
    "workflows.panel.receives": "Bekommt",
    "workflows.panel.reserved":
      "Diese Art von Schritt wird hier angezeigt und lässt sich noch nicht ausführen.",
    "workflows.panel.run": "Dieser Lauf",
    "workflows.panel.started": "Begonnen",
    "workflows.panel.startedBy": "Start",
    "workflows.panel.state": "Stand",
    "workflows.panel.tabs": "Ansichten des Schritts",
    "workflows.panel.passesOn": "Gibt weiter",
    "workflows.panel.passesOnTo": "{count} an „{step}“",
    "workflows.panel.took": "Dauer",
    "workflows.panel.what": "Was er tut",
    "workflows.panel.settings": "Einstellungen",
    "workflows.panel.worksOn": "Arbeitet mit",
    "workflows.panel.childHidden": "Ein Workflow, den du nicht lesen darfst",
    "workflows.panel.writesTo": "Schreibt in",
    "workflows.reason.accountInactive":
      "Das Konto, mit dem der Workflow arbeitet, gibt es nicht mehr oder es ist abgeschaltet.",
    "workflows.reason.crashed": "Der Schritt ist mehrmals hintereinander abgebrochen.",
    "workflows.reason.dataMismatch":
      "Der Schritt hat von den Schritten davor nicht die Daten bekommen, die er braucht.",
    "workflows.reason.durationLimit":
      "Der Lauf hat länger gedauert, als ein Lauf darf, und wurde gestoppt.",
    "workflows.reason.usageLimit": "Eine Nutzungsgrenze hat den Lauf gestoppt.",
    "workflows.reason.guardrail":
      "Eine Schutzregel für alle Arbeitsbereiche hat diesen Schritt gestoppt.",
    "workflows.reason.interrupted":
      "Der Lauf wurde unterbrochen, während dieser Schritt Daten änderte. Die Änderung kann geschehen sein oder nicht, und der Schritt wurde nicht wiederholt.",
    "workflows.reason.stillRunning":
      "Der Schritt hat nach seiner Zeitgrenze aufgehört zu warten. Die Arbeit, die er gestartet hat, läuft von selbst weiter.",
    "workflows.reason.stillRunningNamed":
      "Der Schritt hat nach seiner Zeitgrenze aufgehört zu warten: {sentence}",
    "workflows.reason.loopEntry": "Bei einem der Einträge ist ein Schritt fehlgeschlagen.",
    "workflows.reason.missingRight": "Der Workflow darf das nicht: Ihm fehlt ein Recht.",
    "workflows.reason.missingRightNamed":
      "Der Workflow darf das nicht: Seinem Konto fehlt das Recht „{right}“.",
    "workflows.reason.missingRightAccount":
      "Der Workflow darf das nicht: Seinem Konto „{account}“ fehlt das Recht „{right}“.",
    "workflows.reason.connectionUse":
      "Der Workflow darf das nicht: Sein Konto darf die Verbindung „{connection}“ nicht verwenden.",
    "workflows.reason.connectionUseNamed":
      "Der Workflow darf das nicht: Sein Konto „{account}“ darf die Verbindung „{connection}“ nicht verwenden.",
    "workflows.reason.connectionUseOfStep":
      "Der Workflow darf das nicht: Sein Konto darf die Verbindung nicht verwenden, die einer seiner Schritte aufruft.",
    "workflows.reason.connectionUseOfStepNamed":
      "Der Workflow darf das nicht: Sein Konto „{account}“ darf die Verbindung nicht verwenden, die einer seiner Schritte aufruft.",
    "workflows.reason.approvalExpired": "Innerhalb von 7 Tagen hat niemand entschieden.",
    "workflows.reason.nobodyToAsk":
      "Es war niemand da, den der Schritt fragen oder benachrichtigen konnte: Die genannte Person ist nicht aktiv oder darf nicht sehen, worum es geht.",
    "workflows.reason.needsApproval":
      "Dieser Schritt würde auf eine Freigabe warten, und das kann ein Lauf nicht.",
    "workflows.reason.notExposed":
      "Was dieser Schritt aufruft, ist für diesen Lauf nicht freigegeben.",
    "workflows.reason.notExposedWorkflow":
      "Die Verbindung „{connection}“ lässt Workflows diese Operation nicht aufrufen.",
    "workflows.reason.notExposedWorkflowOfStep":
      "Was dieser Schritt aufruft, ist nicht für Workflows freigegeben.",
    "workflows.reason.notExposedOutside":
      "Ein externer Client hat diesen Lauf gestartet, und die Verbindung „{connection}“ lässt externe Clients diese Operation nicht aufrufen.",
    "workflows.reason.notExposedOutsideOfStep":
      "Ein externer Client hat diesen Lauf gestartet, und dieser Schritt liest Daten, die nicht für externe Clients freigegeben sind.",
    "workflows.reason.notSupported": "Diese Art von Schritt lässt sich hier noch nicht ausführen.",
    "workflows.reason.operationMissing": "Was dieser Schritt nutzt, gibt es hier nicht mehr.",
    "workflows.reason.other": "Der Schritt ist fehlgeschlagen.",
    "workflows.reason.outputInvalid": "Das Ergebnis hat nicht die Form, die der Workflow zusagt.",
    "workflows.reason.policy":
      "Die Richtlinien für alle Arbeitsbereiche erlauben diesen Schritt in einem Workflow nicht.",
    "workflows.reason.reachPersonOnly":
      "Der Workflow wurde mit einem API-Schlüssel oder einem technischen Konto veröffentlicht, und er, der Workflow, der ihn startet, oder ein früherer Lauf, dessen Daten er übernimmt, liest Daten, die nicht für externe Clients freigegeben sind.",
    "workflows.reason.runKeyCycle":
      "Den Schlüssel für den Workflow, den dieser Schritt startet, hält ein Lauf in seiner eigenen Aufrufkette.",
    "workflows.reason.runKeyCycleNamed":
      "Den Schlüssel für den Workflow „{workflow}“ hält ein Lauf in seiner eigenen Aufrufkette.",
    "workflows.reason.stepLimit":
      "Der Lauf hat mehr Schritte gebraucht, als ein Lauf darf, und wurde gestoppt.",
    "workflows.reason.tooMuchData": "Der Schritt hatte mehr Daten, als ein Lauf tragen darf.",
    "workflows.run.atStep": "bei „{step}“",
    "workflows.run.cancelled": "Abgebrochen",
    "workflows.run.earlierRevision":
      "Dieser Lauf begann mit einer früheren Fassung des Workflows. Gezeigt sind die heutigen Schritte.",
    "workflows.run.cancelledLine": "Um {time} abgebrochen. Was vorher geschrieben wurde, bleibt.",
    "workflows.run.continued": "Fortgesetzt",
    "workflows.run.count": "{done} von {total}",
    "workflows.recipients.otherPeople": "{count} weitere Personen",
    "workflows.recipients.otherPeopleOne": "{count} weitere Person",
    "workflows.recipients.otherWorkspaces": "{count} weitere Arbeitsbereiche",
    "workflows.recipients.otherWorkspacesOne": "{count} weiterer Arbeitsbereich",
    "workflows.recipients.people": "{count} Personen",
    "workflows.recipients.peopleOne": "{count} Person",
    "workflows.recipients.workspaces": "{count} Arbeitsbereiche",
    "workflows.recipients.workspacesOne": "{count} Arbeitsbereich",
    "workflows.run.countDone": "{count} fertig",
    "workflows.run.countFailed": "{count} fehlgeschlagen",
    "workflows.run.countLeft": "{count} offen",
    "workflows.run.countRunning": "{count} laufen",
    "workflows.run.done": "Fertig",
    "workflows.run.doneWithFailures": "Fertig mit Fehlern",
    "workflows.run.entries": "Einträge",
    "workflows.run.entriesFailed": "Die Einträge konnten nicht geladen werden.",
    "workflows.run.entry": "Eintrag {number}",
    "workflows.run.failed": "Fehlgeschlagen",
    "workflows.run.failedChildRunsOne": "{count} von {total} Unterläufen ist fehlgeschlagen.",
    "workflows.run.failedChildRunsMany": "{count} von {total} Unterläufen sind fehlgeschlagen.",
    "workflows.run.failedEntriesOne": "{count} von {total} Einträgen ist fehlgeschlagen.",
    "workflows.run.failedEntriesMany": "{count} von {total} Einträgen sind fehlgeschlagen.",
    "workflows.run.failedDescendantRunsOne": "{count} Unterlauf weiter unten hat Fehler.",
    "workflows.run.failedDescendantRunsMany": "{count} Unterläufe weiter unten haben Fehler.",
    "workflows.run.failedItemsOne": "{count} Eintrag ist fehlgeschlagen.",
    "workflows.run.failedItemsMany": "{count} Einträge sind fehlgeschlagen.",
    "workflows.run.failedToLoad": "Der Lauf konnte nicht geladen werden.",
    "workflows.run.filter": "Angezeigte Einträge",
    "workflows.run.filterAll": "Alle",
    "workflows.run.filterFailed": "Fehlgeschlagen",
    "workflows.run.filterRunning": "Laufen",
    "workflows.run.limitReached": "Gestoppt: Limit erreicht",
    "workflows.run.missing": "Unter dieser Adresse gibt es keinen Lauf.",
    "workflows.run.noEntries": "Hier gibt es keine Einträge.",
    "workflows.run.output": "Was er geliefert hat",
    "workflows.run.outputText": "Die Ausgabe als Text",
    "workflows.run.queued": "Wartet auf Start",
    "workflows.run.queuedLine": "Wartet auf den Start. Er beginnt von selbst.",
    "workflows.run.rowsAll": "{shown} Zeilen.",
    "workflows.run.rowsFirst": "Die ersten {shown} Zeilen. Der Lauf bewahrt die ganze Ausgabe auf.",
    "workflows.run.rowsOf": "{shown} von {total} Zeilen gezeigt.",
    "workflows.run.running": "Läuft",
    "workflows.run.shortened": "Gekürzt. Der Lauf bewahrt die ganze Ausgabe auf.",
    "workflows.run.showFailedChildRuns": "Fehlgeschlagene Unterläufe zeigen",
    "workflows.run.showFailedEntries": "Fehlgeschlagene Einträge zeigen",
    "workflows.run.soFar": "bisher {duration}",
    "workflows.run.stale":
      "Die Seite hat seit {seconds} s keine Aktualisierung erhalten. Neuer Versuch.",
    "workflows.run.startStepPerson": "Von {person} gestartet",
    "workflows.run.startStepSchedule": "Vom Zeitplan gestartet",
    "workflows.run.stepsFailedToLoad": "Die Schritte konnten nicht geladen werden.",
    "workflows.run.stopping": "Wird abgebrochen",
    "workflows.run.stoppingLine":
      "Wird abgebrochen. Der Aufruf, der gerade läuft, wird nicht unterbrochen: Der Lauf stoppt, wenn er beendet ist.",
    "workflows.run.thisRun": "Dieser Lauf",
    "workflows.run.title": "Lauf vom {date}",
    "workflows.run.unavailable": "Dieser Lauf ist für dich nicht verfügbar.",
    "workflows.run.waiting": "Wartet",
    "workflows.run.waitingLine":
      "Wartet auf eine Freigabe. Wer gefragt ist, entscheidet in seiner Inbox.",
    "workflows.approval.holders": "Alle mit dem Recht „{right}“",
    "workflows.approval.waitingFor": "Wartet seit {time} auf {person}",
    "workflows.approval.waitingForHolders":
      "Wartet seit {time} auf eine Person mit dem Recht „{right}“",
    "workflows.approval.waitingSince": "Wartet seit {time} auf eine Entscheidung",
    "workflows.approval.where": "Entschieden wird im Eingang.",
    "workflows.schedule.custom": "Nach Zeitplan",
    "workflows.schedule.daily": "Jeden Tag, {time}",
    "workflows.schedule.manualOnly": "Startet nur von Hand",
    "workflows.schedule.monthly": "Jeden Monat am {day}, {time}",
    "workflows.schedule.weekly": "Jeden {weekday}, {time}",
    "workflows.schedule.yearly": "Jedes Jahr am {date}, {time}",
    "workflows.schedule.zone": "{schedule} ({zone})",
    "workflows.schedule.zoneDefault": "{schedule} (UTC, die Standardzeitzone)",
    "workflows.when.daily": "Läuft jeden Tag um {time}",
    "workflows.when.hourly": "Läuft jede Stunde zur vollen Stunde",
    "workflows.when.hourlyPast": "Läuft jede Stunde, {minute} Minuten nach der vollen Stunde",
    "workflows.when.monthly": "Läuft jeden Monat am {day} um {time}",
    "workflows.when.weekdays": "Läuft montags bis freitags um {time}",
    "workflows.when.weekly": "Läuft jeden {weekday} um {time}",
    "workflows.when.yearly": "Läuft jedes Jahr am {date} um {time}",
    "workflows.showMore": "Mehr anzeigen",
    "workflows.step.agent": "KI-Agent",
    "workflows.step.approval": "Wartet auf Freigabe",
    "workflows.step.changing": "Ändert Daten",
    "workflows.step.code": "Skript",
    "workflows.step.fallbackApproval":
      "Fragt im Eingang nach einer Entscheidung und wartet darauf.",
    "workflows.step.fallbackAgent": "Ein KI-Modell bearbeitet, was es bekommt.",
    "workflows.step.fallbackCode": "Berechnet sein Ergebnis aus dem, was es bekommt.",
    "workflows.step.fallbackInbox": "Legt eine Nachricht in den Eingang.",
    "workflows.step.fallbackMail": "Sendet eine E-Mail.",
    "workflows.step.fallbackOutput": "Was der Lauf zurückgibt.",
    "workflows.step.fallbackWorkflow":
      "Startet einen anderen Workflow und wartet auf sein Ergebnis.",
    "workflows.step.loop": "Je {item}",
    "workflows.step.notify": "Sendet eine Nachricht",
    "workflows.step.operation": "Schritt",
    "workflows.step.output": "Ergebnis",
    "workflows.step.reading": "Liest Daten",
    "workflows.step.sourceEntry": "den aktuellen Eintrag",
    "workflows.step.sourceInput": "die Eingaben des Laufs",
    "workflows.step.sourceResult": "das Ergebnis von „{step}“",
    "workflows.step.trigger": "Startet",
    "workflows.technicalDetails": "Technische Details",
    "workflows.title": "Workflows",
    "workflows.mail.eyebrow": "E-Mail senden",
    "workflows.mail.fieldFrom": "{field} aus „{step}“",
    "workflows.mail.fieldOfStart": "{field} aus dem Start",
    "workflows.mail.fieldOfEntry": "{field} aus {item}",
    "workflows.mail.toOne": "An {first}",
    "workflows.mail.toMore": "An {first} und {count} weitere",
    "workflows.mail.nobody": "niemanden",
    "workflows.mail.systemSender": "Standardabsender",
    "workflows.mail.systemSenderLabel": "Standardabsender",
    "workflows.mail.sentence": "Sendet „{subject}“ an {to} als {sender}.",
    "workflows.mail.sentenceNoSubject": "Sendet eine E-Mail an {to} als {sender}.",
    "workflows.mail.simulated": "Simuliert",
    "workflows.mail.sentTo": "An {count} gesendet",
    "workflows.mail.sentToAt": "Um {time} an {count} gesendet",
    "workflows.mail.sentTest": "Als Test an die testende Person gesendet",
    "workflows.mail.sentTestAt": "Um {time} als Test an die testende Person gesendet",
    "workflows.mail.preview": "Die E-Mail",
    "workflows.mail.replyTo": "Antworten an",
    "workflows.mail.language": "Sprache",
    "workflows.mail.languageEn": "Englisch",
    "workflows.mail.languageDe": "Deutsch",
    "workflows.mail.outside": "Außerhalb aller Arbeitsbereiche",
    "workflows.mail.maySendTo": "Darf senden an {domains}",
    "workflows.mail.maySendAnywhere": "Darf an jede Adresse senden",
    "workflows.mail.onlyInstance": "Nur an Personen mit einem Konto hier",
    "workflows.mail.draftNote":
      "Wird in einem Testlauf simuliert; „Einmal live ausführen“ sendet sie nur an die testende Person.",
    "workflows.mail.shortened":
      "Gekürzt: Der Lauf behält von dieser E-Mail nur den Anfang zum Anzeigen.",
    "workflows.mail.noContent":
      "Was dieser Lauf gesendet hat, sehen nur Personen, die die Daten des Laufs lesen dürfen.",
    "workflows.mail.operation": "Operation",
    "workflows.mail.recipientIds": "Empfänger-IDs",
    "workflows.mail.stepId": "Schritt-ID",
    "workflows.mail.unnamed": "Jemand, den du nicht sehen kannst",
    "workflows.place.accounts": "Einstellungen › API-Zugang",
    "workflows.place.exposure": "Aufrufbar durch",
    "workflows.place.exposureOutside": "Externe Clients",
    "workflows.place.exposureWorkflow": "Workflows",
    "workflows.deletedAccount": "Gelöschtes Konto",
    "workflows.run.stepsHidden":
      "Die Schritte dieses Laufs werden nicht angezeigt, weil du seinen Workflow nicht öffnen darfst."
  }
});

export type WorkflowMessageKey = keyof (typeof workflowMessages)["en"];
