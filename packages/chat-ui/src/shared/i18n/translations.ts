import { access } from "./access";
import { accessAgent } from "./access-agent";
import { accessApp } from "./access-app";
import { accessConnection } from "./access-connection";
import { accessDataStore } from "./access-data-store";
import { accessFeedback } from "./access-feedback";
import { accessGuardrail } from "./access-guardrail";
import { accessJobs } from "./access-jobs";
import { accessKnowledgeBase } from "./access-knowledge-base";
import { accessMailSender } from "./access-mail-sender";
import { accessRoles } from "./access-roles";
import { accessServicePrincipals } from "./access-service-principals";
import { accessSkill } from "./access-skill";
import { accessSystem } from "./access-system";
import { accessTool } from "./access-tool";
import { accessUsage } from "./access-usage";
import { accessUsers } from "./access-users";
import { accessWorkflow } from "./access-workflow";
import { accessWorkspace } from "./access-workspace";
import { administration } from "./administration";
import { agentDraft } from "./agent-draft";
import { agents } from "./agents";
import { apiAccess } from "./api-access";
import { approvals } from "./approvals";
import { apps } from "./apps";
import { assistant } from "./assistant";
import { audit } from "./audit";
import { build } from "./build";
import { capabilities } from "./capabilities";
import { chatInputGuardrails } from "./chat-input-guardrails";
import { chatShare } from "./chat-share";
import { collaborationWorkspace } from "./collaboration-workspace";
import { common } from "./common";
import { configAssets } from "./config-assets";
import { confirmations } from "./confirmations";
import { connectionCatalogue } from "./connection-catalogue";
import { connectionCreate } from "./connection-create";
import { connectionFolders } from "./connection-folders";
import { connectionGive } from "./connection-give";
import { connectionPage } from "./connection-page";
import { connectionSignIn } from "./connection-sign-in";
import { connectionTyped } from "./connection-typed";
import { connections } from "./connections";
import { conversation } from "./conversation";
import { dataStores } from "./data-stores";
import { dock } from "./dock";
import { executionProfiles } from "./execution-profiles";
import { feedback } from "./feedback";
import { files } from "./files";
import { guardrailAnswers } from "./guardrail-answers";
import { guardrails } from "./guardrails";
import { inbox } from "./inbox";
import { knowledge } from "./knowledge";
import { knowledgeSources } from "./knowledge-sources";
import { localAgent } from "./local-agent";
import { mailboxOperations } from "./mailbox-operations";
import { navigation } from "./navigation";
import { operations } from "./operations";
import { ownMailbox } from "./own-mailbox";
import { ownServers } from "./own-servers";
import { pages } from "./pages";
import { personalApiKeys } from "./personal-api-keys";
import { personalConnections } from "./personal-connections";
import { platformReport } from "./platform-report";
import { policies } from "./policies";
import { projectFiles } from "./project-files";
import { projectInstructions } from "./project-instructions";
import { projectKnowledge } from "./project-knowledge";
import { projectSettings } from "./project-settings";
import { projectSetup } from "./project-setup";
import { projects } from "./projects";
import { publishNarrative } from "./publish-narrative";
import { questions } from "./questions";
import { refusals } from "./refusal-texts";
import { rights } from "./rights";
import { scheduled } from "./scheduled";
import { settings } from "./settings";
import { share } from "./share";
import { signIn } from "./sign-in";
import { skillFiles } from "./skill-files";
import { skillImport } from "./skill-import";
import { skillMyChats } from "./skill-my-chats";
import { subagents } from "./subagents";
import { toolAssets } from "./tool-assets";
import { tools } from "./tools";
import { combineTranslations } from "./translation-area";
import { twoFactor } from "./two-factor";
import { usageLimits } from "./usage-limits";
import { usageReports } from "./usage-reports";
import { workflowDraft } from "./workflow-draft";
import { workflowRights } from "./workflow-rights";
import { workflows } from "./workflows";
import { workspace } from "./workspace";
import { workspaceBundles } from "./workspace-bundles";
import { workflowMessages } from "@work-shape/catalyst-workflow-ui/internal";

/**
 * Every message of the interface by locale. Each area file owns its keys, and this list is
 * the only way into the dictionary.
 */
export const translations = combineTranslations(access)
  .and(accessAgent)
  .and(accessApp)
  .and(accessConnection)
  .and(accessDataStore)
  .and(accessFeedback)
  .and(accessGuardrail)
  .and(accessJobs)
  .and(accessKnowledgeBase)
  .and(accessMailSender)
  .and(accessRoles)
  .and(accessServicePrincipals)
  .and(accessSkill)
  .and(accessSystem)
  .and(accessTool)
  .and(accessUsage)
  .and(accessUsers)
  .and(accessWorkflow)
  .and(accessWorkspace)
  .and(administration)
  .and(agentDraft)
  .and(agents)
  .and(apiAccess)
  .and(approvals)
  .and(apps)
  .and(assistant)
  .and(audit)
  .and(build)
  .and(capabilities)
  .and(chatInputGuardrails)
  .and(chatShare)
  .and(collaborationWorkspace)
  .and(common)
  .and(configAssets)
  .and(confirmations)
  .and(connectionCatalogue)
  .and(connectionCreate)
  .and(connectionGive)
  .and(connectionFolders)
  .and(connectionPage)
  .and(connections)
  .and(connectionSignIn)
  .and(connectionTyped)
  .and(conversation)
  .and(dataStores)
  .and(dock)
  .and(executionProfiles)
  .and(feedback)
  .and(files)
  .and(guardrailAnswers)
  .and(guardrails)
  .and(inbox)
  .and(knowledge)
  .and(knowledgeSources)
  .and(localAgent)
  .and(mailboxOperations)
  .and(navigation)
  .and(operations)
  .and(ownMailbox)
  .and(ownServers)
  .and(pages)
  .and(personalApiKeys)
  .and(personalConnections)
  .and(platformReport)
  .and(policies)
  .and(projectFiles)
  .and(projectInstructions)
  .and(projectKnowledge)
  .and(projects)
  .and(projectSettings)
  .and(projectSetup)
  .and(publishNarrative)
  .and(questions)
  .and(refusals)
  .and(rights)
  .and(scheduled)
  .and(settings)
  .and(share)
  .and(signIn)
  .and(skillFiles)
  .and(skillImport)
  .and(skillMyChats)
  .and(subagents)
  .and(toolAssets)
  .and(tools)
  .and(twoFactor)
  .and(usageLimits)
  .and(usageReports)
  .and(workflowDraft)
  .and(workflowRights)
  .and(workflows)
  .and(workflowMessages)
  .and(workspace)
  .and(workspaceBundles).messages;

export type TranslationKey = keyof (typeof translations)["en"];
