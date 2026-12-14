import {
  AppWindow,
  Archive,
  Bot,
  ChevronDown,
  CircleHelp,
  Copy,
  Ellipsis,
  Link,
  List as ListIcon,
  Lock,
  Pencil,
  Play,
  Search,
  SquarePen,
  Trash2
} from "lucide-react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "../actions/button";
import { IconButton } from "../actions/icon-button";
import { Field } from "../forms/field";
import { Input, Textarea } from "../forms/input";
import { Select } from "../forms/select";
import { CommandPalette, type CommandPaletteGroup } from "../overlays/command-palette";
import { ConfirmDialog, type ConfirmDialogTone } from "../overlays/confirm-dialog";
import { Dialog, type DialogSize } from "../overlays/dialog";
import { FormDialog } from "../overlays/form-dialog";
import { Lightbox } from "../overlays/lightbox";
import { Drawer, type DrawerSide } from "../overlays/drawer";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuChoice,
  DropdownMenuChoiceItem,
  DropdownMenuContent,
  DropdownMenuCopyItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "../overlays/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../overlays/hover-card";
import {
  Picker,
  PickerButton,
  type PickerOption,
  type PickerOptionGroup
} from "../overlays/picker";
import { Popover, PopoverContent, PopoverTrigger, type PopoverSize } from "../overlays/popover";
import {
  nextSuggestion,
  SuggestionList,
  type SuggestionListOption
} from "../overlays/suggestion-list";
import { Avatar } from "../status/avatar";
import { Badge } from "../status/badge";
import { SkillIcon } from "../status/skill-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "../overlays/tooltip";
import { SidePanelSamples } from "./flow";
import { Samples, type GalleryGroup } from "./entry";
import type { GalleryText } from "./text";

const dialogSizes: readonly DialogSize[] = ["sm", "md", "lg"];

function DialogSamples({ text }: { text: GalleryText }) {
  const [openSize, setOpenSize] = useState<DialogSize | undefined>(undefined);
  const close = () => setOpenSize(undefined);
  return (
    <Samples>
      {dialogSizes.map((size) => (
        <Button key={size} variant="outline" onClick={() => setOpenSize(size)}>
          {text.openDialog} {size}
        </Button>
      ))}
      <Dialog
        open={openSize !== undefined}
        size={openSize}
        title={text.dialogTitle}
        description={text.dialogDescription}
        footer={
          <>
            <Button variant="outline" onClick={close}>
              {text.cancel}
            </Button>
            <Button variant="danger" onClick={close}>
              {text.delete}
            </Button>
          </>
        }
        onClose={close}
      >
        <div className="flex items-center justify-between gap-3">
          <p className="text-body">{text.dialogBody}</p>
          <IconButton variant="outline" label={text.tooltipText}>
            <Copy aria-hidden="true" />
          </IconButton>
        </div>
      </Dialog>
    </Samples>
  );
}

const lightboxPictures = ["screenshot-1.png", "screenshot-2.png", "screenshot-3.png"] as const;

function LightboxSamples({ text }: { text: GalleryText }) {
  const [index, setIndex] = useState<number | undefined>(undefined);
  return (
    <Samples>
      <Button variant="outline" onClick={() => setIndex(0)}>
        {text.openLightbox}
      </Button>
      <Lightbox
        open={index !== undefined}
        label={text.lightboxLabel}
        count={lightboxPictures.length}
        index={index ?? 0}
        caption={lightboxPictures[index ?? 0]}
        onIndexChange={setIndex}
        onClose={() => setIndex(undefined)}
      >
        <span className="block aspect-video w-2/3 rounded-md bg-primary-soft" />
      </Lightbox>
    </Samples>
  );
}

const drawerSides: readonly DrawerSide[] = ["right", "left"];

