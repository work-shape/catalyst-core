import type { StepReference } from "./module";

/** What the authoring skill says of an `approval` step. */
export const approvalReference = {
  does: "Asks a person and waits for their decision in the Inbox, for up to 7 days; the run holds no slot and spends no run time meanwhile. Its output is { decision: approved | rejected, decidedBy: user id, decidedAt, comment }. A rejection does not fail the step: put a `condition` on `decision` after it, with what follows an approval under then and the rejection path under else. A save refuses an approval whose decision nothing reads. Without a decision in 7 days the run fails at the step (approval_expired). In a test run the person testing is asked, whoever `to` names.",
  fields: {
    to: "Who decides, one of: { user: { value: user id } } or { user: { ref: { step, path } } } for one person, such as the one responsible for a record; { right: workflow.use } for whoever holds that right on this Workflow (workflow.approve asks the administrators); { right: data_store.records, on: contacts } for a right on another asset by its name; { right: name, module: name } for a right a business module declares. Only they see the item. A right does not consider which rows of a Data Store its holders may read. Whoever starts the run may decide it too if they hold the right or can write the field a ref reads: where two people must be involved, name a fixed person. For 'me', use platform.context caller.id.",
    text: "What they are asked: a mapping { value: text }, { ref: { step, path } } or { text: [parts] }. One paragraph of at most 1000 characters.",
    input:
      "Optional: what they need to decide, by names a person reads, each { value } or { ref: { step, path } }. The Inbox item shows every field.",
    about:
      "With to.user only, and required where the user comes from an earlier step: what the decision is about, { module, type, id: { ref } } for a record of a business module, or { dataStore: name, scope: { dimension: { ref } } } for a Data Store and the scope value the row lies in. A person who may not see it is not asked, and the step fails without naming them; one who loses sight of it later loses the item."
  }
} satisfies StepReference<"approval">;
