import { useState, type ReactNode } from "react";
import type { PersonalConnections } from "@work-shape/catalyst-api-client";
import { FormNotice, Select } from "@work-shape/catalyst-ui";
import { useSetConnectionInSharedChatsMutation } from "../../shared/api/personal-connections";
import { useTranslation } from "../../shared/i18n";
import { inMyChatsSwitch } from "./my-connections-model";

type PersonalRow = PersonalConnections["connections"][number];

/**
 * "In geteilten Chats" on a card of "Meine Verbindungen" (SPC-2): whether the person's own
 * Connection may take a step that brings nothing back in a chat others read, after they confirm
 * it, or is not used there. Where the administration turned it off, the control shows "Not used"
 * locked, with one line saying so. Nothing where the card has no "Use in my chats" switch.
 */
export function useInSharedChatsSelect(
  row: Pick<
    PersonalRow,
    "name" | "state" | "inMyChats" | "ownServer" | "inSharedChats" | "sharedChatsLocked"
  >
): { control: ReactNode; note: ReactNode; problem: ReactNode } {
  const { t } = useTranslation();
  const setInSharedChats = useSetConnectionInSharedChatsMutation({
    heldMessage: t("myConnections.inSharedChatsFailed")
  });
  const [failed, setFailed] = useState(false);
  if (inMyChatsSwitch(row) === undefined) return { control: null, note: null, problem: null };
  const locked = row.sharedChatsLocked === true;
  const value = locked ? "not_used" : (row.inSharedChats ?? "show_first");
  return {
    control: (
      <label
        className="flex items-center gap-2 text-caption text-muted-foreground"
        data-in-shared-chats={value}
        data-in-shared-chats-locked={locked ? "" : undefined}
      >
        {t("myConnections.inSharedChats")}
        <Select
          size="sm"
          className="w-auto"
          aria-label={t("myConnections.inSharedChats")}
          value={value}
          disabled={locked || setInSharedChats.isPending}
          onChange={(event) => {
            const inSharedChats = event.target.value === "not_used" ? "not_used" : "show_first";
            setFailed(false);
            setInSharedChats
              .mutateAsync({ name: row.name, inSharedChats })
              .catch(() => setFailed(true));
          }}
        >
          <option value="show_first">{t("myConnections.inSharedChats.showFirst")}</option>
          <option value="not_used">{t("myConnections.inSharedChats.notUsed")}</option>
        </Select>
      </label>
    ),
    note: locked ? (
      <span className="text-caption text-muted-foreground" data-in-shared-chats-note="">
        {t("myConnections.inSharedChatsLocked")}
      </span>
    ) : null,
    problem: failed ? (
      <FormNotice tone="error" data-in-shared-chats-problem="">
        {t("myConnections.inSharedChatsFailed")}
      </FormNotice>
    ) : null
  };
}