/** A form in a drawer, long enough to scroll, with a confirmation that opens inside it. */
function DrawerSamples({ text }: { text: GalleryText }) {
  const [openSide, setOpenSide] = useState<DrawerSide | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const close = () => setOpenSide(undefined);
  return (
    <Samples>
      {drawerSides.map((side) => (
        <Button key={side} variant="outline" onClick={() => setOpenSide(side)}>
          {side === "right" ? text.openDrawerRight : text.openDrawerLeft}
        </Button>
      ))}
      <Drawer
        open={openSide !== undefined}
        side={openSide}
        title={text.drawerTitle}
        description={text.drawerDescription}
        footer={
          <>
            <Button variant="outline" onClick={close}>
              {text.cancel}
            </Button>
            <Button onClick={close}>{text.save}</Button>
          </>
        }
        onClose={close}
      >
        <div className="grid gap-5">
          <Field label={text.name} hint={text.nameHint}>
            <Input defaultValue={text.namePlaceholder} />
          </Field>
          <Field label={text.description} optional>
            <Textarea defaultValue={text.cardBody} />
          </Field>
          <Field label={text.instructions}>
            <Textarea className="min-h-96" defaultValue={text.instructionsSample} />
          </Field>
          <div>
            <Button variant="danger" onClick={() => setConfirming(true)}>
              {text.drawerRemove}
            </Button>
          </div>
        </div>
        <ConfirmDialog
          open={confirming}
          title={text.confirmDeleteTitle}
          confirmLabel={text.delete}
          onConfirm={() => {
            setConfirming(false);
            close();
          }}
          onClose={() => setConfirming(false)}
        >
          {text.confirmDeleteBody}
        </ConfirmDialog>
      </Drawer>
    </Samples>
  );
}

