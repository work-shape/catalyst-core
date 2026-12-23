// @rights-screen: included in the rights wording guard.
import { ArrowLeft, Ban, Ellipsis, PencilLine, Plus, RotateCcw, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ConfigAssetSummary, Role, RoleGrantInput } from "@work-shape/catalyst-api-client";
import { MODULE_USE, type RolePendingDecision } from "@work-shape/catalyst-core";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FormDialog,
  IconButton,
  List,
  ListRow,
  Section,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@work-shape/catalyst-ui";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import { refusalAskingInstanceAdmin } from "../settings/ask-instance-admin";
import type { GrantKind, LoadFailure } from "./access-model";
import { GrantDialog } from "./grant-dialog";
import { grantChoiceAssets, grantOptions, type GrantChoices } from "./grant-options";
import { rightSentenceKey } from "./grant-words";
import { rightAreaLabelKey } from "./effective-rights-model";
import { grantSentences, scopeLabel, type ScopeNames } from "./grant-sentences";
import { ModuleRightDialog } from "./module-right-dialog";
import { roleGrantLabel, type ModuleRight } from "./module-rights-model";
import { actionLabel } from "./right-words";
import {
  EDIT_BUILT_IN_ROLES_ACTION,
  MODULE_RIGHTS_AREA,
  areaRightChoices,
  canEditRole,
  copiedGrants,
  pendingApplyBlock,
  resetBlock,
  roleAreaOf,
  roleGrantsByArea,
  rolePlaceOf,
  withAreaAllows,
  withPlaceGrants,
  withoutGrant,
  type AreaRightChoice,
  type RightLock,
  type RoleArea,
  type RoleChangeBlock,
  type RoleEditor,
  type RoleGrant
} from "./role-model";
import {
  RoleMenu,
  roleDescription,
  roleFailureText,
  roleName,
  roleRefusalText,
  type RoleWrites
} from "./role-parts";
import { RolePeople, type RolePeopleSource } from "./role-people";

type Translate = TranslationContextValue["t"];

/** What a role's page reads of the rights of business modules where no module names any. */
const noModuleRights: readonly ModuleRight[] = [];

const lockKeys = {
  superadminOnly: "userRightSuperadminOnly",
  refusedByRole: "access.rightRefusedByRole",
  notHeld: "access.rightNotHeld"
} as const satisfies Record<RightLock, string>;

