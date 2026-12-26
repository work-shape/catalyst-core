import { z } from "zod";
import {
  AppError,
  inboxItemPath,
  isJsonObject,
  unknownToJsonValue,
  type AgentSkillChangesPolicy,
  type ApprovalRequestCreator,
  type ConfigAssetSource,
  type ConversationId,
  type SkillConfig
} from "@work-shape/catalyst-core";
import {
  applySkillChange,
  assertSkillChangeScope,
  createSkillChangePreview,
  guardrailFieldOf,
  guardrailStringsOf,
  skillChangeOperationsSchema,
  skillNameSchema
} from "@work-shape/catalyst-config-schema";
import {
  defineTool,
  toolFailed,
  toolSuccess,
  type AnyToolDefinition
} from "@work-shape/catalyst-tool-sdk";
import { createSkillSourceVersion } from "./skill-source-version";

export const proposeSkillChangeInputSchema = z
  .object({
    skillName: skillNameSchema,
    summary: z
      .string()
      .trim()
      .min(1)
      .describe("One sentence in the user's language explaining the proposed change."),
    operations: skillChangeOperationsSchema
  })
  .strict();

export function createProposeSkillChangeTool(options: {
  assetSource: ConfigAssetSource;
  policy: AgentSkillChangesPolicy;
  creator: ApprovalRequestCreator;
  /**
   * Whether the run's conversation is marked: it read what only its person may read, such as
   * mail anyone could send (MBX). A change filed there carries the flag `markedConversation`
   * and nothing of what was read. Without it no request carries the flag.
   */
  markedConversation?(conversationId: ConversationId): Promise<boolean>;
}): AnyToolDefinition {
  return defineTool({
    name: "propose_skill_change",
    title: { en: "Propose skill change", de: "Änderung an einem Skill vorschlagen" },
    summary: {
      en: "Suggests a change to a skill, which applies once a person approves it.",
      de: "Schlägt eine Änderung an einem Skill vor, die erst gilt, wenn eine Person sie freigibt."
    },
    group: "skills",
    icon: "skill",
    effect: "changing",
    description:
      "Propose one small, exact skill change per call, to one of this agent's own skills or as a new skill. Read the skill with read_skill first; any other skill is read with platform.assets.get, where this agent holds it, and cannot be changed by a proposal. A new skill is one create_skill operation, optionally followed by create_resource operations for its supporting files, for example references/checklist.md. Never include personal or customer-specific data: skills are shared by all users. A skill holds instructions, small fixed reference files and offline calculators (2 MiB a file, 8 MiB and 500 files a skill; scripts run with no network and no secrets): a large or changing corpus belongs in a Knowledge Base, shared records in a Data Store, and anything with a credential in a Connection, never in a skill or its script. Tell the user in your reply what would change and that it is not active until accepted: where the answer's 'acceptedBy' is 'requester', the user accepts it on the card in this chat and it is live at once; otherwise a person who may approve it decides. The answer's 'href' is the path of the request in the Inbox: link it as [the request](href) when the person must act there, and never build a path yourself.",
    permission: { mode: "allow" },
    inputSchema: proposeSkillChangeInputSchema,
    // A new skill goes to the workspace of the agent that proposes it.
    touches: ({ skillName, operations }, { agentName }) => {
      const creates = operations.some(({ type }) => type === "create_skill");
      const name = creates ? agentName : skillName;
      return { resource: { kind: creates ? "agent" : "skill", id: name, name } };
    },
    // The guardrails on asset writes answer the skill as the change would write it, as they
    // answer a person's push: an approval later applies what they read here.
    beforeEvents: (input) => [
      {
        name: "asset.before_write",
        subject: { kind: "skill", name: input.skillName },
        checkable: async () => {
          // The skill whole: the snapshot leaves its resources out, and the guardrails read them.
          const current = await options.assetSource.getSkill(input.skillName);
          let skill: SkillConfig;
          try {
            skill = applySkillChange(current, input.operations);
          } catch {
            // The call refuses a change that does not apply; there is nothing to check.
            return { name: input.skillName };
          }
          return { name: skill.name, content: guardrailFieldOf(guardrailStringsOf(skill)) };
        }
      }
    ],
    async execute(input, context) {
      const run = context.toolRequest;
      if (!run) {
        return toolFailed("handler_failed", "propose_skill_change requires an active agent run");
      }
      try {
        const parsed = proposeSkillChangeInputSchema.parse(input);
        const snapshot = await options.assetSource.getSnapshot();
        const agent = snapshot.agents.find((candidate) => candidate.name === run.agentName);
        assertSkillChangeScope({
          policy: options.policy,
          agent,
          skillName: parsed.skillName,
          operations: parsed.operations
        });
        // Whole, with its resources: the change and its base version are made from them.
        const skill = await options.assetSource.getSkill(parsed.skillName);
        if (skill?.origin === "release") {
          // A release writes it and nothing else: an approval could never apply the change.
          throw new AppError(
            "FORBIDDEN",
            `The skill '${parsed.skillName}' ships with the release and cannot be changed on this instance. A person can copy it to a skill of the instance's own in Studio and change the copy`
          );
        }
        const preview = createSkillChangePreview(skill, parsed.operations);
        const marked = (await options.markedConversation?.(run.conversationId)) ?? false;
        const payload = unknownToJsonValue({
          agentName: run.agentName,
          skillName: parsed.skillName,
          operations: parsed.operations,
          baseSourceVersion: skill ? createSkillSourceVersion(skill) : null,
          preview,
          // A flag and no content: the approver reads the change as written in answer to
          // outside text, such as a mail.
          ...(marked ? { markedConversation: true } : {})
        });
        if (!isJsonObject(payload)) {
          throw new AppError("VALIDATION_FAILED", "Invalid skill change payload");
        }
        const request = await options.creator.createRequest(context.user, context, {
          kind: "skill_change",
          summary: parsed.summary,
          payload,
          origin: {
            agentName: run.agentName,
            conversationId: run.conversationId,
            agentRunId: run.agentRunId,
            toolCallId: run.toolCallId
          }
        });
        return toolSuccess(
          {
            requestId: request.id,
            status: "pending",
            // Who may make the skill live accepts their own agent's change (SKILL-ACCEPT-1, 2026-11-16).
            acceptedBy: request.requesterDecides ? "requester" : "approver",
            message: request.requesterDecides
              ? "The skill change is NOT active yet. The user may accept it on the card in this chat; it is live as soon as they do."
              : "The skill change is NOT active until a person who may approve it accepts it.",
            href: inboxItemPath(request.id)
          },
          {
            display: {
              kind: "catalyst.approval_request",
              version: 1,
              mode: "inline",
              data: { requestId: request.id, kind: "skill_change" }
            },
            auditSummary: {
              action: "propose_skill_change",
              subject: parsed.skillName,
              metadata: { skillName: parsed.skillName, requestId: request.id }
            }
          }
        );
      } catch (error) {
        if (error instanceof AppError) {
          return toolFailed(
            error.code === "FORBIDDEN" ? "not_allowed" : "validation_failed",
            error.message
          );
        }
        if (error instanceof z.ZodError) {
          return toolFailed(
            "validation_failed",
            error.issues.map((issue) => issue.message).join("; ")
          );
        }
        throw error;
      }
    }
  });
}
