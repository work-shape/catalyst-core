import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  type ExecutionProfileInput,
  type ExecutionProfileReleaseView,
  type ExecutionProfileView
} from "@work-shape/catalyst-api-client";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  FormDialog,
  IconButton,
  Input,
  KeyValue,
  KeyValueList,
  List,
  ListRow,
  PageHeader,
  RadioGroup,
  ReadView,
  Select,
  SkeletonList,
  Textarea,
  readOf
} from "@work-shape/catalyst-ui";
import {
  useExecutionProfileMutations,
  useExecutionProfilesQuery
} from "../../../shared/api/execution-profiles";
import { useTranslation } from "../../../shared/i18n";
import { formatMomentShort } from "../../../shared/locale-format";
import {
  LIMIT_FIELDS,
  MIRROR_KINDS,
  ceilingsOfImage,
  emptyForm,
  formOfProfile,
  inputOfForm,
  limitAmount,
  newRule,
  refusalErrors,
  type ExecutionProfileForm,
  type FieldErrors,
  type FieldMessage,
  type RulePart
} from "../../execution-profiles/execution-profile-model";

type Translate = ReturnType<typeof useTranslation>["t"];
type Limits = ExecutionProfileView["limits"];

const say = (t: Translate, message: FieldMessage) => t(message.key, message.values);

/** Which dialog is open: a new profile, or one that is edited. */
type Editing = { profile: ExecutionProfileView | undefined };

/**
 * Settings > Instance > Execution profiles (AW-5b; agent-workspace.md, Execution profiles): the
 * release's `standard` and the profiles an instance admin adds, each with its image, its limits
 * and the hosts its boxes reach. Every change goes through `execution_profiles.put` or
 * `execution_profiles.delete`, which require `execution_profiles.manage` and record the change
 * in the audit log with the profile's name and hosts.
 */
