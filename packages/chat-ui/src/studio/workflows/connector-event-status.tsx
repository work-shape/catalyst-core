import { cn } from "@work-shape/catalyst-ui";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import type { ConnectorEventWatchView } from "./workflow-views";

const STATE_SENTENCES: Readonly<
  Record<Exclude<ConnectorEventWatchView["state"], "settling">, TranslationKey>
> = {
  starting: "workflows.watch.starting",
  watching: "workflows.watch.watching",
  paused: "workflows.watch.paused",
  failing: "workflows.watch.failing"
};

/** The dot before each line: the warning tint where a watch waits for a person. */
const DOTS: Readonly<Record<ConnectorEventWatchView["state"], string>> = {
  starting: "bg-muted-foreground",
  watching: "bg-success",
  settling: "bg-success",
  paused: "bg-warning",
  failing: "bg-warning"
};

/**
 * One quiet line per watch of the Workflow for events of a Connection: the Connection by name
 * and how the watch stands, in the reader's language. It never shows what the outside system
 * answered; a watch that needs a person says what to do.
 */
export function ConnectorEventStatus({ watches }: { watches: readonly ConnectorEventWatchView[] }) {
  const { t } = useTranslation();
  if (watches.length === 0) return null;
  return (
    <ul
      aria-label={t("workflows.watch.list")}
      className="grid shrink-0 gap-1 border-b px-(--layout-gutter) py-2"
      data-connector-event-watches=""
    >
      {watches.map((watch) => {
        const values = { connection: watch.connection, count: watch.settling };
        // A settling watch that counts nothing settling says it watches, never "0 new items".
        const sentence =
          watch.state === "settling" && watch.settling > 0
            ? t(
                watch.settling === 1 ? "workflows.watch.settlingOne" : "workflows.watch.settling",
                values
              )
            : t(STATE_SENTENCES[watch.state === "settling" ? "watching" : watch.state], values);
        const needsPerson = watch.state === "paused" || watch.state === "failing";
        return (
          <li
            key={watch.id}
            data-connector-event-watch={watch.state}
            className={cn(
              "flex items-center gap-2 text-caption",
              needsPerson ? "text-foreground" : "text-muted-foreground"
            )}
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", DOTS[watch.state])}
            />
            <span className="min-w-0 break-words">{sentence}</span>
          </li>
        );
      })}
    </ul>
  );
}
