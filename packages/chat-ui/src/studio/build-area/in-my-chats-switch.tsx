import { useState, type ReactNode } from "react";
import type { PersonalConnections } from "@work-shape/catalyst-api-client";
import { FormNotice, Switch } from "@work-shape/catalyst-ui";
import { useSetConnectionInMyChatsMutation } from "../../shared/api/personal-connections";
import { useTranslation } from "../../shared/i18n";
import { useSettingsPage } from "../../shared/settings-page-context";
import { inMyChatsSwitch } from "./my-connections-model";

type PersonalRow = PersonalConnections["connections"][number];

/**
 * "In meinen Chats verwenden" on a card of "Meine Verbindungen" (PCONN-FOLLOW): the one switch
 * by which a person keeps a connected Connection, or their own server, out of their chats. It
 * is the card's control beside its buttons, not a status of its own. Off, no agent is offered
 * the Connection's tools in that person's chats; the sign-in stays. Nothing where the card has
 * no switch.
 */
export function useInMyChatsSwitch(
  row: Pick<PersonalRow, "name" | "state" | "inMyChats" | "ownServer">
): { control: ReactNode; problem: ReactNode; off: boolean } {
  const { apiBaseUrl, authScope, client } = useSettingsPage();
  const { t } = useTranslation();
  const setInMyChats = useSetConnectionInMyChatsMutation({
    apiBaseUrl,
    authScope,
    client,
    heldMessage: t("myConnections.inMyChatsFailed")
  });
  const [failed, setFailed] = useState(false);
  const view = inMyChatsSwitch(row);
  if (view === undefined) return { control: null, problem: null, off: false };
  return {
    off: !view.checked,
    control: (
      <label
        className="flex cursor-pointer items-center gap-2 text-caption text-muted-foreground"
        data-in-my-chats={view.checked ? "on" : "off"}
      >
        {t("myConnections.inMyChats")}
        <Switch
          aria-label={t("myConnections.inMyChats")}
          checked={view.checked}
          disabled={setInMyChats.isPending}
          onCheckedChange={(inMyChats) => {
            setFailed(false);
            setInMyChats.mutateAsync({ name: row.name, inMyChats }).catch(() => setFailed(true));
          }}
        />
      </label>
    ),
    problem: failed ? (
      <FormNotice tone="error" data-in-my-chats-problem="">
        {t("myConnections.inMyChatsFailed")}
      </FormNotice>
    ) : null
  };
}
