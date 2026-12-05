import { ShieldAlert, ShieldX } from "lucide-react";
import type { ReactNode } from "react";
import {
  Badge,
  Banner,
  Chip,
  EmptyState,
  KeyValue,
  KeyValueList,
  List,
  ListRow,
  Page,
  PageHeader,
  PageOutline,
  ReadView,
  ScopeChip,
  Section,
  type Read
} from "@work-shape/catalyst-ui";
import type { GuardrailHits, GuardrailHitView } from "@work-shape/catalyst-api-client";
import { GUARDRAIL_CHECKABLE_FIELDS } from "@work-shape/catalyst-core";
import { formatMomentShort } from "../../shared/locale-format";
import {
  useTranslation,
  type TranslationContextValue,
  type TranslationKey
} from "../../shared/i18n";
import { useInboxItemKindLookup } from "../../chat/inbox/inbox-item-kinds";
import { CopyIdItem } from "../copy-id-item";
import { usePageShown } from "./asset-editor-shell";
import type { BuildAssetViewProps } from "./build-asset-kind";
import { opensHere } from "../apps/app-header";
import { opensAssets, type BuildKind } from "./build-asset-kind";
import { AssetPlaceRow } from "./asset-place";
import { useBuildNavigation } from "../../shared/build-route";
import {
  GUARDRAIL_HIT_LABELS,
  GUARDRAIL_OUTCOME_VIEWS,
  guardrailFactsOfView,
  readGuardrail,
  type GuardrailScope
} from "./guardrail-model";
import {
  WorkspaceNames,
  useGuardrailRunSentence,
  type WorkspaceNameOf
} from "./guardrail-run-line";
import type { GuardrailHitsRead, GuardrailSource } from "./guardrail-source";

/**
 * The kind of what a guardrail checks, in words: the Inbox's name for a kind of request, the
 * Build area's for a kind of asset, and the kind's id where neither knows it.
 */
function useSubjectLabel(kinds: readonly BuildKind[]): (event: string, kind: string) => ReactNode {
  const { t } = useTranslation();
  const lookup = useInboxItemKindLookup();
  return (event, kind) => {
    if (event === "approval_request.before_create") {
      return t(lookup(kind)?.label ?? "inbox.kindUnknown");
    }
    const built = kinds.find((candidate) => candidate.kind === kind);
    return built ? t(built.label) : <code className="font-mono text-code">{kind}</code>;
  };
}

/**
 * The page of one Guardrail: what it checks and when, what a hit does, and the newest hits.
 * The page changes nothing: release config defines the floor, and further Guardrails are
 * written with the CLI or the Build Agent until Build authors them (EW-6b).
 */
