---
title: Apps for people
description: Ask an agent for an App, keep it as a draft, try its actions safely, run one live once, and publish it for your workspace.
---

An App is a small tool with its own screens, such as a form for new clients or a list of open offers. You get one by asking an agent in a chat. It can show data and, through its actions, read from or write to a connected system, a Data Store or a Workflow.

The German interface shows the labels in quotes. [Build an App](/apps/build/) is the technical guide the agent follows.

## Ask for it in a chat

Describe what you need: who uses it, what it shows, what it should let people do. For example: "Build an app where I can enter a new client and see the last ten."

The agent builds it and shows it beside the chat. **Preview** ("Vorschau") shows it working; **Files** ("Dateien") shows what it is made of. Keep asking for changes in the chat; each one the agent opens is the preview's newest revision.

The preview belongs to its conversation. It cannot change anything in other systems. To keep it, save it as an App.

When you have no App yet, the **Apps** page offers **Build one with the agent** ("Eine mit dem Agenten bauen") and two examples. Each opens the agent with your request already started.

## Keep it as an App

An App the agent builds as an App's folder is saved as an App as soon as the agent opens it, without asking you. A single HTML page stays a preview until you tell the agent "keep this as an app". Either way the agent saves under the name it was given and asks you nothing.

The App is yours at once: it is in your **Apps** list and opens at its **draft**, with live data. Builders of the workspace see the draft too; nobody else sees it until you share it by publishing.

You can also save it yourself:

1. In the preview's header, click **Save as app** ("Als App speichern").
2. Check the **Name**. It is filled in with the name the App's folder gives itself, its `app.yaml` name or its HTML title, or else the folder's name. The App's address is made from the name, as when the agent saves it, and does not change later.
3. Click **Save** ("Speichern").

After that, each change the agent makes in the chat goes into the App's draft as soon as the agent opens it: you click nothing. The preview's header says what you look at: "Preview · not saved yet" ("Vorschau · noch nicht gespeichert") before the first save, "Saved in the draft of …" ("Im Entwurf von „…" gespeichert") once the draft is what the preview shows, and otherwise that it is a preview of the App, whose Data Stores and Workflows run only in the App itself. **Open app** ("App öffnen") takes you to the App's draft with the chat beside it. When the agent's save did not reach the draft, for example because someone changed the draft elsewhere, **Save to draft** ("Im Entwurf speichern") in the preview's header puts what the preview shows now into the draft (**Replace draft**, "Entwurf ersetzen", where the draft changed). Saving publishes nothing: others see the change once you publish.

## Change an existing App from a new chat

On the App's page, choose **Chat**. If you may edit the App, a chat of your own opens beside the App's draft, with the Workshaper and the App as its subject: say what should change. The Workshaper loads the current draft with all its files when it changes the App. If the chat beside the page is already about this App, Chat brings it back, and **New chat** in its head starts another. If you may only use the App, Chat opens your last chat. You can also start any chat of your own and ask the Workshaper to change the App; it then loads the draft itself. Either way each change goes into the draft as soon as the agent opens it. The conversation that built the App can be deleted; the App keeps its own files.

Nobody locks the App while editing. If somebody saves a newer draft from another chat before your agent's change reaches it, your agent's save is refused and names who saved and when. The agent reloads the current draft and applies your change again. The newer draft stays intact until that succeeds. You need the right to edit the App and a conversation of your own.

## Try it safely

Open **Apps** in the main rail and the App, then **Edit** ("Bearbeiten"). The draft opens on its **Preview**. **Technical details** ("Technische Details") beside it shows two more tabs, **Files** and **Actions** ("Aktionen"); your browser keeps them open until you fold them again.

In a draft, nothing changes for real:

- An action that only reads gets real data.
- An action that would change something is **simulated**. It answers with what it would have done and changes nothing. In the **Test** dialog the result says **Not carried out in the draft** ("Im Entwurf nicht ausgeführt").

On the **Actions** tab, **Test** ("Testen") calls one action with input you give.

## Run one action live once

To check that a changing action really works before you publish:

1. On the **Actions** tab, find the action and click **Run live once** ("Einmal live ausführen"). The button shows on actions that change something and are allowed to run without someone else's approval.
2. It now says **Your next call runs live.** ("Dein nächster Aufruf läuft live.")
3. Use the action once, in the preview or with **Test**. That one call is carried out for real, under the instance's usual rules. The next one is simulated again.

The switch is yours alone: it does not affect anyone else trying the draft. Saving or discarding the draft clears it. A call that would need someone else's approval is refused here, because a draft cannot wait for one.

## Publish it

1. On the draft, click **Publish** ("Veröffentlichen").
2. The dialog names the workspace that gets it, such as "Everyone in Sales gets revision 3 when they open the app.", and lists the Connections it uses and the outside hosts it calls.
3. Click **Publish** ("Veröffentlichen") in the dialog.

Now everyone in the workspace finds it on the **Apps** page, and up to five published Apps appear under **Apps** in the main rail. In a published App, every action runs for real, with the rights of the person using it. An action that starts a Workflow is the exception: the Workflow runs with its own account.

An agent never publishes. A person decides.

Later changes go to the draft again. The App shows **Draft: changed** ("Entwurf: geändert") until you publish them. **Discard** ("Verwerfen") throws the draft away. **History** ("Verlauf") under **More actions** ("Weitere Aktionen") lists every version, each publish of the App, with the draft saves made after it folded under it.

## Who may do what

- Everyone in the workspace can open a published App.
- Saving an App, editing the draft, **Run live once** and publishing are rights of the administrator role. They cannot be given to one person. If you do not see **Save as app** or **Publish**, ask an administrator.
- An action reaches only what the person using the App may reach. The App's screens never hold a key: they call actions by name, and the instance makes the call.
