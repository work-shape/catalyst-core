import { Ellipsis, Image as ImageIcon, Plus, Settings, Upload } from "lucide-react";
import { useState } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "../actions/button";
import { ButtonGroup } from "../actions/button-group";
import { FileDropZone } from "../actions/file-drop-zone";
import { FilePicker } from "../actions/file-picker";
import { FloatingControl } from "../actions/floating-control";
import { IconButton, type IconButtonSize } from "../actions/icon-button";
import { RunLiveOnce, type RunLiveOnceState } from "../actions/run-live-once";
import { TextLink } from "../actions/text-link";
import { ThumbnailButton } from "../actions/thumbnail-button";
import { ThumbnailTile } from "../actions/thumbnail-tile";
import { Starter, StarterList } from "../actions/starter";
import { Choice, ChoiceList } from "../actions/choice";
import { Badge } from "../status/badge";
import { SkillIcon } from "../status/skill-icon";
import { StarterIcon } from "../status/starter-icons";
import { TargetBadge } from "../status/target-badge";
import { Samples, type GalleryGroup } from "./entry";
import type { GalleryText } from "./text";

const manyStarterIcons = [
  "pencil",
  "file-text",
  "calendar",
  "mail",
  "calculator",
  "search",
  "users",
  "lightbulb",
  "clipboard-list",
  "scale",
  "target",
  "book-open"
];

const liveOnceStates: readonly RunLiveOnceState[] = ["off", "busy", "on"];

/** A switch beside the marker it changes: it is set after a moment, as an instance answers. */
function LiveOnceSample({ text }: { text: GalleryText }) {
  const [state, setState] = useState<RunLiveOnceState>("off");
  return (
    <Samples label="interactive">
      <TargetBadge target={state === "on" ? "live" : "dry_run"} />
      <RunLiveOnce
        state={state}
        onText={text.liveOnceOn}
        onSwitchOn={() => {
          setState("busy");
          setTimeout(() => setState("on"), 600);
        }}
      />
      {state === "on" ? (
        <Button variant="ghost" size="sm" onClick={() => setState("off")}>
          {text.showAgain}
        </Button>
      ) : null}
    </Samples>
  );
}

/** A trigger that opens the file dialog, and the names of the files chosen last. */
function FilePickerSample({ text }: { text: GalleryText }) {
  const [names, setNames] = useState<readonly string[]>([]);
  return (
    <Samples>
      <FilePicker multiple onFiles={(files) => setNames(files.map((file) => file.name))}>
        {(choose) => (
          <Button variant="outline" size="sm" onClick={choose}>
            <Upload aria-hidden="true" />
            {text.chooseFiles}
          </Button>
        )}
      </FilePicker>
      <span className="text-body text-muted-foreground">
        {names.length > 0 ? names.join(", ") : text.noFileChosen}
      </span>
    </Samples>
  );
}

/** A zone a folder or files are dropped on, with the dialog for whoever does not drag. */
function FileDropZoneSample({ text }: { text: GalleryText }) {
  const [names, setNames] = useState<readonly string[]>([]);
  const take = (files: readonly File[]) => setNames(files.map((file) => file.name));
  return (
    <Samples>
      <FileDropZone className="w-full" onDrop={(data) => take([...data.files])}>
        <span>{text.dropFiles}</span>
        <FilePicker directory onFiles={take}>
          {(choose) => (
            <Button variant="outline" size="sm" onClick={choose}>
              <Upload aria-hidden="true" />
              {text.chooseFolder}
            </Button>
          )}
        </FilePicker>
        <span className="text-caption">
          {names.length > 0 ? names.join(", ") : text.noFileChosen}
        </span>
      </FileDropZone>
    </Samples>
  );
}

const buttonVariants: readonly ButtonVariant[] = [
  "primary",
  "solid",
  "secondary",
  "outline",
  "ghost",
  "danger",
  "link"
];
const buttonSizes: readonly ButtonSize[] = ["sm", "md", "lg"];
const iconButtonSizes: readonly IconButtonSize[] = ["sm", "md", "lg"];