export function GuardrailPage({
  page,
  back,
  asset,
  kinds,
  source,
  shareItem
}: BuildAssetViewProps & { source: GuardrailSource }) {
  const { t } = useTranslation();
  usePageShown(page, "asset");
  const hits = source.useHits(asset.name);
  const subjectLabel = useSubjectLabel(kinds);
  const runSentence = useGuardrailRunSentence();
  const guardrail = readGuardrail(asset.config);
  const outcome = GUARDRAIL_OUTCOME_VIEWS[guardrail.outcome];
  const scope: GuardrailScope =
    asset.scope.kind === "workspace"
      ? { kind: "workspace", workspaceId: asset.scope.workspaceId }
      : { kind: "instance" };
  const facts = guardrailFactsOfView(guardrail, scope);
  const code = (value: string) => <code className="font-mono text-code">{value}</code>;
  const sections = (
    nameOf: WorkspaceNameOf
  ): {
    id: string;
    label: string;
    description: string;
    count?: number;
    body: ReactNode;
  }[] => [
    {
      id: "check",
      label: t("guardrails.checkTitle"),
      description: t("guardrails.checkDescription"),
      body: (
        <>
          <KeyValueList>
            <KeyValue label={t("guardrails.whenItRuns")}>
              <span data-guardrail-runs="">{runSentence(facts, nameOf)}</span>
            </KeyValue>
            <KeyValue label={t("guardrails.appliesTo")}>
              {guardrail.appliesTo === undefined
                ? t("guardrails.appliesToEvery")
                : subjectLabel(guardrail.event, guardrail.appliesTo)}
            </KeyValue>
            {guardrail.operation ? (
              <KeyValue label={t("guardrails.filterOperation")}>
                {code(guardrail.operation)}
              </KeyValue>
            ) : null}
            {guardrail.origin ? (
              <KeyValue label={t("guardrails.filterOrigin")}>{code(guardrail.origin)}</KeyValue>
            ) : null}
            {guardrail.agent ? (
              <KeyValue label={t("guardrails.filterAgent")}>{code(guardrail.agent)}</KeyValue>
            ) : null}
            <KeyValue label={t("guardrails.checkKind")}>
              {t(
                guardrail.checkKind === "pattern"
                  ? "guardrails.checkPattern"
                  : "guardrails.checkModelJudge"
              )}
            </KeyValue>
            {guardrail.pattern ? (
              <KeyValue label={t("guardrails.pattern")} foldable>
                <code className="font-mono text-code break-all">{guardrail.pattern}</code>
              </KeyValue>
            ) : null}
            {guardrail.fields ? (
              <KeyValue label={t("guardrails.checkedFields")}>
                {guardrail.fields.join(", ")}
              </KeyValue>
            ) : null}
            <KeyValue label={t("guardrails.onHit")}>
              <div className="grid justify-items-start gap-1">
                <Badge tone={outcome.tone} dot>
                  {t(outcome.label)}
                </Badge>
                <span className="text-caption text-muted-foreground">{t(outcome.text)}</span>
              </div>
            </KeyValue>
            {guardrail.description ? (
              <KeyValue label={t("guardrails.descriptionLabel")} foldable>
                {guardrail.description}
              </KeyValue>
            ) : null}
            {guardrail.instruction ? (
              <KeyValue label={t("guardrails.rule")} foldable>
                <span className="whitespace-pre-line">{guardrail.instruction}</span>
              </KeyValue>
            ) : null}
          </KeyValueList>
        </>
      )
    },
    {
      id: "hits",
      label: t("guardrails.hitsTitle"),
      description: t("guardrails.hitsDescription"),
      count: hits.status === "ready" ? hits.hits.items.length : undefined,
      body: (
        <GuardrailHitList
          read={hits}
          kinds={kinds}
          subjectLabel={subjectLabel}
          guardrailName={asset.name}
        />
      )
    }
  ];

  return <WorkspaceNames>{(nameOf) => render(nameOf)}</WorkspaceNames>;

  function render(nameOf: WorkspaceNameOf) {
    const shown = sections(nameOf);
    return (
      <Page
        width="narrow"
        ref={page.ref}
        header={
          <PageHeader
            variant="detail"
            back={back}
            title={guardrail.title ?? asset.name}
            description={guardrail.description}
            state={
              <Badge tone={outcome.tone} dot>
                {t(outcome.label)}
              </Badge>
            }
            menu={
              <>
                {shareItem}
                <CopyIdItem id={asset.name} />
              </>
            }
          />
        }
        outline={
          <PageOutline
            belowHeader
            items={shown.map(({ id, label, count }) => ({ id, label, count }))}
          />
        }
      >
        {page.above}
        {/* The first line of the content starts where the outline does. */}
        <div className="grid min-w-0 content-start pt-5">
          <AssetPlaceRow>
            <ScopeChip
              size="sm"
              scope={scope.kind === "instance" ? "instance" : "workspace"}
              name={scopeLabel(scope, nameOf, t)}
            />
          </AssetPlaceRow>
          <Banner layout="line" className="mb-4" data-build-read-only="">
            {t("guardrails.description")}
          </Banner>
          {shown.map((section) => (
            <Section
              key={section.id}
              id={section.id}
              layout="stacked"
              title={section.label}
              description={section.description}
              count={section.count}
            >
              {section.body}
            </Section>
          ))}
        </div>
      </Page>
    );
  }
}

