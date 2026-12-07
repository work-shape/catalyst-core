import { useState } from "react";
import type { SharedChatLimits } from "@work-shape/catalyst-api-client";
import { FormNotice, Section, Select, SettingsList, SettingsRow } from "@work-shape/catalyst-ui";
import {
  useSetSharedChatLimitMutation,
  useSharedChatLimitsQuery
} from "../../shared/api/personal-connections";
import { useTranslation } from "../../shared/i18n";
import { offerText } from "./connection-typed-model";

type Limit = SharedChatLimits["limits"][number];

/**
 * The administration's limit on people's own Connections in chats others read (SPC-2), on the
 * Verwalten tab: per connector type and per catalogue entry, "show the person first" or "not
 * used". An entry may leave it to its type. Only for a holder of `connection.write` at instance
 * scope: for anybody else the read is refused and the section is not there.
 */
export function SharedChatLimitsSection() {
  const { t, locale } = useTranslation();
  const limits = useSharedChatLimitsQuery({});
  const setLimit = useSetSharedChatLimitMutation({ heldMessage: t("sharedChatLimits.failed") });
  const [failed, setFailed] = useState(false);
  const rows = limits.data?.limits;
  if (rows === undefined || rows.length === 0) return null;
  // A type without a form title of its own: MCP servers are the one people add themselves.
  const untitled = (key: string) => (key === "mcp" ? t("sharedChatLimits.mcp") : key);
  const typeTitle = (key: string) => {
    const type = rows.find((row) => row.kind === "connector_type" && row.key === key);
    return type?.title === undefined ? untitled(key) : offerText(type.title, locale);
  };
  const titleOf = (row: Limit) =>
    row.title !== undefined
      ? offerText(row.title, locale)
      : row.kind === "connector_type"
        ? untitled(row.key)
        : row.key;
  const change = (row: Limit, value: string) => {
    const use = value === "not_used" ? "not_used" : value === "show_first" ? "show_first" : null;
    setFailed(false);
    setLimit.mutateAsync({ kind: row.kind, key: row.key, use }).catch(() => setFailed(true));
  };
  return (
    <Section
      layout="stacked"
      title={t("sharedChatLimits.title")}
      description={t("sharedChatLimits.text")}
      data-shared-chat-limits=""
    >
      <SettingsList aria-label={t("sharedChatLimits.title")}>
        {rows.map((row) => (
          <SettingsRow
            key={`${row.kind}:${row.key}`}
            data-shared-chat-limit={`${row.kind}:${row.key}`}
            label={titleOf(row)}
            description={
              row.kind === "connector_type"
                ? t("sharedChatLimits.typeLine")
                : row.connectorType === undefined
                  ? t("sharedChatLimits.entryLine")
                  : t("sharedChatLimits.entryOfTypeLine", { type: typeTitle(row.connectorType) })
            }
          >
            <Select
              size="sm"
              className="w-auto"
              value={row.use ?? (row.kind === "service" ? "inherit" : "show_first")}
              disabled={setLimit.isPending}
              onChange={(event) => change(row, event.target.value)}
            >
              {row.kind === "service" ? (
                <option value="inherit">{t("sharedChatLimits.inherit")}</option>
              ) : null}
              <option value="show_first">{t("sharedChatLimits.showFirst")}</option>
              <option value="not_used">{t("sharedChatLimits.notUsed")}</option>
            </Select>
          </SettingsRow>
        ))}
      </SettingsList>
      {failed ? <FormNotice tone="error">{t("sharedChatLimits.failed")}</FormNotice> : null}
    </Section>
  );
}
