import { useMemo, useState } from "react";
import { CalendarClock, Trash2, UserRoundCog } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, listAll, type AdministeredUser } from "@work-shape/catalyst-api-client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Field,
  FormNotice,
  ReadView,
  Select,
  SkeletonList,
  readOf
} from "@work-shape/catalyst-ui";
import { createScheduledStartsSource } from "../../chat/scheduled/scheduled-source";
import { scheduleLine, type WithheldScheduledStart } from "../../chat/scheduled/scheduled-model";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import { personName } from "../../shared/person-name";
import { useInstance } from "../../shared/api/instance";

/** How many of a person's starts one read asks for; the card reads them to the end. */
const PAGE_SIZE = 50;

/**
 * Users > a deactivated person: the scheduled prompts they own. They are paused and run as
 * nobody; an instance admin hands each to another person, who gets it paused, or deletes it.
 * The admin never reads their wording: a row names its agent, schedule and workspace. One in the
 * person's Personal Workspace can only be deleted. The server decides who may take one: an active
 * member of its workspace who may use its agent.
 */
export function OwnerScheduledStartsCard({
  owner,
  people
}: {
  owner: AdministeredUser;
  /** The accounts of the instance, to choose the new owner from. */
  people: readonly AdministeredUser[];
}) {
  const { t, locale } = useTranslation();
  const { client, keys } = useInstance();
  const source = useMemo(() => createScheduledStartsSource(client), [client]);
  const queryClient = useQueryClient();
  const starts = useQuery({
    queryKey: keys.scheduledStarts.ownedBy(owner.id),
    queryFn: ({ signal }) =>
      listAll((paging) =>
        source.listOwnedBy(
          owner.id,
          { ...paging, limit: Math.min(paging.limit, PAGE_SIZE) },
          signal
        )
      )
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.scheduledStarts.all() });
  const handover = useMutation({
    mutationFn: (input: { start: WithheldScheduledStart; ownerUserId: string }) =>
      source.handover(input.start.id, input.ownerUserId),
    onSuccess: refresh
  });
  const remove = useMutation({
    mutationFn: (start: WithheldScheduledStart) => source.remove(start.id),
    onSuccess: refresh
  });
  const [handing, setHanding] = useState<WithheldScheduledStart>();
  const [newOwner, setNewOwner] = useState("");
  const [deleting, setDeleting] = useState<WithheldScheduledStart>();
  const [done, setDone] = useState<string>();
  const candidates = people.filter(
    (person) => person.id !== owner.id && person.status === "active"
  );

  return (
    <Card data-testid="owner-scheduled-starts">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarClock size={17} aria-hidden="true" />
          {t("scheduled.handover.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 p-4 pt-2">
        <p className="text-sm text-muted-foreground">{t("scheduled.handover.description")}</p>
        <ReadView
          read={readOf(starts)}
          error={t("scheduled.handover.listFailed")}
          loading={<SkeletonList rows={2} />}
          empty={<p className="text-sm text-muted-foreground">{t("scheduled.handover.none")}</p>}
        >
          {(listed) => (
            <ul aria-label={t("scheduled.handover.title")} className="grid gap-2">
              {listed.map((start) => {
                const schedule = scheduleLine(start, { t, locale });
                return (
                  <li
                    key={start.id}
                    className="flex flex-wrap items-center gap-3 rounded-md border bg-card p-3 text-sm"
                  >
                    <div className="grid min-w-0 flex-1 gap-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <strong className="truncate font-medium">{start.agentName}</strong>
                        <Badge tone="neutral">{t("scheduled.paused")}</Badge>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {`${schedule} · ${t(
                          start.workspaceKind === "personal"
                            ? "scheduled.handover.personal"
                            : "scheduled.handover.shared"
                        )}`}
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-2">
                      {start.workspaceKind === "shared" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            handover.reset();
                            setDone(undefined);
                            setNewOwner("");
                            setHanding(start);
                          }}
                        >
                          <UserRoundCog size={15} aria-hidden="true" />
                          {t("scheduled.handover.action")}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={t("scheduled.handover.deleteLabel", {
                          agent: start.agentName,
                          schedule
                        })}
                        onClick={() => {
                          remove.reset();
                          setDone(undefined);
                          setDeleting(start);
                        }}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </ReadView>
        {done ? <FormNotice tone="success">{done}</FormNotice> : null}
      </CardContent>
      <ConfirmDialog
        open={handing !== undefined}
        tone="primary"
        title={t("scheduled.handover.dialogTitle")}
        confirmLabel={t("scheduled.handover.action")}
        confirmDisabled={newOwner === ""}
        onConfirm={() => {
          if (!handing || newOwner === "") return;
          const name = personName(
            candidates.find((person) => person.id === newOwner)?.displayLabel,
            t
          );
          return handover.mutateAsync({ start: handing, ownerUserId: newOwner }).then(
            () => {
              setDone(t("scheduled.handover.done", { name }));
            },
            (error: unknown) => t(handoverRefusal(error))
          );
        }}
        onClose={() => setHanding(undefined)}
      >
        <div className="grid gap-3">
          <p>{t("scheduled.handover.dialogBody")}</p>
          <Field label={t("scheduled.handover.newOwner")}>
            <Select value={newOwner} onChange={(event) => setNewOwner(event.target.value)}>
              <option value="">{t("scheduled.handover.choose")}</option>
              {candidates.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.email
                    ? `${personName(person.displayLabel, t)} (${person.email})`
                    : personName(person.displayLabel, t)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting !== undefined}
        title={t("scheduled.deleteTitle")}
        confirmLabel={t("scheduled.delete")}
        onConfirm={() => {
          if (!deleting) return;
          return remove.mutateAsync(deleting).then(
            () => {
              setDone(t("scheduled.handover.deleted"));
            },
            () => t("scheduled.deleteFailed")
          );
        }}
        onClose={() => setDeleting(undefined)}
      >
        <p>{t("scheduled.handover.deleteBody")}</p>
      </ConfirmDialog>
    </Card>
  );
}

/** Why a handover was refused, in the admin's words: the server names who may not take it. */
function handoverRefusal(error: unknown): TranslationKey {
  if (error instanceof ApiError && error.status === 403) return "scheduled.handover.noRights";
  if (error instanceof ApiError && error.status === 404) return "scheduled.handover.notMember";
  if (error instanceof ApiError && error.status === 409) return "scheduled.handover.personalOnly";
  return "scheduled.handover.failed";
}