/**
 * Where the guardrail sits, in the words of the place ladder: "Alle" for the instance, or its
 * workspace by name where it is known. A guardrail never sits in a Personal Workspace.
 */
function scopeLabel(
  scope: GuardrailScope,
  nameOf: WorkspaceNameOf,
  t: (key: TranslationKey, values?: Record<string, string>) => string
): string {
  if (scope.kind === "instance") return t("build.placeAll");
  return nameOf(scope.workspaceId) ?? t("build.placeOtherWorkspace");
}

type Translate = TranslationContextValue["t"];

/** When a hit was checked, by its before-event. */
const HIT_MOMENTS: Record<string, TranslationKey> = {
  "asset.before_write": "guardrails.hitAtWrite",
  "operation.before_call": "guardrails.hitAtCall",
  "app.before_publish": "guardrails.hitAtPublish",
  "agent.before_publish": "guardrails.hitAtPublish",
  "skill.before_publish": "guardrails.hitAtPublish",
  "workflow.before_publish": "guardrails.hitAtPublish",
  "data_store.before_publish": "guardrails.hitAtPublish",
  "form_page.before_publish": "guardrails.hitAtPublish",
  "approval_request.before_create": "guardrails.hitAtApprovalRequest"
};

/**
 * The causes `guardrail-runner.ts` gives where a check could not read or judge the content, in
 * its sentence `Check '<id>' <cause>.`, which may end in " Try again later.".
 */
const UNCHECKED_CAUSES: readonly RegExp[] = [
  /^could not read content longer than \d+ characters$/u,
  /^could not judge a file that is no text$/u,
  /^did not answer within \d+ seconds$/u,
  /^could not run because the model usage limit of this instance is reached$/u,
  /^could not be evaluated$/u
];

/**
 * Why a hit was kept, in the reader's words. The stored reason is quoted in its own words, as a
 * refusal quotes a rule's reason, unless it is exactly one of the platform's own sentences of
 * `guardrail-runner.ts`, which name the guardrail by its id: a pattern without a reason of its
 * own matched one of the event's fields, or the check could not read or judge the content.
 * Those are said anew in the reader's language.
 */
function hitReason(message: string, guardrailName: string, event: string, t: Translate): string {
  if (message === "") return t("guardrails.hitUnevaluated");
  const fields =
    Object.entries(GUARDRAIL_CHECKABLE_FIELDS).find(([name]) => name === event)?.[1] ?? [];
  if (
    fields.some(
      (field) => message === `The ${field} matches the pattern of guardrail '${guardrailName}'.`
    )
  ) {
    return t("guardrails.hitPatternMatched");
  }
  const unchecked = `Check '${guardrailName}' `;
  if (message.startsWith(unchecked)) {
    const cause = /^(.*?)\.(?: Try again later\.)?$/u.exec(message.slice(unchecked.length))?.[1];
    if (cause !== undefined && UNCHECKED_CAUSES.some((known) => known.test(cause))) {
      return t("guardrails.hitUnevaluated");
    }
  }
  return t("guardrails.hitReason", { reason: message });
}

/**
 * How often the guardrail fired, by period, and the newest hits, the newest first: on what, why,
 * and when. A hit on an asset of the Build area links it. No hit names a person: hits are
 * counted by rule and period, never listed by person (works-council co-determination, §87(1)
 * no. 6 BetrVG).
 */
