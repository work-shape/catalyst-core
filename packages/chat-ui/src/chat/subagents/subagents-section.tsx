import type { SubagentSummary } from "@work-shape/catalyst-api-client";
import { Disclosure, DisclosureContent, DisclosureTrigger, List } from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";
import { useFoldedRows } from "../files/folded-rows";
import { SubagentRow } from "./subagent-card";
import { groupSubagents, subagentState } from "./subagent-model";

/**
 * The section Subagents of the Resources panel, first in it: the conversation's subagents in
 * two groups, Active and Done, newest first. A row opens the subagent's thread.
 */
export function SubagentsSection({
  conversationId,
  subagents
}: {
  conversationId: string;
  subagents: readonly SubagentSummary[];
}) {
  const { t } = useTranslation();
  if (subagents.length === 0) {
    return null;
  }
  const { active, done } = groupSubagents(subagents);

  return (
    <Disclosure defaultOpen data-testid="resources-subagents">
      <DisclosureTrigger className="w-full px-2 text-caption font-semibold">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{t("subagents.section")}</span>
          <span className="font-normal tabular-nums">{subagents.length}</span>
        </span>
      </DisclosureTrigger>
      <DisclosureContent className="pb-1">
        {[
          { key: "active", label: t("subagents.active"), items: active },
          { key: "done", label: t("subagents.done"), items: done }
        ].map((group) =>
          group.items.length === 0 ? null : (
            <SubagentGroupRows
              key={group.key}
              label={group.label}
              conversationId={conversationId}
              subagents={group.items}
            />
          )
        )}
      </DisclosureContent>
    </Disclosure>
  );
}

function SubagentGroupRows({
  label,
  conversationId,
  subagents
}: {
  label: string;
  conversationId: string;
  subagents: readonly SubagentSummary[];
}) {
  const { shown, toggle } = useFoldedRows(subagents);
  return (
    <section aria-label={label} className="grid min-w-0 gap-0.5">
      <h3 className="px-2 pt-1 text-micro font-medium text-muted-foreground uppercase">{label}</h3>
      <List>
        {shown.map((subagent) => (
          <SubagentRow
            key={subagent.runId}
            subagent={subagent}
            description={subagent.description}
            rootConversationId={conversationId}
            state={subagentState(subagent.status)}
          />
        ))}
      </List>
      {toggle}
    </section>
  );
}