export function ExecutionProfilesPage() {
  const { t } = useTranslation();
  const profiles = useExecutionProfilesQuery();
  const mutations = useExecutionProfileMutations();
  const [editing, setEditing] = useState<Editing | undefined>();
  const [removing, setRemoving] = useState<ExecutionProfileView | undefined>();
  const data = profiles.data;
  // `standard` holds the release's limits within this instance: the most a profile may have
  // where the server says no limits by image.
  const standardLimits = data?.items.find((profile) => profile.fromRelease)?.limits ?? {};

  return (
    <>
      <PageHeader
        title={t("settings.executionProfiles")}
        description={t("executionProfiles.description")}
        primaryAction={
          <Button disabled={data === undefined} onClick={() => setEditing({ profile: undefined })}>
            <Plus aria-hidden="true" />
            {t("executionProfiles.new")}
          </Button>
        }
      />
      <ReadView
        read={readOf(profiles)}
        error={t("executionProfiles.loadFailed")}
        loading={<SkeletonList rows={3} />}
      >
        {(listed) => (
          <ProfilesView
            profiles={listed.items}
            release={listed.release}
            standardLimits={standardLimits}
            onEdit={(profile) => setEditing({ profile })}
            onRemove={setRemoving}
          />
        )}
      </ReadView>
      {editing && data ? (
        <ProfileDialog
          key={editing.profile?.name ?? ""}
          profile={editing.profile}
          release={data.release}
          standardLimits={standardLimits}
          existingNames={data?.items.map((item) => item.name) ?? []}
          onSave={(name, body) => mutations.put.mutateAsync({ name, body })}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          title={t("executionProfiles.deleteTitle", { name: removing.name })}
          confirmLabel={t("executionProfiles.delete")}
          onConfirm={() =>
            mutations.remove.mutateAsync(removing.name).then(
              () => undefined,
              () => t("executionProfiles.deleteFailed")
            )
          }
          onClose={() => setRemoving(undefined)}
        >
          {t("executionProfiles.deleteBody")}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function ProfilesView({
  profiles,
  release,
  standardLimits,
  onEdit,
  onRemove
}: {
  profiles: readonly ExecutionProfileView[];
  release: ExecutionProfileReleaseView | undefined;
  standardLimits: Limits;
  onEdit(profile: ExecutionProfileView): void;
  onRemove(profile: ExecutionProfileView): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4">
      {release?.networkRefusal ? (
        <Banner tone="info" data-testid="execution-profiles-network-refused">
          {t("executionProfiles.networkRefusedBanner")}
        </Banner>
      ) : null}
      {release?.networkWithoutSandboxedRuntime ? <UnsandboxedWarning /> : null}
      <List data-testid="execution-profiles">
        {profiles.map((profile) => (
          <ProfileRow
            key={profile.name}
            profile={profile}
            ceilings={ceilingsOfImage(release, profile.image, standardLimits)}
            unsandboxed={
              release?.networkWithoutSandboxedRuntime === true && profile.hosts.length > 0
            }
            onEdit={() => onEdit(profile)}
            onRemove={() => onRemove(profile)}
          />
        ))}
      </List>
      {profiles.every((profile) => profile.fromRelease) ? (
        <EmptyState layout="inline">{t("executionProfiles.empty")}</EmptyState>
      ) : null}
    </div>
  );
}

/** Shown wherever a profile with network is listed or written while the development switch is on. */
function UnsandboxedWarning() {
  const { t } = useTranslation();
  return (
    <Banner
      tone="warning"
      title={t("executionProfiles.unsandboxedTitle")}
      data-testid="execution-profiles-unsandboxed"
    >
      {t("executionProfiles.unsandboxed")}
    </Banner>
  );
}

/** Where a profile's boxes reach, in a few words. */
function networkWords(profile: ExecutionProfileView, t: Translate): string {
  if (profile.network.mode === "none") return t("executionProfiles.noNetwork");
  return profile.hosts.length === 1
    ? t("executionProfiles.hostsOne")
    : t("executionProfiles.hostsOther", { count: profile.hosts.length });
}

function ProfileRow({
  profile,
  ceilings,
  unsandboxed,
  onEdit,
  onRemove
}: {
  profile: ExecutionProfileView;
  /** The limits of its image: what a limit it leaves empty is. */
  ceilings: Limits;
  /** Its boxes have network and run without the sandboxed runtime: the development switch. */
  unsandboxed: boolean;
  onEdit(): void;
  onRemove(): void;
}) {
  const { t, locale } = useTranslation();
  return (
    <ListRow
      data-testid="execution-profile"
      data-name={profile.name}
      expandable
      title={<span className="font-mono">{profile.name}</span>}
      chips={
        profile.fromRelease ? (
          <Badge tone="neutral">{t("executionProfiles.fromRelease")}</Badge>
        ) : unsandboxed ? (
          <Badge tone="warning" data-testid="execution-profile-unsandboxed">
            {t("executionProfiles.unsandboxedBadge")}
          </Badge>
        ) : undefined
      }
      descriptionWraps
      description={[
        profile.image,
        networkWords(profile, t),
        t("executionProfiles.revision", { revision: profile.revision })
      ].join(" · ")}
      actionsVisible
      actions={
        profile.fromRelease ? undefined : (
          <>
            <IconButton
              size="sm"
              label={t("executionProfiles.editLabel", { name: profile.name })}
              onClick={onEdit}
            >
              <Pencil aria-hidden="true" />
            </IconButton>
            <IconButton
              size="sm"
              label={t("executionProfiles.deleteLabel", { name: profile.name })}
              onClick={onRemove}
            >
              <Trash2 aria-hidden="true" />
            </IconButton>
          </>
        )
      }
    >
      <div className="grid gap-3 px-2 pt-1 pb-3">
        {profile.fromRelease ? (
          <p className="text-caption text-muted-foreground">
            {t("executionProfiles.standardNote")}
          </p>
        ) : null}
        <KeyValueList>
          {profile.description ? (
            <KeyValue label={t("executionProfiles.detail.description")}>
              {profile.description}
            </KeyValue>
          ) : null}
          <KeyValue label={t("executionProfiles.detail.image")}>
            <span className="font-mono">{profile.image}</span>
          </KeyValue>
          {LIMIT_FIELDS.map(({ key }) => {
            const own = profile.limits[key];
            const value = own ?? ceilings[key];
            if (value === undefined) return null;
            const amount = say(t, limitAmount(key, value, locale));
            return (
              <KeyValue key={key} label={t(`executionProfiles.limitName.${key}`)}>
                {own === undefined
                  ? t("executionProfiles.detail.releaseLimit", { amount })
                  : amount}
              </KeyValue>
            );
          })}
          <KeyValue label={t("executionProfiles.detail.network")}>
            {profile.network.mode === "none"
              ? t("executionProfiles.networkNone")
              : t("executionProfiles.networkAllowlist")}
          </KeyValue>
          {profile.hosts.length > 0 ? (
            <KeyValue label={t("executionProfiles.detail.hosts")}>
              {/* A line breaks between two hosts before it breaks within one. */}
              <span className="flex flex-wrap gap-x-3 font-mono">
                {profile.hosts.map((host) => (
                  <span key={host} className="break-all">
                    {host}
                  </span>
                ))}
              </span>
            </KeyValue>
          ) : null}
          {MIRROR_KINDS.map((kind) =>
            profile.packages[kind] === undefined ? null : (
              <KeyValue key={kind} label={t(`executionProfiles.mirror.${kind}`)}>
                <span className="font-mono break-all">{profile.packages[kind]}</span>
              </KeyValue>
            )
          )}
          {profile.updatedAt === undefined ? null : (
            <KeyValue label={t("executionProfiles.detail.changed")}>
              {formatMomentShort(profile.updatedAt, locale)}
            </KeyValue>
          )}
        </KeyValueList>
      </div>
    </ListRow>
  );
}

/**
 * The form of one profile. What is wrong is said at its field: what the form can tell itself
 * before it is sent, and what the server refuses, by the reason and the limit, host or mirror
 * the refusal names.
 */
function ProfileDialog({
  profile,
  release,
  standardLimits,
  existingNames,
  onSave,
  onClose
}: {
  /** The profile that is edited; none for a new one. */
  profile: ExecutionProfileView | undefined;
  release: ExecutionProfileReleaseView | undefined;
  standardLimits: Limits;
  existingNames: readonly string[];
  onSave(name: string, body: ExecutionProfileInput): Promise<unknown>;
  onClose(): void;
}) {
  const { t, locale } = useTranslation();
  const creating = profile === undefined;
  const [form, setForm] = useState<ExecutionProfileForm>(() =>
    profile ? formOfProfile(profile, locale) : emptyForm(release)
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  // The ceilings are the chosen image's, and change with it.
  const ceilings = ceilingsOfImage(release, form.image, standardLimits);
  // Counts the refused attempts, so the first marked field is brought into view after each.
  const [refusedAttempts, setRefusedAttempts] = useState(0);
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusedAttempts === 0) return;
    const first = fields.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-field-error]'
    );
    first?.focus();
    first?.scrollIntoView?.({ block: "center" });
  }, [refusedAttempts]);

  const errorOf = (field: string) => {
    const message = errors[field];
    return message ? say(t, message) : undefined;
  };
  /** Changes the form and takes back what was said about the fields that changed. */
  const change = (next: Partial<ExecutionProfileForm>, ...changed: string[]) => {
    setForm((current) => ({ ...current, ...next }));
    if (changed.some((field) => errors[field]))
      setErrors((current) =>
        Object.fromEntries(Object.entries(current).filter(([field]) => !changed.includes(field)))
      );
  };
  const refuse = (found: FieldErrors): string => {
    const { form: whole, ...byField } = found;
    setErrors(byField);
    setRefusedAttempts((count) => count + 1);
    return whole ? say(t, whole) : t("executionProfiles.error.fields");
  };
  const submit = async (): Promise<string | undefined> => {
    const read = inputOfForm(form, {
      creating,
      ceilings,
      locale,
      existingNames,
      ...(profile ? { original: profile.limits } : {})
    });
    if (read.errors) return refuse(read.errors);
    setErrors({});
    try {
      await onSave(creating ? form.name.trim() : profile.name, read.input);
      return undefined;
    } catch (error) {
      return refuse(
        refusalErrors(
          error instanceof ApiError ? { reason: error.reason, details: error.details } : {},
          form,
          locale
        )
      );
    }
  };

  const images = [...new Set([...(release?.images ?? []), form.image])];
  const networkRefused = release?.networkRefusal !== undefined;
  const allowlist = form.network === "allowlist";

  return (
    <FormDialog
      open
      size="lg"
      data-testid="execution-profile-form"
      title={
        creating
          ? t("executionProfiles.createTitle")
          : t("executionProfiles.editTitle", { name: profile.name })
      }
      description={t("executionProfiles.dialogDescription")}
      submitLabel={creating ? t("executionProfiles.create") : t("executionProfiles.save")}
      onSubmit={submit}
      onClose={onClose}
    >
      <div ref={fields} className="grid min-w-0 gap-5">
        {creating ? (
          <Field
            label={t("executionProfiles.name")}
            hint={t("executionProfiles.nameHint")}
            error={errorOf("name")}
            required
          >
            <Input
              value={form.name}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="font-mono"
              onChange={(event) => change({ name: event.target.value }, "name")}
            />
          </Field>
        ) : null}
        <Field label={t("executionProfiles.descriptionField")} optional>
          <Textarea
            rows={2}
            maxLength={500}
            value={form.description}
            onChange={(event) => change({ description: event.target.value })}
          />
        </Field>
        <Field
          label={t("executionProfiles.image")}
          hint={t("executionProfiles.imageHint")}
          error={errorOf("image")}
        >
          <Select
            value={form.image}
            onChange={(event) =>
              // A limit's message named the ceiling of the image left.
              change(
                { image: event.target.value },
                "image",
                ...LIMIT_FIELDS.map(({ key }) => `limit.${key}`)
              )
            }
          >
            {images.map((image) => (
              <option key={image} value={image}>
                {image}
              </option>
            ))}
          </Select>
        </Field>

        <div className="grid gap-3" data-testid="execution-profile-limits">
          <div className="grid gap-1">
            <p className="text-label">{t("executionProfiles.limits")}</p>
            <p className="text-caption text-muted-foreground">
              {t("executionProfiles.limitsHint")}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {LIMIT_FIELDS.map(({ key }) => {
              const ceiling = ceilings[key];
              return (
                <Field
                  key={key}
                  data-limit={key}
                  label={t(`executionProfiles.limit.${key}`)}
                  hint={
                    ceiling === undefined
                      ? undefined
                      : t("executionProfiles.ceiling", {
                          ceiling: say(t, limitAmount(key, ceiling, locale))
                        })
                  }
                  error={errorOf(`limit.${key}`)}
                >
                  <Input
                    inputMode="decimal"
                    value={form.limits[key]}
                    onChange={(event) =>
                      change(
                        { limits: { ...form.limits, [key]: event.target.value } },
                        `limit.${key}`
                      )
                    }
                  />
                </Field>
              );
            })}
          </div>
        </div>

        <div className="grid gap-2">
          <RadioGroup
            label={t("executionProfiles.network")}
            value={form.network}
            onValueChange={(network) => change({ network }, "network", "allowlist")}
            options={[
              {
                value: "none",
                label: t("executionProfiles.networkNone"),
                description: t("executionProfiles.networkNoneHint")
              },
              {
                value: "allowlist",
                label: t("executionProfiles.networkAllowlist"),
                description: networkRefused
                  ? t("executionProfiles.networkRefused")
                  : t("executionProfiles.networkAllowlistHint"),
                disabled: networkRefused && !allowlist
              }
            ]}
          />
          {errors.network ? (
            <Banner
              tone="danger"
              data-testid="execution-profile-network-error"
              data-field-error
              tabIndex={-1}
            >
              {errorOf("network")}
            </Banner>
          ) : null}
        </div>

        {allowlist ? (
          <>
            <div className="grid gap-3" data-testid="execution-profile-allowlist">
              <div className="grid gap-1">
                <p className="text-label">{t("executionProfiles.allowlist")}</p>
                <p className="text-caption text-muted-foreground">
                  {t("executionProfiles.allowlistHint")}
                </p>
              </div>
              {form.rules.map((rule, index) => {
                const number = index + 1;
                const setRule = (next: Partial<typeof rule>, part: RulePart) =>
                  change(
                    {
                      rules: form.rules.map((row) =>
                        row.id === rule.id ? { ...row, ...next } : row
                      )
                    },
                    `rule.${rule.id}.${part}`,
                    "allowlist"
                  );
                return (
                  <div
                    key={rule.id}
                    className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-start gap-2"
                    data-testid="execution-profile-rule"
                  >
                    <Field
                      label={t("executionProfiles.hostNumbered", { number })}
                      error={errorOf(`rule.${rule.id}.host`)}
                    >
                      <Input
                        value={rule.host}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoComplete="off"
                        className="font-mono"
                        maxLength={256}
                        placeholder={t("executionProfiles.hostPlaceholder")}
                        onChange={(event) => setRule({ host: event.target.value }, "host")}
                      />
                    </Field>
                    <Field
                      label={t("executionProfiles.port")}
                      error={errorOf(`rule.${rule.id}.port`)}
                    >
                      <Input
                        inputMode="numeric"
                        value={rule.port}
                        placeholder="443"
                        aria-label={t("executionProfiles.portNumbered", { number })}
                        onChange={(event) => setRule({ port: event.target.value }, "port")}
                      />
                    </Field>
                    {/* Beside the fields, under the line their labels stand on. */}
                    <div className="pt-6.5">
                      <IconButton
                        label={t("executionProfiles.removeHost", { number })}
                        disabled={form.rules.length === 1 && rule.host === "" && rule.port === ""}
                        onClick={() =>
                          change(
                            {
                              rules:
                                form.rules.length === 1
                                  ? [newRule()]
                                  : form.rules.filter((row) => row.id !== rule.id)
                            },
                            `rule.${rule.id}.host`,
                            `rule.${rule.id}.port`
                          )
                        }
                      >
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                );
              })}
              {errors.allowlist ? (
                <Banner
                  tone="danger"
                  data-testid="execution-profile-allowlist-error"
                  data-field-error
                  tabIndex={-1}
                >
                  {errorOf("allowlist")}
                </Banner>
              ) : null}
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={form.rules.length >= 256}
                  onClick={() => change({ rules: [...form.rules, newRule()] }, "allowlist")}
                >
                  <Plus aria-hidden="true" />
                  {t("executionProfiles.addHost")}
                </Button>
              </div>
              <Banner
                tone="info"
                title={t("executionProfiles.allowlistScopeTitle")}
                data-testid="execution-profile-allowlist-scope"
              >
                {t("executionProfiles.allowlistScope")}
              </Banner>
              {release?.networkWithoutSandboxedRuntime ? <UnsandboxedWarning /> : null}
              <Banner
                tone="info"
                title={t("executionProfiles.republishTitle")}
                data-testid="execution-profile-republish"
              >
                {t("executionProfiles.republish")}
              </Banner>
            </div>

            <div className="grid gap-3" data-testid="execution-profile-mirrors">
              <div className="grid gap-1">
                <p className="text-label">{t("executionProfiles.mirrors")}</p>
                <p className="text-caption text-muted-foreground">
                  {t("executionProfiles.mirrorsHint")}
                </p>
              </div>
              {MIRROR_KINDS.map((kind) => (
                <Field
                  key={kind}
                  label={t(`executionProfiles.mirror.${kind}`)}
                  hint={t("executionProfiles.mirrorHint")}
                  error={errorOf(`mirror.${kind}`)}
                  optional
                >
                  <Input
                    type="url"
                    value={form.mirrors[kind]}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    className="font-mono"
                    maxLength={2048}
                    placeholder={t(`executionProfiles.mirrorPlaceholder.${kind}`)}
                    onChange={(event) =>
                      change(
                        { mirrors: { ...form.mirrors, [kind]: event.target.value } },
                        `mirror.${kind}`,
                        "allowlist"
                      )
                    }
                  />
                </Field>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </FormDialog>
  );
}
