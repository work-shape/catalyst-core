import { useEffect, useMemo, useRef, useState } from "react";
import {
  Banner,
  Button,
  type FlowGraph,
  type FlowInsertPlace,
  type FlowInsertPoints
} from "@work-shape/catalyst-ui";
import {
  WorkflowCanvas as Canvas,
  useStepSelection,
  type WorkflowStepRunView,
  type WorkflowStepView
} from "@work-shape/catalyst-workflow-ui/internal";
import { useTranslation } from "../../shared/i18n";
import { DeleteStepDialog, StepMenu, stepMovable } from "./step-actions";
import { findStep, heldIds, type StepPlace, type WorkflowManifest } from "./step-edits";
import { stepExtras } from "./step-extras";
import { StepPalette } from "./step-palette";
import { StepSettings, StepSettingsBar } from "./step-settings";
import type { Translate } from "./step-settings-parts";
import type { StepPinControl } from "./step-pin";
import type { WorkflowEdit } from "./workflow-draft";
import type { WorkflowEditing } from "./workflow-editing";
import { WorkflowUi } from "./workflow-ui";
import type { WorkflowView } from "./workflow-views";

/** Where a step goes when it is put at a place of the canvas (workflow-canvas 9.6). */
export function stepPlaceOf(place: FlowInsertPlace): StepPlace {
  switch (place.kind) {
    case "edge":
      return { kind: "after", step: place.source };
    case "exit": {
      // An exit of a condition further down a chain names that condition before its path.
      const split = place.exitId.lastIndexOf(":");
      return split < 0
        ? { kind: "first", block: place.nodeId, path: place.exitId }
        : {
            kind: "first",
            block: place.exitId.slice(0, split),
            path: place.exitId.slice(split + 1)
          };
    }
    case "end":
      return { kind: "last", block: place.groupId };
  }
}

/** The step a place is named by: the step before it, the condition or the block. */
const anchorOf = (place: FlowInsertPlace) =>
  place.kind === "edge" ? place.source : place.kind === "exit" ? place.nodeId : place.groupId;

/**
 * The places of the canvas where a step can be added or a moving step put, for a draft edited
 * by hand. A place is offered only where the draft holds what names it; the end of a parallel
 * block is no place, as its paths have no end in common. While a step moves, no place beside
 * it or inside it is offered.
 */
export function editPlaces(
  graph: FlowGraph,
  manifest: WorkflowManifest,
  moving: string | undefined,
  t: Translate
): Pick<FlowInsertPoints, "shows"> & { words(place: FlowInsertPlace, adding: boolean): string } {
  const held = new Set(
    moving === undefined ? [] : heldIds(findStep(manifest, moving) ?? { id: moving })
  );
  const title = (id: string) =>
    graph.nodes.find((node) => node.id === id)?.title ??
    graph.groups?.find((group) => group.id === id)?.title ??
    id;
  return {
    shows(place) {
      const anchor = anchorOf(place);
      if (findStep(manifest, anchor) === undefined || held.has(anchor)) return false;
      if (place.kind === "edge" && place.target === moving) return false;
      if (place.kind === "end") {
        return graph.groups?.find((group) => group.id === place.groupId)?.kind !== "parallel";
      }
      return true;
    },
    words(place, adding) {
      return place.kind === "edge"
        ? t(adding ? "workflows.place.addAfter" : "workflows.place.after", {
            name: title(place.source)
          })
        : place.kind === "exit"
          ? t(adding ? "workflows.place.addOnExit" : "workflows.place.onExit", {
              path:
                graph.nodes
                  .find((node) => node.id === place.nodeId)
                  ?.exits?.find((exit) => exit.id === place.exitId)?.label ?? place.exitId
            })
          : t(adding ? "workflows.place.addAtEnd" : "workflows.place.atEnd", {
              name: title(place.groupId)
            });
    }
  };
}

/**
 * A Workflow on the canvas of its page. A reader who may write it sees the draft with what is
 * not saved, and adds, moves, deletes and sets its steps there; for everyone else it is only
 * drawn. A run is drawn by the run's own page.
 */
