/**
 * The one table of file name extensions and their media types. A file whose source names no
 * type (a connector, a workspace, a skill folder) takes its type from here, so the same file
 * has the same type wherever it comes from. For a type with several extensions, the first
 * listed is the one a name without an extension gets.
 */
const MEDIA_TYPES_BY_EXTENSION: Readonly<Record<string, string>> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  html: "text/html",
  htm: "text/html",
  ics: "text/calendar",
  json: "application/json",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  py: "text/x-python",
  sh: "application/x-sh",
  pdf: "application/pdf",
  rtf: "application/rtf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
  zip: "application/zip",
  bmp: "image/bmp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  tiff: "image/tiff",
  tif: "image/tiff",
  heic: "image/heic"
};

/** Types sent under an older or unofficial name, by the name the table uses. */
const MEDIA_TYPE_ALIASES: Readonly<Record<string, string>> = {
  "text/xml": "application/xml",
  "text/x-markdown": "text/markdown",
  "application/javascript": "text/javascript",
  "application/x-yaml": "application/yaml"
};

const EXTENSIONS_BY_MEDIA_TYPE: ReadonlyMap<string, string> = new Map(
  Object.entries(MEDIA_TYPES_BY_EXTENSION)
    .reverse()
    .map(([extension, mediaType]) => [mediaType, extension])
);

/**
 * The media type of a file by the extension of its name or path (`a/b.DOCX`, or `.docx` alone).
 * `undefined` where there is none or it is unknown; the caller decides the fallback.
 */
export function mediaTypeOfFileName(name: string): string | undefined {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot < 0) return undefined;
  const extension = base.slice(dot + 1).toLowerCase();
  return Object.hasOwn(MEDIA_TYPES_BY_EXTENSION, extension)
    ? MEDIA_TYPES_BY_EXTENSION[extension]
    : undefined;
}

/** The usual extension of a media type, without the dot; parameters are ignored. */
export function fileExtensionOfMediaType(mediaType: string): string | undefined {
  const type = mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return EXTENSIONS_BY_MEDIA_TYPE.get(MEDIA_TYPE_ALIASES[type] ?? type);
}