interface ConfirmSample {
  tone: ConfirmDialogTone;
  /** How the action ends: at once, never while the sample is open, or with a failure. */
  ends: "now" | "never" | "fails";
  /** The question cannot be answered yet: its confirm button is held. */
  notYet?: boolean;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function ConfirmDialogSamples({ text }: { text: GalleryText }) {
  const [sample, setSample] = useState<ConfirmSample | undefined>(undefined);
  const close = () => setSample(undefined);
  const danger = sample?.tone !== "primary";
  const publishBody = sample?.notYet === true ? text.confirmNotYetBody : text.confirmPublishBody;
  const body = danger ? text.confirmDeleteBody : publishBody;
  return (
    <Samples>
      <Button variant="outline" onClick={() => setSample({ tone: "danger", ends: "now" })}>
        {text.confirmDelete}
      </Button>
      <Button variant="outline" onClick={() => setSample({ tone: "primary", ends: "now" })}>
        {text.confirmPublish}
      </Button>
      <Button variant="outline" onClick={() => setSample({ tone: "danger", ends: "never" })}>
        {text.confirmWhileRunning}
      </Button>
      <Button variant="outline" onClick={() => setSample({ tone: "danger", ends: "fails" })}>
        {text.confirmFails}
      </Button>
      <Button
        variant="outline"
        onClick={() => setSample({ tone: "primary", ends: "now", notYet: true })}
      >
        {text.confirmNotYet}
      </Button>
      <ConfirmDialog
        open={sample !== undefined}
        tone={sample?.tone}
        confirmDisabled={sample?.notYet === true}
        title={danger ? text.confirmDeleteTitle : text.confirmPublishTitle}
        confirmLabel={danger ? text.delete : text.publish}
        onConfirm={() => {
          if (sample?.ends === "never") return new Promise<void>(() => undefined);
          if (sample?.ends === "fails") return pause(600).then(() => text.errorMessage);
          return close();
        }}
        onClose={close}
      >
        {body}
      </ConfirmDialog>
    </Samples>
  );
}

function FormDialogSamples({ text }: { text: GalleryText }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(text.namePlaceholder);
  const [checked, setChecked] = useState(false);
  const missing = name.trim().length < 3;
  return (
    <Samples>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {text.rename}
      </Button>
      <FormDialog
        open={open}
        title={text.rename}
        submitLabel={text.save}
        onSubmit={() => {
          setChecked(true);
          if (missing) return undefined;
          // The sample name is taken, so the dialog shows how a refused save reads.
          return pause(600).then(() =>
            name === text.namePlaceholder ? text.errorMessage : undefined
          );
        }}
        onClose={() => setOpen(false)}
      >
        <Field label={text.name} required error={checked && missing ? text.nameError : undefined}>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
      </FormDialog>
    </Samples>
  );
}

const popoverSizes: readonly PopoverSize[] = ["sm", "md", "fit"];

function PopoverSamples({ text }: { text: GalleryText }) {
  return (
    <Samples>
      {popoverSizes.map((size) => (
        <Popover key={size}>
          <PopoverTrigger asChild>
            <Button variant="outline">
              {text.openPopover} {size}
            </Button>
          </PopoverTrigger>
          <PopoverContent size={size}>
            <div className="grid gap-3">
              <p className="text-body text-muted-foreground">{text.popoverBody}</p>
              <Field label={text.popoverTitle}>
                <Select>
                  <option>{text.stateDraft}</option>
                  <option>{text.statePublished}</option>
                </Select>
              </Field>
            </div>
          </PopoverContent>
        </Popover>
      ))}
    </Samples>
  );
}

function CommandPaletteSample({ text }: { text: GalleryText }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const conversations = [
    text.navConversationLease,
    text.navConversationTax,
    text.navConversationOffer
  ];
  const needle = query.trim().toLocaleLowerCase();
  const matches = conversations.filter((title) => title.toLocaleLowerCase().includes(needle));
  const groups: CommandPaletteGroup[] =
    needle === ""
      ? [
          {
            items: [
              {
                value: "new",
                label: text.navNewChat,
                leading: <SquarePen aria-hidden="true" />,
                shortcut: "⌘⇧O"
              }
            ]
          },
          {
            heading: text.navRecent,
            items: conversations.map((title) => ({ value: title, label: title }))
          }
        ]
      : [
          {
            heading: text.paletteConversations,
            items: matches.map((title) => ({ value: title, label: title }))
          }
        ];
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  return (
    <Samples>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Search aria-hidden="true" />
        {text.paletteOpen}
      </Button>
      {chosen === undefined ? null : (
        <span className="text-body text-muted-foreground" data-gallery-sample="palette-chosen">
          {chosen}
        </span>
      )}
      <CommandPalette
        open={open}
        label={text.paletteLabel}
        query={query}
        groups={groups}
        message={needle !== "" && matches.length === 0 ? text.paletteNoMatch : undefined}
        onQueryChange={setQuery}
        onSelect={(value) => {
          setChosen(value === "new" ? text.navNewChat : value);
          close();
        }}
        onClose={close}
      />
    </Samples>
  );
}

function DropdownMenuSamples({ text }: { text: GalleryText }) {
  const [showDrafts, setShowDrafts] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [panel, setPanel] = useState("preview");
  return (
    <Samples>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton variant="outline" label={text.moreActions}>
            <Ellipsis aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem icon={<Pencil aria-hidden="true" />} shortcut="E">
            {text.menuEdit}
          </DropdownMenuItem>
          <DropdownMenuItem icon={<Copy aria-hidden="true" />}>
            {text.menuDuplicate}
          </DropdownMenuItem>
          <DropdownMenuItem icon={<Link aria-hidden="true" />} shortcut="⌘C">
            {text.menuCopyLink}
          </DropdownMenuItem>
          <DropdownMenuCopyItem value="quarterly-review" copiedLabel={text.menuIdCopied}>
            {text.menuCopyId}
          </DropdownMenuCopyItem>
          <DropdownMenuItem
            icon={<Play aria-hidden="true" />}
            disabledReason={text.menuRunNowReason}
          >
            {text.menuRunNow}
          </DropdownMenuItem>
          <DropdownMenuItem icon={<Archive aria-hidden="true" />} disabled>
            {text.menuArchive}
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<Lock aria-hidden="true" />}
            disabledReason={text.menuLockReason}
            reasonPlacement="line"
          >
            {text.menuLock}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            icon={<CircleHelp aria-hidden="true" />}
            href="https://docs.example/catalyst"
            accessibleName={text.menuDocsName}
          >
            {text.menuDocs}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<Trash2 aria-hidden="true" />} tone="danger">
            {text.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            {text.menuView}
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuGroup label={text.tableState}>
            <DropdownMenuCheckboxItem checked={showDrafts} onCheckedChange={setShowDrafts}>
              {text.menuShowDrafts}
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={showArchived} onCheckedChange={setShowArchived}>
              {text.menuShowArchived}
            </DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuChoice
            label={text.segmentPreviewLabel}
            value={panel}
            onValueChange={setPanel}
          >
            <DropdownMenuChoiceItem value="preview" icon={<AppWindow aria-hidden="true" />}>
              {text.segmentPreview}
            </DropdownMenuChoiceItem>
            <DropdownMenuChoiceItem value="files" icon={<ListIcon aria-hidden="true" />}>
              {text.segmentFiles}
            </DropdownMenuChoiceItem>
          </DropdownMenuChoice>
        </DropdownMenuContent>
      </DropdownMenu>
    </Samples>
  );
}

