// @rights-screen: included in the rights wording guard.
import { useState } from "react";
import {
  Checkbox,
  Field,
  FormDialog,
  Picker,
  PickerButton,
  RadioGroup
} from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";
import { DenyChoice, PICKER_SEARCH_FROM_COUNT } from "./grant-dialog";
import {
  moduleRightChoices,
  moduleRightGrants,
  sharedModuleWorkspaces,
  type ModuleRight,
  type ModuleRightChoice
} from "./module-rights-model";
import { rightsLostText } from "./right-words";
import type { RoleGrant } from "./role-model";

export interface ModuleRightDialogProps {
  roleLabel: string;
  rights: readonly ModuleRight[];
  /** Reads the rights again, with where the editor may give them now. */
  onReadRights(): Promise<readonly ModuleRight[]>;
  /** Writes the grants; answers the sentence of a refusal, or nothing once they are saved. */
  onGrant(grants: readonly RoleGrant[]): Promise<string | undefined>;
  onClose(): void;
}

/**
 * New rights of business modules in a role: the rights by the names their modules give them, then
 * one Shared Workspace or every one the editor may give them for. A right the editor may give
 * nowhere is shown held back, as in the dialog of an area. What is saved is decided on the rights
 * read again on submit: "all" leaves no workspace out, and a ticked right the editor may no
 * longer give is said and nothing saved.
 */
export function ModuleRightDialog({
  roleLabel,
  rights,
  onReadRights,
  onGrant,
  onClose
}: ModuleRightDialogProps) {
  const { t, locale } = useTranslation();
  const [ticked, setTicked] = useState<readonly ModuleRightChoice[]>([]);
  const [everywhere, setEverywhere] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string | undefined>();
  const [effect, setEffect] = useState<RoleGrant["effect"]>("allow");
  const isTicked = (key: string) => ticked.some((choice) => choice.key === key);
  const named = moduleRightChoices(rights);
  // A ticked right no module names any more stays in sight, so it can be unticked.
  const gone = ticked.filter(({ key }) => !named.some((choice) => choice.key === key));
  const choices = [
    ...named,
    ...gone.map((choice) => ({ ...choice, right: { ...choice.right, mayGive: false } }))
  ];
  const chosen = choices.filter(({ key, right }) => isTicked(key) && right.mayGive);
  const asksWorkspace = chosen.some(({ right }) => right.scope === "workspace");
  const offered = sharedModuleWorkspaces(chosen);
  const workspace = offered.find(({ id }) => id === workspaceId);

  const submit = async () => {
    let current: readonly ModuleRight[];
    try {
      current = await onReadRights();
    } catch {
      return t("access.rolesLoadFailed");
    }
    const now = moduleRightChoices(current).filter(
      ({ key, right }) => isTicked(key) && right.mayGive
    );
    const lost = ticked.filter(({ key }) => !now.some((choice) => choice.key === key));
    if (lost.length > 0) {
      return rightsLostText(
        lost.map(({ label }) => label),
        t,
        locale
      );
    }
    const grants = moduleRightGrants(now, everywhere ? "all" : { workspaceId }, effect);
    return grants === undefined ? t("access.moduleGrantIncomplete") : onGrant(grants);
  };

  return (
    <FormDialog
      open
      title={t("access.roleGrantDialogTitle", { role: roleLabel })}
      description={t("access.moduleGrantDescription")}
      submitLabel={t("access.submitGrant")}
      onSubmit={submit}
      onClose={onClose}
    >
      <fieldset className="grid gap-3" data-testid="module-rights">
        <legend className="mb-3 text-label">{t("access.moduleRights")}</legend>
        {choices.map((choice) => {
          const { key, label, right } = choice;
          return (
            <Checkbox
              key={key}
              data-right={key}
              label={label}
              description={
                !right.mayGive
                  ? t("access.rightNotHeld")
                  : right.scope === "instance"
                    ? t("access.moduleRightInstance")
                    : undefined
              }
              checked={isTicked(key)}
              // What was ticked before it was held back can still be unticked.
              disabled={!right.mayGive && !isTicked(key)}
              onCheckedChange={(checked) =>
                setTicked((current) =>
                  checked ? [...current, choice] : current.filter((other) => other.key !== key)
                )
              }
            />
          );
        })}
      </fieldset>
      {asksWorkspace ? (
        <RadioGroup
          label={t("access.grantScopeKind")}
          options={[
            { value: "one", label: t("access.scopeInWorkspace") },
            {
              value: "all",
              label: t("access.moduleInAllWorkspaces"),
              description: t("access.moduleInAllWorkspacesDescription")
            }
          ]}
          value={everywhere ? "all" : "one"}
          onValueChange={(value) => setEverywhere(value === "all")}
        />
      ) : null}
      {asksWorkspace && !everywhere ? (
        <Field
          label={t("access.grantWorkspace")}
          required
          hint={
            offered.length > 0
              ? undefined
              : t(
                  chosen.some(({ right }) => right.workspaces?.length === 0)
                    ? "access.noWorkspaces"
                    : "access.moduleNoCommonWorkspace"
                )
          }
        >
          <Picker
            search={offered.length >= PICKER_SEARCH_FROM_COUNT}
            options={offered.map(({ id, name }) => ({ value: id, label: name }))}
            value={workspaceId}
            onValueChange={setWorkspaceId}
          >
            <PickerButton
              label={t("access.grantWorkspace")}
              placeholder={t("access.chooseWorkspace")}
              value={workspace?.name}
              disabled={offered.length === 0}
            />
          </Picker>
        </Field>
      ) : null}
      <DenyChoice
        label={t("access.moduleDenyChoice")}
        description={t("access.moduleDenyDescription")}
        effect={effect}
        onChange={setEffect}
      />
    </FormDialog>
  );
}
