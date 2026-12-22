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
import type { GrantChoices } from "./grant-options";
import {
  moduleRightChoices,
  moduleRightGrants,
  sharedModuleWorkspaces,
  type ModuleRight
} from "./module-rights-model";
import type { RoleEditor, RoleGrant } from "./role-model";

export interface ModuleRightDialogProps {
  roleLabel: string;
  rights: readonly ModuleRight[];
  workspaces: GrantChoices | undefined;
  editor: RoleEditor;
  /** Writes the grants; answers the sentence of a refusal, or nothing once they are saved. */
  onGrant(grants: readonly RoleGrant[]): Promise<string | undefined>;
  onClose(): void;
}

/**
 * New rights of business modules in a role: the rights by the names their modules give them, then
 * one Shared Workspace or every one the editor may give them for. A right the editor may give
 * nowhere is shown held back, as in the dialog of an area.
 */
export function ModuleRightDialog({
  roleLabel,
  rights,
  workspaces,
  editor,
  onGrant,
  onClose
}: ModuleRightDialogProps) {
  const { t } = useTranslation();
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [everywhere, setEverywhere] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string | undefined>();
  const [effect, setEffect] = useState<RoleGrant["effect"]>("allow");
  const choices = moduleRightChoices(rights, workspaces?.items ?? [], editor);
  const chosen = choices.filter(({ key, lock }) => ticked.includes(key) && lock === undefined);
  const asksWorkspace = chosen.some(({ right }) => right.scope === "workspace");
  const offered = sharedModuleWorkspaces(chosen);
  const workspace = offered.find(({ id }) => id === workspaceId);

  return (
    <FormDialog
      open
      title={t("access.roleGrantDialogTitle", { role: roleLabel })}
      description={t("access.moduleGrantDescription")}
      submitLabel={t("access.submitGrant")}
      onSubmit={() => {
        const grants = moduleRightGrants(
          chosen,
          everywhere ? "all" : { workspaceId: workspace?.id },
          effect
        );
        return grants === undefined
          ? Promise.resolve(t("access.moduleGrantIncomplete"))
          : onGrant(grants);
      }}
      onClose={onClose}
    >
      <fieldset className="grid gap-3" data-testid="module-rights">
        <legend className="mb-3 text-label">{t("access.moduleRights")}</legend>
        {choices.map(({ key, label, right, lock }) => (
          <Checkbox
            key={key}
            data-right={key}
            label={label}
            description={
              lock !== undefined
                ? t("access.rightNotHeld")
                : right.scope === "instance"
                  ? t("access.moduleRightInstance")
                  : undefined
            }
            checked={ticked.includes(key)}
            disabled={lock !== undefined}
            onCheckedChange={(checked) =>
              setTicked((current) =>
                checked ? [...current, key] : current.filter((other) => other !== key)
              )
            }
          />
        ))}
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
          error={workspaces?.failed ? t("access.workspacesLoadFailed") : undefined}
          hint={
            workspaces?.items?.length === 0
              ? t("access.noWorkspaces")
              : offered.length === 0
                ? t("access.moduleNoCommonWorkspace")
                : undefined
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