function agentOptions(text: GalleryText): (PickerOption | PickerOptionGroup)[] {
  const agent = (value: string, label: string, description?: string): PickerOption => ({
    value,
    label,
    description,
    leading: <Avatar kind="agent" size="sm" name={label} icon={<Bot aria-hidden="true" />} />
  });
  return [
    {
      heading: text.pickerGroupWorkspace,
      options: [
        {
          ...agent("support", text.rowAgent, text.agentSupportHint),
          trailing: (
            <Badge tone="accent" size="sm">
              {text.stateNew}
            </Badge>
          )
        },
        agent("research", text.agentResearch, text.agentResearchHint)
      ]
    },
    {
      heading: text.pickerGroupInstance,
      options: [
        agent("contracts", text.agentContracts, text.agentContractsHint),
        {
          ...agent("payroll", text.agentPayroll),
          disabledReason: text.agentPayrollReason,
          // The gallery shows the step; it leads nowhere here.
          disabledAction: { label: text.agentPayrollAction, onSelect: () => undefined }
        }
      ]
    }
  ];
}

function workspaceOptions(text: GalleryText): PickerOption[] {
  return [text.workspaceMarketing, text.workspaceFinance, text.workspaceLegal].map((name) => ({
    value: name,
    label: name,
    leading: <Avatar kind="workspace" size="sm" name={name} />
  }));
}

function AgentPicker({ text }: { text: GalleryText }) {
  const [agent, setAgent] = useState<string | undefined>("support");
  const [created, setCreated] = useState<readonly string[]>([]);
  const options = [...agentOptions(text), ...created.map((name) => ({ value: name, label: name }))];
  const chosen = options
    .flatMap((entry) => ("options" in entry ? entry.options : [entry]))
    .find((option) => option.value === agent);
  return (
    <Picker
      search
      options={options}
      value={agent}
      create={{
        label: text.createAgent,
        onSelect: (search) => {
          const name = search === "" ? text.emptyAgentsAction : search;
          setCreated((names) => (names.includes(name) ? names : [...names, name]));
          setAgent(name);
        }
      }}
      onValueChange={setAgent}
    >
      <Button variant="outline">
        {chosen?.label ?? text.pickAgent}
        <ChevronDown aria-hidden="true" />
      </Button>
    </Picker>
  );
}