export function WorkflowCanvas({
  workflow,
  onOpenChild,
  editing,
  edit,
  pins
}: {
  /** The Workflow, once its record arrived. */
  workflow: WorkflowView | undefined;
  /**
   * Editing by hand, for a reader who may write the Workflow: the canvas draws the draft with
   * what is not saved and marks what differs from the published revision; a step's panel has
   * its Settings.
   */
  editing?: WorkflowEditing;
  /** "Change with the agent", for what Settings does not edit. */
  edit?: WorkflowEdit;
  /** Opens the Workflow a `workflow` step starts. */
  onOpenChild(step: WorkflowStepView, stepRun: WorkflowStepRunView | undefined): void;
  /** The reader's pins on the draft's step outputs for their test runs, where offered (EW-10). */
  pins?: (
    step: WorkflowStepView,
    stepRun: WorkflowStepRunView | undefined,
    inBlock: boolean
  ) => StepPinControl | undefined;
}) {
  const { t } = useTranslation();
  const selection = useStepSelection();
  // The step being moved, while the canvas offers the places it can go; the step whose delete
  // is asked about; and why the instance refused the last move, said until the draft changes.
  const [moving, setMoving] = useState<string>();
  const [deleting, setDeleting] = useState<string>();
  const [moveRefused, setMoveRefused] = useState<{
    name: string;
    sentence: string;
    on: WorkflowManifest;
  }>();
  // A move starts from the step's menu, which closes with the panel it stood in: the focus
  // goes to the move's Cancel, from where Tab reaches the places and Escape ends it.
  const cancelMove = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (moving !== undefined) cancelMove.current?.focus({ preventScroll: true });
  }, [moving]);
  const steps = editing?.steps;
  const drawn = useMemo(
    () => (workflow === undefined || steps === undefined ? workflow : { ...workflow, steps }),
    [workflow, steps]
  );

  // Settings for every step of the draft but one the draft removed.
  // A removed step has no Settings, but one the agent deleted while it was being changed keeps
  // them open to say that the change was dropped.
  const settingsOffered = (id: string) =>
    editing !== undefined &&
    (editing.marks.get(id)?.change !== "removed" || editing.dropped.includes(id));
  const nameOf = (id: string) => {
    const name = editing === undefined ? undefined : findStep(editing.manifest, id)?.name;
    return typeof name === "string" && name !== "" ? name : id;
  };

  const insertPoints = (graph: FlowGraph): FlowInsertPoints | undefined => {
    if (editing === undefined) return undefined;
    const places = editPlaces(graph, editing.manifest, moving, t);
    return moving === undefined
      ? {
          mode: "add",
          label: (place) => places.words(place, true),
          shows: places.shows,
          // The "+" opens the palette; the pick is what adds.
          onPress: () => undefined,
          around: (place, point) => (
            <StepPalette
              onPick={(step) =>
                selection.choose(
                  editing.add(stepPlaceOf(place), step.fields, step.name),
                  "settings"
                )
              }
            >
              {point}
            </StepPalette>
          )
        }
      : {
          mode: "move",
          label: (place) => places.words(place, false),
          shows: places.shows,
          onCancel: () => setMoving(undefined),
          onPress: (place) => {
            const step = moving;
            const name = nameOf(step);
            const on = editing.manifest;
            setMoving(undefined);
            editing
              .commit({ kind: "move", step, at: stepPlaceOf(place) })
              .then((sentence) => {
                if (sentence !== undefined) setMoveRefused({ name, sentence, on });
              })
              .catch(() => undefined);
          }
        };
  };

  return (
    <WorkflowUi>
      <div className="flex size-full min-h-0 min-w-0 flex-col">
        {/* Above the canvas, not on it: on a phone it would cover the place the step is moved to. */}
        {moving === undefined ? null : (
          <Banner
            layout="page"
            className="shrink-0"
            data-move-hint=""
            title={t("workflows.move.hint", { name: nameOf(moving) })}
            action={
              <Button
                ref={cancelMove}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setMoving(undefined)}
              >
                {t("workflows.move.cancel")}
              </Button>
            }
          />
        )}
        {moveRefused === undefined || moveRefused.on !== editing?.manifest ? null : (
          <Banner
            layout="page"
            className="shrink-0"
            tone="danger"
            title={t("workflows.move.refused", { name: moveRefused.name })}
            onDismiss={() => setMoveRefused(undefined)}
          >
            {moveRefused.sentence}
          </Banner>
        )}
        <div className="min-h-0 flex-1">
          <Canvas
            workflow={drawn}
            onOpenChild={onOpenChild}
            selection={selection}
            stepExtras={({ step, blockId }, stepRun) =>
              stepExtras({ pin: pins?.(step, stepRun, blockId !== undefined) })
            }
            draft={
              editing === undefined
                ? undefined
                : {
                    marks: editing.marks,
                    insertPoints,
                    settings: (id) =>
                      settingsOffered(id)
                        ? {
                            content: <StepSettings stepId={id} editing={editing} edit={edit} />,
                            footer: <StepSettingsBar stepId={id} editing={editing} />,
                            editing: editing.unsaved.size > 0
                          }
                        : undefined,
                    actions: (id) =>
                      stepMovable(editing, id) ? (
                        <StepMenu
                          editing={editing}
                          onMove={() => {
                            setMoveRefused(undefined);
                            selection.close();
                            setMoving(id);
                          }}
                          onDelete={() => setDeleting(id)}
                        />
                      ) : undefined
                  }
            }
          >
            {editing === undefined || deleting === undefined ? null : (
              <DeleteStepDialog
                editing={editing}
                stepId={deleting}
                onClose={() => setDeleting(undefined)}
                onDeleted={() => {
                  setDeleting(undefined);
                  selection.close();
                }}
                onOpenStep={(id) => {
                  setDeleting(undefined);
                  selection.choose(id, settingsOffered(id) ? "settings" : "what");
                }}
              />
            )}
          </Canvas>
        </div>
      </div>
    </WorkflowUi>
  );
}