function buttonLabel(variant: ButtonVariant, text: GalleryText): string {
  if (variant === "danger") {
    return text.delete;
  }
  if (variant === "link") {
    return text.learnMore;
  }
  if (variant === "solid") {
    return text.send;
  }
  return variant === "primary" ? text.save : text.cancel;
}

/** What the tiles of the ThumbnailTile sample show in place of a picture. */
const thumbnailSample = { name: "photo.heic", more: "+4" };

export const actionsGallery: GalleryGroup = {
  id: "actions",
  entries: [
    {
      name: "Button",
      components: ["Button"],
      render: (text) => (
        <>
          <Samples>
            {buttonVariants.map((variant) => (
              <Button key={variant} variant={variant}>
                {buttonLabel(variant, text)}
              </Button>
            ))}
          </Samples>
          <Samples>
            {buttonSizes.map((size) => (
              <Button key={size} size={size}>
                <Plus aria-hidden="true" />
                {text.addItem}
              </Button>
            ))}
          </Samples>
          <Samples>
            <Button loading>{text.saving}</Button>
            <Button variant="outline" loading>
              {text.publish}
            </Button>
            <Button disabled>{text.disabled}</Button>
            <Button variant="outline" disabled>
              {text.disabled}
            </Button>
          </Samples>
        </>
      )
    },
    {
      name: "ButtonGroup",
      components: ["ButtonGroup"],
      render: (text) => (
        <Samples>
          <ButtonGroup>
            <Button size="sm">{text.save}</Button>
            <Button size="sm" variant="outline">
              {text.publish}
            </Button>
          </ButtonGroup>
          <Button size="sm" variant="ghost">
            {text.cancel}
          </Button>
        </Samples>
      )
    },
    {
      name: "IconButton",
      components: ["IconButton"],
      render: (text) => (
        <>
          <Samples>
            {iconButtonSizes.map((size) => (
              <IconButton key={size} size={size} label={text.settings}>
                <Settings aria-hidden="true" />
              </IconButton>
            ))}
            {iconButtonSizes.map((size) => (
              <IconButton key={size} size={size} variant="outline" label={text.moreActions}>
                <Ellipsis aria-hidden="true" />
              </IconButton>
            ))}
            <IconButton label={text.disabled} disabled>
              <Settings aria-hidden="true" />
            </IconButton>
          </Samples>
        </>
      )
    },
    {
      name: "FloatingControl",
      components: ["FloatingControl"],
      render: (text) => (
        // On the muted ground the page-coloured ground of each control shows.
        <div className="flex items-center gap-3 rounded-md bg-muted p-4">
          <FloatingControl>
            <IconButton label={text.settings}>
              <Settings aria-hidden="true" />
            </IconButton>
          </FloatingControl>
          <FloatingControl shape="rounded">
            <Button variant="ghost" className="rounded-md">
              {text.addItem}
            </Button>
          </FloatingControl>
        </div>
      )
    },
    {
      name: "FilePicker",
      components: ["FilePicker"],
      render: (text) => <FilePickerSample text={text} />
    },
    {
      name: "FileDropZone",
      components: ["FileDropZone"],
      render: (text) => <FileDropZoneSample text={text} />
    },
    {
      name: "TextLink",
      components: ["TextLink"],
      render: (text) => (
        <Samples>
          <p className="text-body text-muted-foreground">
            <TextLink href="#" onClick={(event) => event.preventDefault()}>
              {text.learnMore}
            </TextLink>
            {" · "}
            {text.disabled}
          </p>
          <p className="text-caption text-muted-foreground">
            <TextLink href="#" onClick={(event) => event.preventDefault()}>
              {text.learnMore}
            </TextLink>
          </p>
        </Samples>
      )
    },
    {
      name: "ThumbnailButton",
      components: ["ThumbnailButton"],
      render: (text) => (
        <Samples>
          <ThumbnailButton label={text.openThumbnail} caption="screenshot.png">
            <span className="block h-24 w-40 rounded bg-primary-soft" />
          </ThumbnailButton>
          <ThumbnailButton label={text.thumbnailOpening} caption="screenshot.png" loading>
            <span className="block h-24 w-40 rounded bg-primary-soft" />
          </ThumbnailButton>
        </Samples>
      )
    },
    {
      name: "ThumbnailTile",
      components: ["ThumbnailTile"],
      render: (text) => (
        <div className="grid w-80 grid-cols-4 gap-2">
          <ThumbnailTile label={text.openThumbnail}>
            <span className="absolute inset-0 bg-primary-soft" />
          </ThumbnailTile>
          <ThumbnailTile label={text.thumbnailOpening} loading>
            <span className="absolute inset-0 bg-primary-soft" />
          </ThumbnailTile>
          <ThumbnailTile label={text.openThumbnail}>
            <ImageIcon aria-hidden="true" className="size-5" />
            <span className="max-w-full truncate text-caption">{thumbnailSample.name}</span>
          </ThumbnailTile>
          <ThumbnailTile label={text.moreThumbnails}>{thumbnailSample.more}</ThumbnailTile>
        </div>
      )
    },
    {
      name: "Starter",
      components: ["Starter", "StarterList"],
      render: (text) => (
        <div className="grid max-w-2xl gap-6" data-gallery-sample="starters">
          <StarterList label={text.starterListLabel}>
            <Starter
              icon={<SkillIcon icon="spreadsheet" size="lg" />}
              title={text.starterSheet}
              hint={text.starterSheetHint}
            />
            <Starter
              icon={<SkillIcon icon="document" size="lg" />}
              title={text.starterLetter}
              hint={text.starterLetterHint}
            />
            <Starter
              icon={<SkillIcon icon="guide" size="lg" />}
              title={text.starterGuide}
              hint={text.starterGuideHint}
            />
            <Starter icon={<SkillIcon size="lg" />} title={text.starterPlain} />
            <Starter icon={<StarterIcon icon="calendar" />} title={text.starterManyTitles[2]} />
            <Starter icon={<StarterIcon />} title={text.starterManyTitles[7]} />
            <Starter
              icon={<SkillIcon icon="pdf" size="lg" />}
              title={text.starterPdf}
              hint={text.starterPdfHint}
              disabled
            />
          </StarterList>
          <Samples label={text.starterMany}>
            <StarterList
              label={text.starterListLabel}
              more={{ show: text.starterMore, hide: text.starterFewer }}
            >
              {text.starterManyTitles.map((title, index) => (
                <Starter
                  key={title}
                  icon={<StarterIcon icon={manyStarterIcons[index]} size="sm" />}
                  title={title}
                />
              ))}
            </StarterList>
          </Samples>
        </div>
      )
    },
    {
      name: "Choice",
      components: ["Choice", "ChoiceList"],
      render: (text) => (
        <div className="grid max-w-md gap-6" data-gallery-sample="choices">
          <ChoiceList label={text.choiceQuestion}>
            <Choice
              title={text.choiceOnlyMe}
              hint={text.choiceOnlyMeHint}
              mark={
                <Badge tone="accent" size="sm">
                  {text.choiceRecommended}
                </Badge>
              }
            />
            <Choice title={text.choiceTeam} hint={text.choiceTeamHint} />
          </ChoiceList>
          <ChoiceList label={text.choiceQuestion}>
            <Choice title={text.choiceOnlyMe} hint={text.choiceOnlyMeHint} chosen disabled />
            <Choice title={text.choiceTeam} hint={text.choiceTeamHint} disabled />
          </ChoiceList>
        </div>
      )
    },
    {
      name: "RunLiveOnce",
      components: ["RunLiveOnce"],
      render: (text) => (
        <>
          <Samples>
            {liveOnceStates.map((state) => (
              <RunLiveOnce
                key={state}
                state={state}
                onText={text.liveOnceOn}
                onSwitchOn={() => undefined}
              />
            ))}
          </Samples>
          <LiveOnceSample text={text} />
        </>
      )
    }
  ]
};