/** An icon that opens its list under the pointer, with descriptions in full and no search. */
function PointedAgentPicker({ text }: { text: GalleryText }) {
  const options: PickerOption[] = [
    { value: "support", label: text.rowAgent, description: text.agentSupportLongHint },
    { value: "research", label: text.agentResearch, description: text.agentResearchHint },
    { value: "contracts", label: text.agentContracts, description: text.agentContractsHint }
  ];
  const [agent, setAgent] = useState("support");
  const chosen = options.find((option) => option.value === agent);
  return (
    <Picker
      openOnHover
      wrapDescriptions
      label={text.pickAgent}
      options={options}
      value={agent}
      onValueChange={setAgent}
    >
      <Button variant="outline" size="icon" aria-label={`${text.pickAgent}: ${chosen?.label}`}>
        <Bot aria-hidden="true" />
      </Button>
    </Picker>
  );
}

/** So many agents that the list scrolls: the active row has to stay in view. */
function ManyAgentsPicker({ text }: { text: GalleryText }) {
  const options: PickerOption[] = text.manyAgents.map((label) => ({ value: label, label }));
  const [agent, setAgent] = useState(text.manyAgents[0]);
  return (
    <Picker label={text.pickAgent} options={options} value={agent} onValueChange={setAgent}>
      <Button variant="outline">
        {agent}
        <ChevronDown aria-hidden="true" />
      </Button>
    </Picker>
  );
}

/** How many agents the sample's source hands over per search, as a server would. */
const ASKED_AGENTS_PAGE_SIZE = 5;

/**
 * Too many agents to hand over at once: the picker reports what is typed, and the caller
 * passes the matching ones a page at a time, with a last row that asks for the next page.
 * Here the source is a list; in an application it is a request.
 */
function AskedAgentsPicker({ text }: { text: GalleryText }) {
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState(1);
  const [agents, setAgents] = useState<readonly string[]>([]);
  const matching = text.manyAgents.filter((label) =>
    label.toLowerCase().includes(search.trim().toLowerCase())
  );
  const shown = pages * ASKED_AGENTS_PAGE_SIZE;
  const options: PickerOption[] = matching
    .slice(0, shown)
    .map((label) => ({ value: label, label }));
  return (
    <Picker
      multiple
      search
      label={text.pickerAsked}
      options={options}
      value={agents}
      onSearchChange={(next) => {
        setSearch(next);
        setPages(1);
      }}
      more={
        matching.length > shown
          ? { loading: false, onLoad: () => setPages((count) => count + 1) }
          : undefined
      }
      onValueChange={setAgents}
    >
      <Button variant="outline">
        {text.pickerAsked}
        <Badge size="sm">{agents.length}</Badge>
        <ChevronDown aria-hidden="true" />
      </Button>
    </Picker>
  );
}

/**
 * Objects that need a sentence each: every description shows in full in a wider panel, and a
 * note under the list says what the objects are. An option without a sentence shows its name.
 */
function SkillPicker({ text }: { text: GalleryText }) {
  const [skills, setSkills] = useState<readonly string[]>(["spreadsheets"]);
  const skill = (
    value: string,
    label: string,
    description?: string,
    icon?: string
  ): PickerOption => ({
    value,
    label,
    description,
    keywords: value,
    leading: <SkillIcon icon={icon} />
  });
  return (
    <Picker
      multiple
      search
      wrapDescriptions
      className="w-120"
      label={text.skillPickerLabel}
      note={text.skillPickerNote}
      options={[
        skill("spreadsheets", text.skillSpreadsheets, text.skillSpreadsheetsSummary, "spreadsheet"),
        skill("documents", text.skillDocuments, text.skillDocumentsSummary, "document"),
        skill(
          "presentations",
          text.skillPresentations,
          text.skillPresentationsSummary,
          "presentation"
        ),
        skill("pdf", text.skillPdf, text.skillPdfSummary, "pdf"),
        skill("plain-language", text.skillPlainLanguage, text.skillPlainLanguageSummary),
        skill("offer-structure", text.skillOfferStructure)
      ]}
      value={skills}
      onValueChange={setSkills}
    >
      <Button variant="outline" data-gallery-sample="picker-skills">
        {text.skillPickerLabel}
        <Badge size="sm">{skills.length}</Badge>
        <ChevronDown aria-hidden="true" />
      </Button>
    </Picker>
  );
}

