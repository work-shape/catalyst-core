import {
  Checkbox,
  IconTile,
  List,
  ListRow,
  RegistryIcon,
  SegmentedControl,
  SegmentedControlItem
} from "@work-shape/catalyst-ui";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import type { AgentFormState } from "./asset-form-model";
import {
  PERSONAL_CONNECTIONS_MODES,
  personalConnectionChoices,
  personalConnectionsMode,
  togglePersonalConnection,
  withPersonalConnectionsMode,
  type PersonalConnectionOffer,
  type PersonalConnectionsMode
} from "./personal-connections-setting";

type Setting = AgentFormState["personalConnections"];

const MODE_LABELS: Record<PersonalConnectionsMode, TranslationKey> = {
  all: "configPersonalConnectionsAll",
  none: "configPersonalConnectionsNone",
  selected: "configPersonalConnectionsSelected"
};

/**
 * The agent setting "Persönliche Verbindungen" (PCONN-FOLLOW), beside "Deine MCP-Server":
 * whether a run its person starts in their own private chat may use the accounts that person
 * connected themselves. Alle, Keine, or Ausgewählte with one check box per personal Connection
 * of the instance. A tool the agent lists above is offered either way.
 */
export function PersonalConnectionsRow({
  value,
  offered,
  disabled = false,
  onChange
}: {
  value: Setting;
  /** The instance's personal Connections. Left out until they are read. */
  offered: readonly PersonalConnectionOffer[] | undefined;
  disabled?: boolean;
  onChange(value: Setting): void;
}) {
  const { t } = useTranslation();
  const mode = personalConnectionsMode(value);
  const choices = personalConnectionChoices(value, offered);
  return (
    <List aria-label={t("configPersonalConnections")}>
      <ListRow
        data-tool-personal-connections={mode}
        leading={
          <IconTile accent={mode !== "none"}>
            <RegistryIcon name="connection" family="tool" />
          </IconTile>
        }
        title={t("configPersonalConnections")}
        description={t("configPersonalConnectionsText")}
        descriptionWraps="always"
        below={
          <div className="grid min-w-0 gap-3 pl-9">
            <SegmentedControl
              size="sm"
              label={t("configPersonalConnections")}
              value={mode}
              disabled={disabled}
              onValueChange={(next) => {
                const chosen = PERSONAL_CONNECTIONS_MODES.find((candidate) => candidate === next);
                if (chosen) onChange(withPersonalConnectionsMode(value, chosen, offered));
              }}
            >
              {PERSONAL_CONNECTIONS_MODES.map((candidate) => (
                <SegmentedControlItem key={candidate} value={candidate}>
                  {t(MODE_LABELS[candidate])}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            {mode !== "selected" ? null : choices.length === 0 ? (
              <p className="text-caption text-muted-foreground" data-personal-connections-empty="">
                {t("configPersonalConnectionsEmpty")}
              </p>
            ) : (
              <div
                role="group"
                aria-label={t("configPersonalConnectionsSelected")}
                className="grid min-w-0 gap-3"
              >
                {choices.map((choice) => (
                  <Checkbox
                    key={choice.name}
                    data-personal-connection-choice={choice.name}
                    checked={choice.checked}
                    disabled={disabled}
                    label={choice.title}
                    {...(choice.missing
                      ? { description: t("configPersonalConnectionsMissing") }
                      : {})}
                    onCheckedChange={(checked) =>
                      onChange(togglePersonalConnection(value, choice.name, checked))
                    }
                  />
                ))}
              </div>
            )}
          </div>
        }
      />
    </List>
  );
}
