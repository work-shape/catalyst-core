import type { OperationSetting, PersonPolicySettingValue } from "@work-shape/catalyst-api-client";
import {
  List,
  ListRow,
  PageHeader,
  ReadView,
  SaveNote,
  Section,
  Select,
  readOf,
  useRowSave,
  type RowSave,
  type RowSaveState
} from "@work-shape/catalyst-ui";
import {
  useOwnOperationSettingsQuery,
  useSetOwnOperationSettingMutation
} from "../../../shared/api/operation-settings";
import { useTranslation, type TranslationKey } from "../../../shared/i18n";

/** The administrator's setting: the person set nothing for the action. */
const DEFAULT = "default";
type Choice = PersonPolicySettingValue | typeof DEFAULT;

const choiceLabels: Record<Choice, TranslationKey> = {
  default: "confirm.default",
  always_allow: "confirm.alwaysAllow",
  ask: "confirm.askMe",
  never: "confirm.never"
};

/**
 * You > Confirmations (OP-6): per action Always allow, Ask me or Never, for the calls the
 * person's own agents make, in chat and in scheduled runs. The list holds the actions the
 * person set, and those their agents called lately. Each choice applies at once.
 */
export function ConfirmationsPage() {
  const { t } = useTranslation();
  const settings = useOwnOperationSettingsQuery();
  const set = useSetOwnOperationSettingMutation({
    heldMessage: t("confirm.saveFailed")
  });
  const rows = useRowSave();
  // The choice shows at once; the server's answer replaces it.
  const pending = set.isPending ? set.variables : undefined;

  return (
    <ConfirmationsView
      items={settings.data?.items}
      failed={settings.isError}
      onRetry={() => {
        settings.refetch().catch(() => undefined);
      }}
      saving={pending}
      rows={rows}
      onChange={(operation, value) =>
        rows.save(operation, () =>
          set.mutateAsync({ operation, value }).then(
            () => undefined,
            () => t("confirm.saveFailed")
          )
        )
      }
    />
  );
}

function ConfirmationsView({
  items,
  failed,
  onRetry,
  saving,
  rows,
  onChange
}: {
  items: readonly OperationSetting[] | undefined;
  failed: boolean;
  onRetry(): void;
  saving?: { operation: string; value: PersonPolicySettingValue | null };
  /** The saves of the rows: a choice that was not saved says so in its row. */
  rows: RowSave;
  onChange(operation: string, value: PersonPolicySettingValue | null): void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t("settings.confirmations")} description={t("confirm.description")} />
      <Section layout="stacked" title={t("confirm.actions")} count={items?.length}>
        <ReadView
          read={readOf({ data: items, isError: failed, refetch: onRetry })}
          error={t("confirm.listFailed")}
          empty={t("confirm.empty")}
        >
          {(listed) => (
            <List data-testid="confirmation-settings">
              {listed.map((item) => (
                <ConfirmationRow
                  key={item.operation}
                  item={item}
                  shown={saving?.operation === item.operation ? saving.value : item.value}
                  save={rows.stateOf(item.operation)}
                  onChange={(value) => onChange(item.operation, value)}
                />
              ))}
            </List>
          )}
        </ReadView>
      </Section>
    </>
  );
}

function ConfirmationRow({
  item,
  shown,
  save,
  onChange
}: {
  item: OperationSetting;
  shown: PersonPolicySettingValue | null | undefined;
  /** The save of the row's last choice: one that was not saved says so. */
  save: RowSaveState;
  onChange(value: PersonPolicySettingValue | null): void;
}) {
  const { t } = useTranslation();
  const choice: Choice = shown ?? DEFAULT;
  // Always allow stays listed where the person chose it before, so the row says what holds.
  const choices: Choice[] = [
    DEFAULT,
    ...(item.mayAlwaysAllow || choice === "always_allow" ? (["always_allow"] as const) : []),
    "ask",
    "never"
  ];
  const label = item.title ?? item.operation;
  const note = item.alwaysAllowLocked
    ? t("confirm.lockedByAdmin")
    : item.effect === "changing" && !item.mayAlwaysAllow
      ? t("confirm.notReversible")
      : undefined;
  return (
    <ListRow
      data-testid="confirmation-setting"
      data-operation={item.operation}
      data-locked={item.alwaysAllowLocked ? "" : undefined}
      title={label}
      descriptionWraps
      description={
        <>
          {/* An action without a title of its own is named by its name alone. */}
          {item.title ? <span className="block font-mono">{item.operation}</span> : null}
          {note ? <span className="block">{note}</span> : null}
          <SaveNote state={save} />
        </>
      }
      actionsVisible
      actions={
        <Select
          size="sm"
          className="w-40 sm:w-60"
          aria-label={t("confirm.valueFor", { action: label })}
          value={choice}
          onChange={(event) => {
            const next = choices.find((value) => value === event.target.value);
            if (next) onChange(next === DEFAULT ? null : next);
          }}
        >
          {choices.map((value) => (
            <option
              key={value}
              value={value}
              disabled={value === "always_allow" && !item.mayAlwaysAllow}
            >
              {t(choiceLabels[value])}
            </option>
          ))}
        </Select>
      }
    />
  );
}