function PickerSamples({ text }: { text: GalleryText }) {
  const [workspaces, setWorkspaces] = useState<readonly string[]>([text.workspaceMarketing]);
  const [role, setRole] = useState<string | undefined>(undefined);
  const [fieldRole, setFieldRole] = useState<string | undefined>(undefined);
  const [dialogOpen, setDialogOpen] = useState(false);
  return (
    <Samples>
      <AgentPicker text={text} />
      <PointedAgentPicker text={text} />
      <ManyAgentsPicker text={text} />
      <AskedAgentsPicker text={text} />
      <SkillPicker text={text} />
      <Picker
        multiple
        options={workspaceOptions(text)}
        value={workspaces}
        onValueChange={setWorkspaces}
      >
        <Button variant="outline">
          {text.pickWorkspaces}
          <Badge size="sm">{workspaces.length}</Badge>
          <ChevronDown aria-hidden="true" />
        </Button>
      </Picker>
      <Picker
        options={[
          { value: "member", label: text.roleMember },
          { value: "admin", label: text.roleAdmin }
        ]}
        value={role}
        onValueChange={setRole}
      >
        <Button variant="outline">
          {role === undefined ? text.pickRole : role === "admin" ? text.roleAdmin : text.roleMember}
          <ChevronDown aria-hidden="true" />
        </Button>
      </Picker>
      {/* As a form control: the field's label names it, and nothing chosen is a state. */}
      <Field label={text.role} hint={text.pickRole} className="w-56">
        <Picker
          options={[
            { value: "member", label: text.roleMember },
            { value: "admin", label: text.roleAdmin }
          ]}
          value={fieldRole}
          onValueChange={setFieldRole}
        >
          <PickerButton
            label={text.role}
            placeholder={text.pickRole}
            value={
              fieldRole === undefined
                ? undefined
                : fieldRole === "admin"
                  ? text.roleAdmin
                  : text.roleMember
            }
          />
        </Picker>
      </Field>
      <Button variant="outline" onClick={() => setDialogOpen(true)}>
        {text.pickerInDialog}
      </Button>
      <Dialog
        open={dialogOpen}
        size="sm"
        title={text.pickerInDialog}
        onClose={() => setDialogOpen(false)}
      >
        <AgentPicker text={text} />
      </Dialog>
    </Samples>
  );
}

/**
 * A tooltip that shows from the start, so its look is judged in every panel without hovering.
 * Escape lets go of it before anything else hears the key: held on, it would be the topmost
 * layer of the page and take the Escape meant for a dialog opened later. After that it opens
 * and closes as every tooltip does.
 */
function HeldTooltipSample({ text }: { text: GalleryText }) {
  const [held, setHeld] = useState(true);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!held) {
      return;
    }
    const release = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // At once, so the tooltip's layer is gone when the key reaches the document.
        flushSync(() => setHeld(false));
      }
    };
    window.addEventListener("keydown", release, { capture: true });
    return () => window.removeEventListener("keydown", release, { capture: true });
  }, [held]);

  return (
    <Tooltip open={held || open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Button variant="ghost">{text.learnMore}</Button>
      </TooltipTrigger>
      <TooltipContent side="right">{text.tooltipText}</TooltipContent>
    </Tooltip>
  );
}

