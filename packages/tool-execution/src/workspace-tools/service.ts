import type { z } from "zod";
import type { ToolExecutionContext, ToolHandlerResult } from "@work-shape/catalyst-core";
import type {
  workspaceEditFileInputSchema,
  workspaceEditFileOutputSchema,
  workspaceWriteFileInputSchema,
  workspaceWriteFileOutputSchema
} from "../workspace-file-write-schemas";
import type {
  workspaceExecInputSchema,
  workspaceExecOutputSchema,
  workspaceImportFilesInputSchema,
  workspaceImportFilesOutputSchema,
  workspaceListFilesInputSchema,
  workspaceListFilesOutputSchema,
  workspacePreviewImagesInputSchema,
  workspacePreviewImagesOutputSchema,
  workspacePromoteArtifactInputSchema,
  workspacePromoteArtifactOutputSchema,
  workspaceReadFileInputSchema,
  workspaceReadFileOutputSchema
} from "../workspace-tool-schemas";
import {
  resolveWorkspaceToolDependencies,
  type WorkspaceCommandServiceOptions,
  type WorkspaceToolDependencies
} from "./dependencies";
import { editWorkspaceFile } from "./edit-file";
import { execWorkspaceCommand } from "./exec";
import { importWorkspaceFiles } from "./import-files";
import { listWorkspaceFiles } from "./list-files";
import { previewWorkspaceImages } from "./preview-images";
import { promoteWorkspaceArtifact } from "./promote-artifact";
import { readWorkspaceFile } from "./read-file";
import {
  openWorkspaceFile,
  removeSavedWorkspaceFile,
  saveWorkspaceFile,
  type OpenedWorkspaceFile,
  type SaveWorkspaceFileInput,
  type SavedWorkspaceFile
} from "./saved-file";
import { writeWorkspaceFile } from "./write-file";

/** The workspace tools as one object, for callers that run a tool without the registry. */
export class WorkspaceCommandService {
  readonly dependencies: WorkspaceToolDependencies;

  constructor(options: WorkspaceCommandServiceOptions) {
    this.dependencies = resolveWorkspaceToolDependencies(options);
  }

  exec(
    input: z.infer<typeof workspaceExecInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspaceExecOutputSchema>>> {
    return execWorkspaceCommand(this.dependencies, input, context);
  }

  listFiles(
    input: z.infer<typeof workspaceListFilesInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspaceListFilesOutputSchema>>> {
    return listWorkspaceFiles(this.dependencies, input, context);
  }

  importFiles(
    input: z.infer<typeof workspaceImportFilesInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspaceImportFilesOutputSchema>>> {
    return importWorkspaceFiles(this.dependencies, input, context);
  }

  readFile(
    input: z.infer<typeof workspaceReadFileInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspaceReadFileOutputSchema>>> {
    return readWorkspaceFile(this.dependencies, input, context);
  }

  writeFile(
    input: z.infer<typeof workspaceWriteFileInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspaceWriteFileOutputSchema>>> {
    return writeWorkspaceFile(this.dependencies, input, context);
  }

  editFile(
    input: z.infer<typeof workspaceEditFileInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspaceEditFileOutputSchema>>> {
    return editWorkspaceFile(this.dependencies, input, context);
  }

  promoteArtifact(
    input: z.infer<typeof workspacePromoteArtifactInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspacePromoteArtifactOutputSchema>>> {
    return promoteWorkspaceArtifact(this.dependencies, input, context);
  }

  previewImages(
    input: z.infer<typeof workspacePreviewImagesInputSchema>,
    context: ToolExecutionContext
  ): Promise<ToolHandlerResult<z.infer<typeof workspacePreviewImagesOutputSchema>>> {
    return previewWorkspaceImages(this.dependencies, input, context);
  }

  /** Saves a file a call that is no workspace tool made, such as a Connection operation's. */
  saveFile(input: SaveWorkspaceFileInput): Promise<SavedWorkspaceFile> {
    return saveWorkspaceFile(this.dependencies, input);
  }

  /** Removes a file `saveFile` saved, unless its path was saved over since. */
  removeSavedFile(input: Parameters<typeof removeSavedWorkspaceFile>[1]): Promise<void> {
    return removeSavedWorkspaceFile(this.dependencies, input);
  }

  /** Opens a file by its path for a call that is no workspace tool, such as a Connection's. */
  openFile(
    input: Parameters<typeof openWorkspaceFile>[1]
  ): Promise<OpenedWorkspaceFile | undefined> {
    return openWorkspaceFile(this.dependencies, input);
  }
}