function GuardrailHitList({
  read,
  kinds,
  subjectLabel,
  guardrailName
}: {
  read: GuardrailHitsRead;
  kinds: readonly BuildKind[];
  subjectLabel(event: string, kind: string): ReactNode;
  guardrailName: string;
}) {
  const { locale, t } = useTranslation();
  const { href, open } = useBuildNavigation();
  const hits: Read<GuardrailHits> =
    read.status === "ready"
      ? { status: "ready", data: read.hits }
      : read.status === "failed"
        ? { status: "error", retry: read.retry }
        : { status: "loading" };
  return (
    <ReadView
      read={hits}
      error={(read.status === "failed" ? read.message : undefined) ?? t("guardrails.hitsFailed")}
    >
      {({ items, hasMore, counts }) => {
        // Hits on people's chat messages are counted, never listed (GR-4).
        const countedOnly = items.length === 0 && counts.last30Days > 0;
        if (items.length === 0 && !countedOnly) {
          return <EmptyState layout="inline">{t("guardrails.hitsEmpty")}</EmptyState>;
        }
        return (
          <>
            <KeyValueList className="pb-3" data-guardrail-hit-counts="">
              <KeyValue label={t("guardrails.hitsLast7Days")}>{counts.last7Days}</KeyValue>
              <KeyValue label={t("guardrails.hitsLast30Days")}>{counts.last30Days}</KeyValue>
            </KeyValueList>
            {countedOnly ? (
              <p className="text-caption text-muted-foreground" data-guardrail-hits-counted-only="">
                {t("guardrails.hitsCountedOnly")}
              </p>
            ) : null}
            <List aria-label={t("guardrails.hitsTitle")} hidden={countedOnly}>
              {items.map((hit: GuardrailHitView) => {
                const view = GUARDRAIL_OUTCOME_VIEWS[hit.outcome];
                const Icon = hit.outcome === "block" ? ShieldX : ShieldAlert;
                const kind = kinds.find((candidate) => candidate.kind === hit.subjectKind);
                const place =
                  kind && hit.subjectName !== undefined && opensAssets(kind)
                    ? { kindPath: kind.path, name: hit.subjectName }
                    : undefined;
                return (
                  <ListRow
                    key={hit.id}
                    data-guardrail-hit={hit.outcome}
                    data-guardrail-hit-converted-from={hit.convertedFrom}
                    data-guardrail-hit-subject={hit.subjectName}
                    leading={<Icon aria-hidden="true" className="size-4 text-muted-foreground" />}
                    title={
                      hit.subjectKind === "operation" && hit.subjectName !== undefined
                        ? t("guardrails.subjectOperation", { name: hit.subjectName })
                        : hit.subjectTitle !== undefined
                          ? // An asset is named by its title; its name stays in the link to its page.
                            hit.subjectTitle
                          : // Without a readable title (deleted, unreadable, never created) the kind
                            // names it; the internal name is no title for a person.
                            subjectLabel(hit.event, hit.subjectKind)
                    }
                    chips={
                      <>
                        {hit.subjectTitle !== undefined && hit.subjectKind !== "operation" ? (
                          <Chip>{subjectLabel(hit.event, hit.subjectKind)}</Chip>
                        ) : null}
                        <Badge tone={view.tone} size="sm">
                          {t(
                            hit.convertedFrom === "require_approval"
                              ? "guardrails.hitBlockedApprovalCouldNotWait"
                              : GUARDRAIL_HIT_LABELS[hit.outcome]
                          )}
                        </Badge>
                      </>
                    }
                    link={
                      place ? (
                        <a
                          href={href(place)}
                          onClick={(event) => {
                            if (opensHere(event)) {
                              event.preventDefault();
                              open(place);
                            }
                          }}
                        />
                      ) : undefined
                    }
                    // Why, then when it was checked. Unchecked content has no moment of its own.
                    description={
                      hit.message === ""
                        ? t("guardrails.hitUnevaluated")
                        : `${hitReason(hit.message, guardrailName, hit.event, t)} ${t(
                            HIT_MOMENTS[hit.event] ?? "guardrails.hitAtUnknownEvent"
                          )}`
                    }
                    descriptionWraps
                    time={formatMomentShort(hit.createdAt, locale)}
                  />
                );
              })}
            </List>
            {hasMore ? (
              <p className="pt-2 text-caption text-muted-foreground">
                {t("guardrails.hitsMore", { count: items.length })}
              </p>
            ) : null}
          </>
        );
      }}
    </ReadView>
  );
}