function SuggestionListSamples({ text }: { text: GalleryText }) {
  const names = [text.personName, text.personNameSecond, text.personNameThird];
  const options: SuggestionListOption[] = names.map((name, index) => ({
    id: String(index),
    label: name,
    leading: <Avatar kind="person" size="sm" name={name} />,
    ...(index === 2 ? { trailing: text.suggestionHasAccess, disabled: true } : {})
  }));
  const [activeId, setActiveId] = useState(options[0]?.id);
  return (
    <>
      <Samples>
        <Input
          aria-label={text.suggestionLabel}
          aria-controls="gallery-suggestions"
          defaultValue="@"
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            setActiveId(nextSuggestion(options, activeId, event.key === "ArrowDown" ? 1 : -1));
          }}
        />
        <SuggestionList
          id="gallery-suggestions"
          label={text.suggestionLabel}
          heading={text.suggestionHeading}
          options={options}
          activeId={activeId}
          onActiveChange={setActiveId}
          onSelect={setActiveId}
        />
        <SuggestionList
          id="gallery-suggestions-empty"
          label={text.suggestionLabel}
          options={[]}
          empty={text.suggestionEmpty}
          onSelect={() => undefined}
        />
      </Samples>
      <Samples label={text.suggestionInline}>
        <SuggestionList
          id="gallery-suggestions-inline"
          surface="inline"
          className="w-72"
          label={text.suggestionLabel}
          heading={text.suggestionHeading}
          loading
          options={options.slice(0, 2)}
          onSelect={() => undefined}
        />
      </Samples>
    </>
  );
}

export const overlaysGallery: GalleryGroup = {
  id: "overlays",
  entries: [
    {
      name: "Dialog",
      components: ["Dialog"],
      render: (text) => <DialogSamples text={text} />
    },
    {
      name: "Lightbox",
      components: ["Lightbox"],
      render: (text) => <LightboxSamples text={text} />
    },
    {
      name: "Drawer",
      components: ["Drawer"],
      render: (text) => <DrawerSamples text={text} />
    },
    {
      name: "SidePanel",
      components: ["SidePanel"],
      render: (text) => <SidePanelSamples text={text} />
    },
    {
      name: "ConfirmDialog",
      components: ["ConfirmDialog"],
      render: (text) => <ConfirmDialogSamples text={text} />
    },
    {
      name: "FormDialog",
      components: ["FormDialog"],
      render: (text) => <FormDialogSamples text={text} />
    },
    {
      name: "Popover",
      components: ["Popover", "PopoverTrigger", "PopoverContent"],
      render: (text) => <PopoverSamples text={text} />
    },
    {
      name: "DropdownMenu",
      components: [
        "DropdownMenu",
        "DropdownMenuTrigger",
        "DropdownMenuContent",
        "DropdownMenuGroup",
        "DropdownMenuItem",
        "DropdownMenuCopyItem",
        "DropdownMenuCheckboxItem",
        "DropdownMenuChoice",
        "DropdownMenuChoiceItem",
        "DropdownMenuSeparator"
      ],
      render: (text) => <DropdownMenuSamples text={text} />
    },
    {
      name: "CommandPalette",
      components: ["CommandPalette"],
      render: (text) => <CommandPaletteSample text={text} />
    },
    {
      name: "Picker",
      components: ["Picker", "PickerButton"],
      render: (text) => <PickerSamples text={text} />
    },
    {
      name: "SuggestionList",
      components: ["SuggestionList"],
      render: (text) => <SuggestionListSamples text={text} />
    },
    {
      name: "Tooltip",
      components: ["Tooltip", "TooltipTrigger", "TooltipContent"],
      render: (text) => (
        <Samples>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline">{text.tooltipText}</Button>
            </TooltipTrigger>
            <TooltipContent shortcut="⌘C">{text.tooltipText}</TooltipContent>
          </Tooltip>
          <HeldTooltipSample text={text} />
        </Samples>
      )
    },
    {
      name: "HoverCard",
      components: ["HoverCard", "HoverCardTrigger", "HoverCardContent"],
      render: (text) => (
        <Samples>
          <HoverCard openDelay={100}>
            <HoverCardTrigger asChild>
              <Button variant="outline">{text.hoverCardTrigger}</Button>
            </HoverCardTrigger>
            <HoverCardContent align="start">
              <p className="text-body">{text.hoverCardBody}</p>
            </HoverCardContent>
          </HoverCard>
        </Samples>
      )
    }
  ]
};