/** A label starts with a capital, wherever its sentence put the verb. */
function sentenceStart(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** What a right in one workspace or on one asset is picked from, as on the Rights tab. */
export interface RoleGrantSource {
  /** The active agents and skills; absent while they load or when they could not be loaded. */
  assets: readonly ConfigAssetSummary[] | undefined;
  assetsFailure: LoadFailure | undefined;
  /** The assets of every kind a right can name, by kind. */
  kindAssets: Partial<Record<GrantKind, GrantChoices>>;
  /** The Shared Workspaces, for a right on what one workspace owns. */
  workspaces?: GrantChoices;
}

export interface RolePageProps extends Pick<RoleWrites, "onUpdate" | "onReset" | "onDecide"> {
  role: Role;
  editor: RoleEditor;
  names: ScopeNames;
  instanceAdminName?: string;
  onBack(): void;
  onRename(): void;
  onDelete(): void;
  /** The rename and delete dialogs of the tab, shown over this page. */
  dialogs?: ReactNode;
  /** The people of the instance, for who holds a custom role. */
  people?: RolePeopleSource;
  /** What a right in one place is picked from; absent, the page adds none. */
  grantSource?: RoleGrantSource;
  /** The rights the business modules that are on name; without one the page has no group for them. */
  moduleRights?: readonly ModuleRight[];
  /** Reads those rights again before one is given; absent, the page gives none. */
  onReadModuleRights?(): Promise<readonly ModuleRight[]>;
}

/**
 * One role's page: its rights by area, each area in sentences as the Rights tab says a person's
 * rows. Who may change the role edits an area's rights on the whole instance, adds a right in
 * one workspace or on one asset with the Rights tab's dialog, and removes any grant; `user` and
 * `admin` are reset to their default and decide what a release brought; `superadmin` is
 * read-only.
 */
export function RolePage({
  role,
  editor,
  names,
  instanceAdminName,
  onBack,
  onRename,
  onDelete,
  onUpdate,
  onReset,
  onDecide,
  dialogs,
  people,
  grantSource,
  moduleRights = noModuleRights,
  onReadModuleRights
}: RolePageProps) {
  const { t, locale } = useTranslation();
  const name = roleName(role, t);
  const editable = canEditRole(role, editor);
  const [editingArea, setEditingArea] = useState<RoleArea | undefined>();
  const [addingKind, setAddingKind] = useState<GrantKind | undefined>();
  const [addingModuleRight, setAddingModuleRight] = useState(false);
  const [removing, setRemoving] = useState<RoleGrant | undefined>();
  const [resetting, setResetting] = useState(false);
  const [deciding, setDeciding] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const failureText = (cause: unknown) => roleFailureText(cause, t, instanceAdminName);
  const fail = (cause: unknown) => setError(failureText(cause));
  /**
   * Every write of the grants names what it was made from, so the server refuses a stale one. It
   * is sent also where the page finds nothing to add: only the server knows the role still has it.
   */
  const saveGrants = (grants: RoleGrantInput[]) =>
    onUpdate(role.id, { grants, baseGrants: copiedGrants(role) });
  const areas = roleGrantsByArea(role.grants, moduleRights.length > 0);
  const editableBuiltIn = role.builtIn && role.editable;
  const choiceAssets =
    grantSource === undefined
      ? {}
      : grantChoiceAssets(grantSource.assets, grantSource.assetsFailure, grantSource.kindAssets);
  const options = grantOptions(editor.rights, choiceAssets, grantSource?.workspaces);
  /** The kind of an area, where the editor can give a right of it in one workspace or on one asset. */
  const placeKind = (area: RoleArea): GrantKind | undefined =>
    grantSource === undefined
      ? undefined
      : options.kinds.find(
          (kind) => kind === area && options.places(kind, []).some((place) => place !== "instance")
        );

  const decide = (action: string, decision: RolePendingDecision) => {
    setDeciding(action);
    setError(undefined);
    onDecide(role.id, action, decision)
      .catch(fail)
      .finally(() => setDeciding(undefined));
  };

  return (
    <div className="grid gap-6" data-testid="role-page" data-role={role.id}>
      <div>
        <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          {t("access.allRoles")}
        </Button>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-title">{name}</h2>
            {role.builtIn ? (
              <Badge size="sm" appearance="outline">
                {t("access.roleBuiltIn")}
              </Badge>
            ) : null}
            {!role.editable ? (
              <Badge size="sm">{t("access.roleReadOnly")}</Badge>
            ) : role.equalsDefault === undefined ? null : (
              <Badge size="sm" tone={role.equalsDefault ? "neutral" : "info"}>
                {t(role.equalsDefault ? "access.roleAsDelivered" : "access.roleChanged")}
              </Badge>
            )}
          </div>
          {roleDescription(role, t) ? (
            <p className="max-w-prose text-body text-muted-foreground">
              {roleDescription(role, t)}
            </p>
          ) : null}
        </div>
        {editable && editableBuiltIn ? (
          <ResetButton
            block={resetBlock(role, editor)}
            unchanged={role.equalsDefault === true && role.pendingActions.length === 0}
            onReset={() => setResetting(true)}
          />
        ) : editable && !role.builtIn ? (
          <RoleMenu name={name} onRename={onRename} onDelete={onDelete} />
        ) : null}
      </div>
      {editableBuiltIn && !editable ? (
        <Banner>
          {refusalAskingInstanceAdmin(
            t("access.roleBuiltInNotEditable", {
              right: actionLabel(EDIT_BUILT_IN_ROLES_ACTION, t)
            }),
            t,
            instanceAdminName
          )}
        </Banner>
      ) : editableBuiltIn ? (
        <Banner layout="line">{t("access.roleBuiltInEffect")}</Banner>
      ) : null}
      {error === undefined ? null : (
        <Banner tone="danger" onDismiss={() => setError(undefined)}>
          {error}
        </Banner>
      )}
      <PendingActions
        role={role}
        editor={editor}
        editable={editable}
        deciding={deciding}
        onDecide={decide}
      />
      {areas.map(({ area, grants, places }) => {
        const ofModules = area === MODULE_RIGHTS_AREA;
        const areaName = t(ofModules ? "access.areaModules" : rightAreaLabelKey(area));
        const kind = placeKind(area);
        // The floor, the one role nobody edits, holds every right a module names without a grant.
        const holdsAll = ofModules && !role.editable;
        return (
          <Section
            key={area}
            layout="stacked"
            data-testid="role-area"
            data-area={area}
            title={areaName}
            count={holdsAll ? moduleRights.length : grants.length}
            action={
              editable ? (
                <div className="flex items-center gap-1">
                  {kind !== undefined || (ofModules && onReadModuleRights !== undefined) ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={
                        ofModules
                          ? t("access.moduleAddLabel")
                          : t("access.areaAddLabel", { area: areaName })
                      }
                      onClick={() => (ofModules ? setAddingModuleRight(true) : setAddingKind(kind))}
                    >
                      <Plus aria-hidden="true" />
                      {t("access.areaAdd")}
                    </Button>
                  ) : null}
                  {ofModules ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("access.areaEditLabel", { area: areaName })}
                      onClick={() => setEditingArea(area)}
                    >
                      <PencilLine aria-hidden="true" />
                      {t("access.areaEdit")}
                    </Button>
                  )}
                  {grants.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton
                          size="sm"
                          label={t("access.areaRemoveLabel", { area: areaName })}
                        >
                          <Ellipsis aria-hidden="true" />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {grants.map((grant) => (
                          <DropdownMenuItem
                            key={`${grant.action}:${grant.effect}:${grant.scopeKind}:${grant.scopeId ?? ""}`}
                            tone="danger"
                            icon={<Undo2 aria-hidden="true" />}
                            onSelect={() => setRemoving(grant)}
                          >
                            {t(
                              grant.effect === "deny"
                                ? "access.revokeDenyItem"
                                : "access.revokeAllowItem",
                              { action: grantLabel(grant, moduleRights, t, names) }
                            )}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              ) : undefined
            }
          >
            {places.length === 0 ? (
              <p className="text-body text-muted-foreground">
                {t(holdsAll ? "access.areaModulesAll" : "access.areaNone")}
              </p>
            ) : (
              <ul className="grid min-w-0 gap-1.5">
                {places.flatMap((place) =>
                  grantSentences(
                    place.place,
                    place.grants.map((grant) => labelled(grant, moduleRights, t)),
                    t,
                    locale,
                    names
                  ).map((sentence) => (
                    <li
                      key={`${place.key}:${sentence.effect}:${sentence.text}`}
                      data-effect={sentence.effect}
                      className="flex min-w-0 items-start gap-1.5 break-words"
                    >
                      {sentence.effect === "deny" ? (
                        <Badge tone="danger" appearance="outline" size="sm">
                          <Ban aria-hidden="true" />
                          {t("access.rowDenied")}
                        </Badge>
                      ) : null}
                      <span className="min-w-0">{sentenceStart(sentence.text)}</span>
                    </li>
                  ))
                )}
              </ul>
            )}
          </Section>
        );
      })}
      {!role.builtIn && people !== undefined ? (
        <RolePeople
          role={role}
          name={name}
          editor={editor}
          people={people}
          instanceAdminName={instanceAdminName}
        />
      ) : null}
      {editingArea !== undefined ? (
        <AreaDialog
          role={role}
          roleLabel={name}
          area={editingArea}
          editor={editor}
          instanceAdminName={instanceAdminName}
          onSave={saveGrants}
          onClose={() => setEditingArea(undefined)}
        />
      ) : null}
      {addingKind !== undefined && grantSource !== undefined ? (
        <GrantDialog
          users={undefined}
          usersFailed={false}
          assets={grantSource.assets}
          assetsFailure={grantSource.assetsFailure}
          kindAssets={choiceAssets}
          options={options}
          workspaces={grantSource.workspaces}
          instanceAdminName={instanceAdminName}
          role={{ id: role.id, name }}
          kind={addingKind}
          failureText={(error) => roleRefusalText(error, t, instanceAdminName)}
          onGrant={async (requests) => {
            const next = withPlaceGrants(
              role.grants,
              requests.map((request) => ({ ...request, effect: request.effect ?? "allow" }))
            );
            await saveGrants(next.grants);
            return { added: next.added, existing: next.existing };
          }}
          onClose={() => setAddingKind(undefined)}
        />
      ) : null}
      {addingModuleRight && onReadModuleRights !== undefined ? (
        <ModuleRightDialog
          roleLabel={name}
          rights={moduleRights}
          onReadRights={onReadModuleRights}
          onGrant={async (rows) => {
            const next = withPlaceGrants(role.grants, rows);
            try {
              await saveGrants(next.grants);
              return undefined;
            } catch (cause) {
              return failureText(cause);
            }
          }}
          onClose={() => setAddingModuleRight(false)}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          title={t(removing.effect === "deny" ? "access.revokeDenyTitle" : "access.revokeTitle")}
          confirmLabel={t(removing.effect === "deny" ? "access.revokeDeny" : "access.revoke")}
          onConfirm={() =>
            saveGrants(withoutGrant(role.grants, removing)).then(() => undefined, failureText)
          }
          onClose={() => setRemoving(undefined)}
        >
          {t(
            removing.effect === "deny"
              ? "access.roleRevokeDenyDescription"
              : "access.roleRevokeAllowDescription",
            {
              name,
              action: roleGrantLabel(removing, moduleRights, t),
              scope: scopeLabel(rolePlaceOf(removing), t, names)
            }
          )}
        </ConfirmDialog>
      ) : null}
      {resetting ? (
        <ConfirmDialog
          open
          title={t("access.roleResetTitle", { name })}
          confirmLabel={t("access.roleResetToDefault")}
          onConfirm={() => onReset(role.id).then(() => undefined, failureText)}
          onClose={() => setResetting(false)}
        >
          {t("access.roleResetDescription")}
        </ConfirmDialog>
      ) : null}
      {dialogs}
    </div>
  );
}

/** A grant as the sentences read it: a business module's right brings its own words. */
function labelled(grant: RoleGrant, moduleRights: readonly ModuleRight[], t: Translate) {
  return grant.action === MODULE_USE
    ? { ...grant, label: roleGrantLabel(grant, moduleRights, t) }
    : grant;
}

/** A grant in a menu: its right, and its place where that is not the whole instance. */
function grantLabel(
  grant: RoleGrant,
  moduleRights: readonly ModuleRight[],
  t: Translate,
  names: ScopeNames
): string {
  const action = roleGrantLabel(grant, moduleRights, t);
  const place = rolePlaceOf(grant);
  return place.scopeKind === "instance"
    ? action
    : t("access.rowOwnAt", { action, scope: scopeLabel(place, t, names) });
}

/** Why the server would refuse a role write, in the words of its refusal. */
function roleChangeBlockText(block: RoleChangeBlock, t: Translate): string {
  return block.kind === "superadminOnly"
    ? t("access.roleSuperadminOnly")
    : t("access.roleNeedsRight", { right: actionLabel(block.action, t) });
}

/** "Reset to default", held back with the reason where the server would refuse it. */
function ResetButton({
  block,
  unchanged,
  onReset
}: {
  block: RoleChangeBlock | undefined;
  unchanged: boolean;
  onReset(): void;
}) {
  const { t } = useTranslation();
  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={unchanged || block !== undefined}
      onClick={onReset}
    >
      <RotateCcw aria-hidden="true" />
      {t("access.roleResetToDefault")}
    </Button>
  );
  if (block === undefined || unchanged) return button;
  const reason = roleChangeBlockText(block, t);
  // A disabled button takes no pointer or focus: the reason hangs on what wraps it.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} data-testid="role-reset-blocked">
          {button}
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

/**
 * What a release changed in the default of an edited built-in role and nobody decided yet:
 * each new right with Add and Leave out, each right the default lost with Remove and Keep.
 */
function PendingActions({
  role,
  editor,
  editable,
  deciding,
  onDecide
}: {
  role: Role;
  editor: RoleEditor;
  editable: boolean;
  deciding: string | undefined;
  onDecide(action: string, decision: RolePendingDecision): void;
}) {
  const { t } = useTranslation();
  return (["added", "removed"] as const).map((change) => {
    const pending = role.pendingActions.filter((entry) => entry.change === change);
    if (pending.length === 0) return null;
    const count = pending.length;
    const title =
      change === "added"
        ? t(count === 1 ? "access.pendingAddedOne" : "access.pendingAddedOther", { count })
        : t(count === 1 ? "access.pendingRemovedOne" : "access.pendingRemovedOther", { count });
    return (
      <Section
        key={change}
        layout="stacked"
        data-testid="role-pending"
        data-change={change}
        title={title}
        state={
          <Badge tone="warning" size="sm" dot>
            {t(count === 1 ? "access.rolePendingOne" : "access.rolePendingOther", { count })}
          </Badge>
        }
      >
        <List aria-label={title}>
          {pending.map((entry) => {
            // The server would refuse to apply it: say why, and offer only to leave it.
            const block = editable ? pendingApplyBlock(role, entry, editor) : undefined;
            return (
              <ListRow
                key={entry.action}
                data-testid="role-pending-action"
                data-action={entry.action}
                title={actionLabel(entry.action, t)}
                description={
                  block === undefined
                    ? t(rightAreaLabelKey(roleAreaOf(entry.action)))
                    : roleChangeBlockText(block, t)
                }
                actionsVisible
                actions={
                  editable ? (
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant={change === "added" ? "primary" : "outline"}
                        loading={deciding === entry.action}
                        disabled={deciding !== undefined || block !== undefined}
                        onClick={() => onDecide(entry.action, "apply")}
                      >
                        {t(change === "added" ? "access.pendingAdd" : "access.pendingTakeAway")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={deciding !== undefined}
                        onClick={() => onDecide(entry.action, "dismiss")}
                      >
                        {t(change === "added" ? "access.pendingLeaveOut" : "access.pendingKeep")}
                      </Button>
                    </div>
                  ) : undefined
                }
              />
            );
          })}
        </List>
      </Section>
    );
  });
}

/**
 * The rights of one area on the whole instance, one box each. A right the editor may not give
 * or take says why; the grants in one place and the refusals stay as they are. The dialog keeps
 * only what the editor changed: every other box follows the role, also when somebody else
 * changes it meanwhile.
 */
function AreaDialog({
  role,
  roleLabel,
  area,
  editor,
  instanceAdminName,
  onSave,
  onClose
}: {
  role: Role;
  roleLabel: string;
  area: RoleArea;
  editor: RoleEditor;
  instanceAdminName: string | undefined;
  onSave(grants: ReturnType<typeof withAreaAllows>): Promise<unknown>;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const choices = areaRightChoices(area, role.grants, editor);
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isTicked = (choice: AreaRightChoice) => changed.get(choice.action) ?? choice.checked;
  const ticked = choices.filter(isTicked).map((choice) => choice.action);
  const areaName = t(rightAreaLabelKey(area));

  return (
    <FormDialog
      open
      title={t("access.areaDialogTitle", { area: areaName, role: roleLabel })}
      description={t("access.areaDialogDescription")}
      submitLabel={t("access.roleSaveRights")}
      onSubmit={() =>
        onSave(withAreaAllows(role.grants, area, ticked)).then(
          () => undefined,
          (error: unknown) => roleFailureText(error, t, instanceAdminName)
        )
      }
      onClose={onClose}
    >
      <fieldset className="grid gap-3" data-testid="role-area-rights">
        <legend className="sr-only">{areaName}</legend>
        {choices.map((choice) => {
          const sentence = rightSentenceKey(choice.action);
          const description = [
            ...(sentence === undefined ? [] : [t(sentence)]),
            ...(choice.lock === undefined ? [] : [t(lockKeys[choice.lock])])
          ].join(" ");
          const checked = isTicked(choice);
          return (
            <Checkbox
              key={choice.action}
              data-action={choice.action}
              label={actionLabel(choice.action, t)}
              description={description || undefined}
              checked={checked}
              // A right may always be taken away, except one only a superadmin hands out and one
              // the role refuses; it is given only by who holds it.
              disabled={
                !changed.has(choice.action) &&
                (choice.lock === "superadminOnly" ||
                  choice.lock === "refusedByRole" ||
                  (choice.lock === "notHeld" && !checked))
              }
              onCheckedChange={(next) =>
                setChanged((current) => {
                  const others = [...current].filter(([action]) => action !== choice.action);
                  return new Map(
                    next === choice.checked ? others : [...others, [choice.action, next]]
                  );
                })
              }
            />
          );
        })}
      </fieldset>
    </FormDialog>
  );
}
