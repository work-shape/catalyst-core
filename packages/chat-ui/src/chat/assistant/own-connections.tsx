import type { PersonalConnections, SafeConfig } from "@work-shape/catalyst-api-client";
import {
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ServiceMark,
  Switch
} from "@work-shape/catalyst-ui";
import { Plug } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../shared/i18n";
import { offerText } from "../../studio/build-area/connection-typed-model";
import { markArt } from "../../studio/build-area/my-connections-model";
import {
  ownConnectionRows,
  withOwnConnectionSwitched,
  type OwnConnectionRow
} from "./own-connections-model";

/**
 * What the switch starts from, in a chat only its person reads: the person's own Connections,
 * what the chat's agent lets in, and the names the chat holds switched off (none for a new one).
 */
export interface OwnConnectionsSource {
  connections: PersonalConnections["connections"] | undefined;
  agent: SafeConfig["agents"][number]["personalConnections"];
  off: readonly string[];
}

export interface OwnConnectionsModel {
  rows: readonly OwnConnectionRow[];
  switchConnection(name: string, on: boolean): void;
  /**
   * The names a message carries as `personalConnectionsOff`: the list as the person left it,
   * or nothing while they changed none, and the chat keeps its own.
   */
  offToSend(): string[] | undefined;
}

/**
 * The switch of one chat. A pane lives for one conversation, so a change goes with it: the
 * message that follows writes it to the chat, whose thread then holds it.
 */
export function useOwnConnectionsModel(
  source: OwnConnectionsSource | undefined
): OwnConnectionsModel | undefined {
  const [changed, setChanged] = useState<string[]>();
  // A send right after a switch reads the list as it stands, not as the last render held it.
  const changedRef = useRef<string[] | undefined>(undefined);
  const applies = source !== undefined;
  const connections = source?.connections;
  const agent = source?.agent;
  const off = changed ?? source?.off;
  const offRef = useRef(off);
  offRef.current = off;

  const switchConnection = useCallback((name: string, on: boolean) => {
    const next = withOwnConnectionSwitched(changedRef.current ?? offRef.current ?? [], name, on);
    changedRef.current = next;
    setChanged(next);
  }, []);
  const offToSend = useCallback(() => (applies ? changedRef.current : undefined), [applies]);

  return useMemo(
    () =>
      applies
        ? {
            rows: ownConnectionRows({ connections, agent, off: off ?? [] }),
            switchConnection,
            offToSend
          }
        : undefined,
    [agent, applies, connections, off, offToSend, switchConnection]
  );
}

const OwnConnectionsContext = createContext<OwnConnectionsModel | undefined>(undefined);

export const OwnConnectionsProvider = OwnConnectionsContext.Provider;

/**
 * The composer's control of the person's own Connections: a quiet trigger that counts those
 * on, and a list that switches each off for this chat. Nothing where the chat is not the
 * person's alone, they connected none, or its agent lets none in.
 */
export function OwnConnectionsSwitch() {
  const model = useContext(OwnConnectionsContext);
  const { locale, t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!model || model.rows.length === 0) {
    return null;
  }
  const { rows } = model;
  const onCount = rows.filter((row) => row.on).length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors",
            "hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40",
            open && "bg-accent text-accent-foreground"
          )}
          title={t("ownConnectionsTitle")}
          aria-label={t("ownConnectionsSummary", { on: onCount, count: rows.length })}
          data-own-connections={onCount}
        >
          <Plug size={14} className={cn("shrink-0", onCount === 0 && "opacity-50")} aria-hidden />
          {/* All on, the count alone; with one off, how many of them still are. */}
          <span className="tabular-nums">
            {onCount === rows.length ? onCount : `${onCount}/${rows.length}`}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        aria-label={t("ownConnectionsTitle")}
        className="grid gap-0.5 p-1.5"
      >
        <div className="grid gap-0.5 px-2 pb-1.5 pt-1">
          <p className="text-sm font-medium">{t("ownConnectionsTitle")}</p>
          <p className="text-xs leading-4 text-muted-foreground">{t("ownConnectionsHint")}</p>
        </div>
        {rows.map((row) => {
          const service =
            row.serviceTitle === undefined ? undefined : offerText(row.serviceTitle, locale);
          return (
            <div
              key={row.name}
              className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-md px-2 py-1"
              data-own-connection={row.name}
            >
              <ServiceMark
                name={service || row.title}
                showName={false}
                className={cn("transition-opacity", !row.on && "opacity-50")}
                {...markArt(row.mark)}
              />
              <span className="grid min-w-0 flex-1">
                <span className={cn("truncate text-sm", !row.on && "text-muted-foreground")}>
                  {row.title}
                </span>
                {row.account ? (
                  <span className="truncate text-xs text-muted-foreground">{row.account}</span>
                ) : null}
              </span>
              <Switch
                checked={row.on}
                aria-label={t("ownConnectionsSwitch", { title: row.title })}
                onCheckedChange={(on) => model.switchConnection(row.name, on)}
              />
            </div>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
