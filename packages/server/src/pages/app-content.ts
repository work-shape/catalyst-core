import { appStorageBootstrap, type AppStorageBootstrap } from "./app-storage";
import type { ClientInstanceId, FileSetId, ServedFileSetAsset } from "@work-shape/catalyst-core";
import { APP_MODES } from "@work-shape/catalyst-core";
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { FRAME_OPTIONS_HEADERS, frameAncestors } from "../http/framing";
import { PREVIEW_CAPTURE_SOURCE } from "./preview-capture-source";

// Serving a Page: the files of one file set, to the frame that shows it and to nobody else.
//
// A Page is HTML and script an agent wrote, so it is held the way a generated view is held
// (`view-shell.ts`), for the same reason: a content policy cannot stop a document from moving
// its own frame to another host with data in the address, and the policy of the document that
// holds the frame can. So an HTML file of a file set is never answered as it is stored. It is
// answered as a shell document that holds the stored HTML in a `srcdoc` frame. The header of
// the shell carries `frame-src 'none'`, and a `srcdoc` frame takes over the policies of the
// document that holds it and resolves relative addresses against that document's address. The
// Page therefore runs under the header below, loads its files from below the address of the
// shell, and can navigate nowhere.
//
// The address holds a token. It is minted after the check that a viewer may read the Page, it
// is valid for `APP_CONTENT_TOKEN_TTL_SECONDS`, and it names that viewer. A request below the
// address is served while the viewer it names may still read the Page: the account is active
// and reads the conversation the Page belongs to. That is asked again for every token every
// `APP_CONTENT_VIEWER_CHECK_SECONDS`, so an address stops serving at most that long after its
// viewer lost access. While the viewer keeps access the address serves whoever holds it: it is
// not bound to the viewer's sign-in session, and signing out does not end it early. A picture
// of a preview can show an address to everyone who reads the conversation, so every address
// the viewer was given of the pictured Page or App before the picture was stored ends with it,
// at once and not after the viewer check's window (`addressShownInPicture`).

/**
 * How long an address a frame was given stays valid, for anyone who holds it. A frame that
 * outlives it asks for a new one.
 */
export const APP_CONTENT_TOKEN_TTL_SECONDS = 3600;
/** The purpose of the key. Another value here is another key from the same secret. */
const APP_CONTENT_KEY_LABEL = "app-content/v1";
const APP_CONTENT_KEY_BYTES = 32;
/** Longer than any token this file mints. A longer one is refused before it is read. */
const APP_CONTENT_TOKEN_MAX_CHARS = 512;

/** The key that signs content tokens, derived from a secret the instance already holds. */
export function deriveAppContentKey(secret: string): Uint8Array {
  return new Uint8Array(
    hkdfSync("sha256", secret, new Uint8Array(0), APP_CONTENT_KEY_LABEL, APP_CONTENT_KEY_BYTES)
  );
}

export interface AppContentClaims {
  fileSetId: FileSetId;
  /**
   * The user the address was minted for, after the check that this user may read the Page. A
   * condition of every answer: the address serves while this user may still read the Page.
   */
  viewerId: string;
  /** One mount of the frame. */
  pageSessionId: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  /**
   * When the address was minted, in milliseconds since the epoch. An address minted before it
   * was signed in has none and counts as minted a lifetime before it expires.
   */
  issuedAt?: number;
  /**
   * Which view of an App the address was asked for. The draft and the published revision can
   * be one file set, right after a publish or a discarded draft, so the file set alone does not
   * say which of the two a frame shows. A call the frame makes is decided by this. An address
   * of a Page of a conversation names none.
   */
  mode?: AppContentMode;
}

/** The two views of an App an address can be minted for. */
export type AppContentMode = (typeof APP_MODES)[number];

/**
 * The view of an App a frame shows. The file set does not say it: right after a publish or a
 * discarded draft the draft and the published revision are one file set. An address that asked
 * for the published view counts as that only while its file set is still what is published,
 * and an address that names no view is taken as a draft.
 */
export function appContentView(
  mode: AppContentMode | undefined,
  asset: Pick<ServedFileSetAsset, "publishedRevisionId" | "revisionIds">
): AppContentMode {
  return mode === "published" &&
    asset.publishedRevisionId !== undefined &&
    asset.revisionIds.includes(asset.publishedRevisionId)
    ? "published"
    : "draft";
}

export type AppContentTokenRefusal = "token_invalid" | "token_expired";

const payloadSchema = z
  .object({
    u: z.string().min(1),
    s: z.string().min(1),
    e: z.number().int().positive(),
    i: z.number().int().positive().optional(),
    m: z.enum(APP_MODES).optional()
  })
  .strict();

/**
 * The token is `<payload>.<mac>`, both base64url. The payload names viewer, page session,
 * expiry and, for an App, the view it was asked for. The file set is not in it: the MAC covers the file set id of the address the token
 * stands in, so a token moved to another file set's address does not verify.
 */
export function mintAppContentToken(
  key: Uint8Array,
  clientInstanceId: ClientInstanceId,
  claims: AppContentClaims
): string {
  const payload = Buffer.from(
    JSON.stringify({
      u: claims.viewerId,
      s: claims.pageSessionId,
      e: claims.expiresAt,
      ...(claims.issuedAt === undefined ? {} : { i: claims.issuedAt }),
      ...(claims.mode === undefined ? {} : { m: claims.mode })
    })
  ).toString("base64url");
  return `${payload}.${mac(key, clientInstanceId, claims.fileSetId, payload).toString("base64url")}`;
}

/** Checks a token for the file set of its address. Expiry is only told of a token that verifies. */
export function checkAppContentToken(
  key: Uint8Array,
  clientInstanceId: ClientInstanceId,
  input: { token: string; fileSetId: FileSetId; nowSeconds: number }
): { ok: true; claims: AppContentClaims } | { ok: false; refusal: AppContentTokenRefusal } {
  const invalid = { ok: false, refusal: "token_invalid" } as const;
  if (input.token.length > APP_CONTENT_TOKEN_MAX_CHARS) {
    return invalid;
  }
  const [payload, signature, ...rest] = input.token.split(".");
  if (!payload || !signature || rest.length > 0) {
    return invalid;
  }
  const expected = mac(key, clientInstanceId, input.fileSetId, payload);
  const given = Buffer.from(signature, "base64url");
  // Decoding drops characters outside the alphabet, so the text is compared as well: one
  // token has one spelling.
  if (
    given.byteLength !== expected.byteLength ||
    !timingSafeEqual(given, expected) ||
    given.toString("base64url") !== signature
  ) {
    return invalid;
  }
  const parsed = payloadSchema.safeParse(readJson(Buffer.from(payload, "base64url").toString()));
  if (!parsed.success) {
    return invalid;
  }
  if (input.nowSeconds >= parsed.data.e) {
    return { ok: false, refusal: "token_expired" };
  }
  return {
    ok: true,
    claims: {
      fileSetId: input.fileSetId,
      viewerId: parsed.data.u,
      pageSessionId: parsed.data.s,
      expiresAt: parsed.data.e,
      ...(parsed.data.i === undefined ? {} : { issuedAt: parsed.data.i }),
      ...(parsed.data.m === undefined ? {} : { mode: parsed.data.m })
    }
  };
}

/**
 * The claims of a new address of a frame in the viewer's browser: valid for a lifetime from
 * `now`, and minted at `now`, which a later picture of the preview is compared with.
 */
export function browserFrameClaims(now: number): Pick<AppContentClaims, "expiresAt" | "issuedAt"> {
  return { expiresAt: Math.floor(now / 1000) + APP_CONTENT_TOKEN_TTL_SECONDS, issuedAt: now };
}

/**
 * When an address was minted. One minted before addresses held the moment counts as minted a
 * lifetime before it expires, which is never later than it was.
 */
export function appContentIssuedAt(claims: Pick<AppContentClaims, "expiresAt" | "issuedAt">) {
  return claims.issuedAt ?? (claims.expiresAt - APP_CONTENT_TOKEN_TTL_SECONDS) * 1000;
}

function mac(
  key: Uint8Array,
  clientInstanceId: ClientInstanceId,
  fileSetId: FileSetId,
  payload: string
): Buffer {
  // A JSON array: no value of one field can be read as part of another.
  return createHmac("sha256", key)
    .update(JSON.stringify([APP_CONTENT_KEY_LABEL, clientInstanceId, fileSetId, payload]))
    .digest();
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * How long the answer to "may the viewer of this token still read the Page" is kept. One Page
 * load is many file requests, and they share one answer. It is also the longest an address
 * keeps serving after its viewer lost access.
 */
export const APP_CONTENT_VIEWER_CHECK_SECONDS = 30;
/**
 * How many tokens an API process keeps an answer for. One entry is a token of about 200
 * characters and a promise, so the map stays below about 10 MB. Past it the oldest answer
 * goes, and the token it was for is asked about again with its next request.
 */
export const APP_CONTENT_VIEWER_CHECK_MAX_ENTRIES = 20_000;

/** The kept answers of one API process. */
export interface AppContentViewerChecks {
  /**
   * Whether the viewer of a verified token may still be served. `ask` reads the current state
   * and is called at most once per token and window, also for requests that arrive together.
   * A refusal is kept like a permission. An `ask` that fails is not kept.
   */
  allows(token: string, nowSeconds: number, ask: () => Promise<boolean>): Promise<boolean>;
}

export function createAppContentViewerChecks(): AppContentViewerChecks {
  // In the order the answers were asked for, so the first entry is always the oldest.
  const answers = new Map<string, { askedAt: number; allowed: Promise<boolean> }>();
  return {
    allows(token, nowSeconds, ask) {
      const kept = answers.get(token);
      // A clock that was set back does not make an answer last longer than its window.
      if (kept && Math.abs(nowSeconds - kept.askedAt) < APP_CONTENT_VIEWER_CHECK_SECONDS) {
        return kept.allowed;
      }
      answers.delete(token);
      for (const oldest of answers.keys()) {
        if (answers.size < APP_CONTENT_VIEWER_CHECK_MAX_ENTRIES) {
          break;
        }
        answers.delete(oldest);
      }
      const entry = { askedAt: nowSeconds, allowed: ask() };
      answers.set(token, entry);
      void entry.allowed.catch(() => {
        if (answers.get(token) === entry) {
          answers.delete(token);
        }
      });
      return entry.allowed;
    }
  };
}

const APP_CONTENT_SEGMENT = "app-content";
const APP_CONTENT_PREFIX = `/${APP_CONTENT_SEGMENT}/`;

/**
 * Whether a request may hold a token in its address: the router matched the content route, or
 * the address reads as one below its prefix. The framework's own request lines are not written
 * for such a request. The router's match is what decides for a request that is served; the
 * reading of the address covers the requests no route takes.
 */
export function holdsAppContentToken(request: {
  url?: string;
  routeOptions?: { url?: string };
}): boolean {
  return request.routeOptions?.url === APP_CONTENT_ROUTE || isAppContentAddress(request.url);
}

/** The path a frame loads a file set from. It ends with a slash and answers the entry file. */
export function appContentPath(fileSetId: FileSetId, token: string): string {
  return `${APP_CONTENT_PREFIX}${fileSetId}/${token}/`;
}

/** The route every address below the prefix reaches, as the router names it. */
const APP_CONTENT_ROUTE = `${APP_CONTENT_PREFIX}*`;

/**
 * Whether a request address is below the prefix of the content route, and so may hold a token.
 * It is read the way a router reads it and more loosely: escaped characters are unescaped,
 * case and repeated slashes do not count. An address the router turns away is matched too,
 * a malformed one included, so that it is kept out of logs and error bodies all the same.
 */
export function isAppContentAddress(url: string | undefined): boolean {
  // A request target may be a whole address, with scheme and host. Its path is what counts.
  const first = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*)?\/+([^/?#]*)/u.exec(url ?? "")?.[1] ?? "";
  const unescaped = first.replaceAll(/%([0-9A-Fa-f]{2})/gu, (_escape, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
  return unescaped.toLowerCase() === APP_CONTENT_SEGMENT;
}

/**
 * What a shell document adds to the policy: the one inline script it may run, and the outside
 * hosts its Page may connect to. The hosts are host names as `declaredExternalHostsOf` reads
 * them, which the policy names with `https://` and nothing else.
 */
export interface AppContentDocument {
  pageScriptHash: string;
  outsideHosts: readonly string[];
}

/**
 * The policy of every answer of the content route. It is the policy of the shell document and,
 * by inheritance, of the Page inside it. There is no setting that removes a part of it.
 *
 * `interfaceOrigins` are the origins the interface runs on. The shell is framed by the interface
 * and by no other site.
 */
function appContentPolicy(
  interfaceOrigins: readonly string[],
  document: AppContentDocument | undefined
): string {
  const outsideHosts = document?.outsideHosts ?? [];
  return [
    // No origin: the Page cannot read the instance's cookies or storage. Form submit
    // events run, but form-action below prevents sending to a navigation target.
    "sandbox allow-scripts allow-forms allow-downloads",
    "default-src 'none'",
    // 'self' is the instance. It takes no path; see `view-shell.ts` for why none is named.
    // No inline script and no eval: the build moves inline scripts into files. The one hash is
    // that of the platform's own script of this answer, which holds the Page.
    document ? `script-src 'self' 'sha256-${document.pageScriptHash}'` : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    // Only the outside hosts someone reviewed: those of a published revision of an App
    // (`app-outside-hosts.ts`). A Page in a conversation is never published and connects to
    // none, and neither does the instance: the kit reaches it through the frame's parent.
    outsideHosts.length > 0
      ? `connect-src ${outsideHosts.map((host) => `https://${host}`).join(" ")}`
      : "connect-src 'none'",
    // What holds the Page in its frame: it refuses every address the frame could move to.
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    // A worker is a second place scripts run in, and the Page's own script does not need one.
    "worker-src 'none'",
    frameAncestors(interfaceOrigins)
  ].join("; ");
}

/**
 * What every answer below the prefix of the content route carries, an error included.
 * `document` is given with a shell document.
 */
export function appContentHeaders(
  interfaceOrigins: readonly string[],
  document?: AppContentDocument
): Record<string, string> {
  return {
    "content-security-policy": appContentPolicy(interfaceOrigins, document),
    ...FRAME_OPTIONS_HEADERS,
    "x-content-type-options": "nosniff",
    // The address holds the token. No request the Page causes names it to anyone.
    "referrer-policy": "no-referrer",
    // Chromium's own lookups for links. The meta element of the Page document says it again.
    "x-dns-prefetch-control": "off",
    // The frame has no origin: a module script is fetched in CORS mode without credentials.
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
    // The answer depends on what the request is for, so a cache keeps one per destination.
    vary: "Origin, Sec-Fetch-Dest"
  };
}

/** A file of a file set never changes, so a browser keeps it for as long as its address is valid. */
export function appContentCacheControl(remainingSeconds: number): string {
  return `private, max-age=${Math.max(0, Math.floor(remainingSeconds))}, immutable`;
}

/**
 * Whether a request may be answered with a file. A browser says what a request is for. An HTML
 * file is a frame's and nothing else's: opened in a tab it would be a page an agent wrote under
 * the instance's own address. Every other file is refused to a navigation of any kind, because
 * an SVG file opened as a document is such a page too. A client that does not say what its
 * request is for gets an HTML file as the shell, which holds it wherever it is shown, and no
 * other file a browser would show as a document: such a file has no shell around it.
 */
export function appContentDestinationAllowed(
  fetchDestination: string | string[] | undefined,
  contentType: string
): boolean {
  const isHtml = isHtmlContentType(contentType);
  if (fetchDestination === undefined) {
    return isHtml || !rendersAsDocument(contentType);
  }
  if (typeof fetchDestination !== "string") {
    return false;
  }
  return isHtml ? fetchDestination === "iframe" : !NAVIGATION_DESTINATIONS.has(fetchDestination);
}

/** Whether a browser that is handed a file of this type as a page runs or lays out its markup. */
function rendersAsDocument(contentType: string): boolean {
  return /^(?:text\/html|image\/svg\+xml|(?:application|text)\/(?:[a-z0-9.+-]+\+)?xml)\s*(?:;|$)/iu.test(
    contentType
  );
}

const NAVIGATION_DESTINATIONS = new Set([
  "document",
  "iframe",
  "frame",
  "object",
  "embed",
  "fencedframe"
]);

export function isHtmlContentType(contentType: string): boolean {
  return /^(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/iu.test(contentType);
}

// What the guard reports of the Page (PREVIEW-STATUS-1): uncaught errors, unhandled rejections,
// `console.error`, content policy violations, and whether the Page drew anything once it
// settled: after load, 1.5 seconds without a new entry, at most 8 seconds. It posts the report
// to the interface, the window above the shell, once settled and again a second after each
// change. At most 10 distinct entries with counts, each cut at 1000 characters: the interface
// scrubs and bounds the report before it goes anywhere, and the instance does so again, because
// the Page shares this realm and can write into what is collected or post a report itself.
// `console.error` keeps its string arguments; an object reads `[Object]` and an array
// `[Array]`. It never throws into the Page: a collector that fails reports nothing.
export const PREVIEW_COLLECTOR_SOURCE = `function (win, host) {
  "use strict";
  var MAX_ENTRIES = 10;
  var MAX_CHARS = 1000;
  var MAX_COUNT = 1000000000;
  var QUIET_MS = 1500;
  var SETTLE_MAX_MS = 8000;
  var RESEND_MS = 1000;
  var apply = win.Reflect.apply;
  var describe = win.Object.getOwnPropertyDescriptor;
  function getter(prototype, name) {
    var found = prototype && describe(prototype, name);
    var get = found && found.get;
    return function (self) {
      return get ? apply(get, self, []) : self[name];
    };
  }
  var doc = win.document;
  var now = win.Date.now;
  var floor = win.Math.floor;
  var setTimer = win.setTimeout;
  var listen = win.EventTarget.prototype.addEventListener;
  var stringOf = win.String;
  var isArray = win.Array.isArray;
  var isPrototypeOf = win.Object.prototype.isPrototypeOf;
  var slice = win.String.prototype.slice;
  var trim = win.String.prototype.trim;
  var join = win.Array.prototype.join;
  var exec = win.RegExp.prototype.exec;
  var errorPrototype = win.Error.prototype;
  var errorEventPrototype = win.ErrorEvent ? win.ErrorEvent.prototype : null;
  var errorMessage = getter(errorEventPrototype, "message");
  var errorFile = getter(errorEventPrototype, "filename");
  var errorLine = getter(errorEventPrototype, "lineno");
  var errorColumn = getter(errorEventPrototype, "colno");
  var errorValue = getter(errorEventPrototype, "error");
  var rejectionPrototype = win.PromiseRejectionEvent ? win.PromiseRejectionEvent.prototype : null;
  var rejectionReason = getter(rejectionPrototype, "reason");
  var violationPrototype = win.SecurityPolicyViolationEvent
    ? win.SecurityPolicyViolationEvent.prototype
    : null;
  var violatedDirective = getter(violationPrototype, "effectiveDirective");
  var blockedAddress = getter(violationPrototype, "blockedURI");
  var violationFile = getter(violationPrototype, "sourceFile");
  var violationLine = getter(violationPrototype, "lineNumber");
  var bodyOf = getter(win.Document.prototype, "body");
  var visibleText = win.HTMLElement && describe(win.HTMLElement.prototype, "innerText")
    ? getter(win.HTMLElement.prototype, "innerText")
    : getter(win.Node.prototype, "textContent");
  var queryAll = win.Document.prototype.querySelectorAll;
  var rectOf = win.Element.prototype.getBoundingClientRect;
  var ORIGIN = /^[a-z][a-z0-9+.-]*:\\/\\/[^\\/?#]*/i;
  var SCHEME = /^[a-z][a-z0-9+.-]*/i;
  var DRAWN = "img,svg,canvas,video,picture,input,button,select,textarea";

  var entries = [];
  var more = 0;
  var settled = false;
  var loadedAt = -1;
  var lastAt = now();
  var pending = false;

  function errorText(error) {
    var name = error.name;
    var message = error.message;
    return (typeof name === "string" && name ? name : "Error") +
      (typeof message === "string" && message ? ": " + message : "");
  }
  function text(value) {
    try {
      if (typeof value === "string") {
        return value;
      }
      if (value === null || (typeof value !== "object" && typeof value !== "function")) {
        return stringOf(value);
      }
      if (isArray(value)) {
        return "[Array]";
      }
      if (apply(isPrototypeOf, errorPrototype, [value])) {
        return errorText(value);
      }
    } catch (error) {}
    return "[Object]";
  }
  function bounded(value) {
    return typeof value === "string" ? apply(slice, value, [0, MAX_CHARS]) : undefined;
  }
  function add(kind, message, file, line, column) {
    message = bounded(message) || "";
    file = bounded(file) || undefined;
    line = typeof line === "number" && line >= 0 && line <= MAX_COUNT && floor(line) === line
      ? line
      : undefined;
    column = typeof column === "number" && column > 0 && column <= MAX_COUNT && floor(column) === column
      ? column
      : undefined;
    for (var index = 0; index < entries.length; index += 1) {
      var entry = entries[index];
      if (entry.kind === kind && entry.message === message && entry.file === file && entry.line === line && entry.column === column) {
        if (entry.count < MAX_COUNT) {
          entry.count += 1;
        }
        changed();
        return;
      }
    }
    if (entries.length >= MAX_ENTRIES) {
      if (more < MAX_COUNT) {
        more += 1;
      }
      changed();
      return;
    }
    var added = { kind: kind, message: message, count: 1 };
    if (file !== undefined) {
      added.file = file;
    }
    if (line !== undefined) {
      added.line = line;
    }
    if (column !== undefined) {
      added.column = column;
    }
    entries[entries.length] = added;
    changed();
  }
  function changed() {
    lastAt = now();
    if (settled && !pending) {
      pending = true;
      apply(setTimer, win, [send, RESEND_MS]);
    }
  }
  function drewSomething() {
    try {
      var body = bodyOf(doc);
      if (!body) {
        return false;
      }
      var shown = visibleText(body);
      if (typeof shown === "string" && apply(trim, shown, []).length > 0) {
        return true;
      }
      var drawn = apply(queryAll, doc, [DRAWN]);
      for (var index = 0; index < drawn.length; index += 1) {
        var rect = apply(rectOf, drawn[index], []);
        if (rect.width > 0 && rect.height > 0) {
          return true;
        }
      }
      return false;
    } catch (error) {
      return undefined;
    }
  }
  function send() {
    pending = false;
    var listed = [];
    for (var index = 0; index < entries.length; index += 1) {
      var entry = entries[index];
      var copy = { kind: entry.kind, message: entry.message, count: entry.count };
      if (entry.file !== undefined) {
        copy.file = entry.file;
      }
      if (entry.line !== undefined) {
        copy.line = entry.line;
      }
      if (entry.column !== undefined) {
        copy.column = entry.column;
      }
      listed[index] = copy;
    }
    var report = { settled: true, entries: listed, more: more };
    var drew = drewSomething();
    if (drew !== undefined) {
      report.empty = !drew;
    }
    try {
      // The bridge's mark and version: catalystBridge 1.
      host.postMessage({ catalystBridge: 1, type: "report", report: report }, "*");
    } catch (error) {}
  }
  function check() {
    if (settled) {
      return;
    }
    var at = now();
    if (at - loadedAt >= SETTLE_MAX_MS || at - lastAt >= QUIET_MS) {
      settled = true;
      send();
      return;
    }
    var wait = (lastAt + QUIET_MS < loadedAt + SETTLE_MAX_MS ? lastAt + QUIET_MS : loadedAt + SETTLE_MAX_MS) - at;
    apply(setTimer, win, [check, wait > 0 ? wait : 0]);
  }
  function guarded(handle) {
    return function (event) {
      try {
        handle(event);
      } catch (error) {}
    };
  }

  apply(listen, win, ["error", guarded(function (event) {
    // A file that failed to load is an error event too, but no ErrorEvent.
    if (!errorEventPrototype || !apply(isPrototypeOf, errorEventPrototype, [event])) {
      return;
    }
    var value = errorValue(event);
    var message = errorMessage(event);
    add("error", message || (value === undefined ? "Error" : text(value)), errorFile(event), errorLine(event), errorColumn(event));
  }), true]);
  apply(listen, win, ["unhandledrejection", guarded(function (event) {
    var reason = rejectionPrototype ? rejectionReason(event) : event.reason;
    var stack = reason && typeof reason.stack === "string" ? reason.stack : "";
    // V8: "at fn (url:line:column)"; Firefox/WebKit: "fn@url:line:column".
    var frame = apply(exec, /^(?:[^\\n]*\\n\\s*at [^\\n]*?|[^\\n]*?@)(https?:\\/\\/[^\\s)]+|about:srcdoc):(\\d+):(\\d+)\\)?(?:\\n|$)/i, [stack]);
    add("rejection", text(reason), frame && frame[1], frame ? +frame[2] : undefined, frame ? +frame[3] : undefined);
  }), true]);
  apply(listen, win, ["securitypolicyviolation", guarded(function (event) {
    var directive = violatedDirective(event);
    var blocked = blockedAddress(event);
    var origin = typeof blocked === "string" ? apply(exec, ORIGIN, [blocked]) || apply(exec, SCHEME, [blocked]) : null;
    add(
      "policy",
      (typeof directive === "string" && directive ? directive : "policy") +
        (origin ? " blocked " + origin[0] : ""),
      violationFile(event),
      violationLine(event)
    );
  }), true]);
  apply(listen, win, ["load", guarded(function () {
    loadedAt = now();
    if (lastAt < loadedAt) {
      lastAt = loadedAt;
    }
    apply(setTimer, win, [check, QUIET_MS]);
  })]);

  var console = win.console;
  var original = console && console.error;
  if (typeof original === "function") {
    console.error = function () {
      try {
        var parts = [];
        for (var index = 0; index < arguments.length; index += 1) {
          parts[index] = text(arguments[index]);
        }
        add("console", apply(join, parts, [" "]));
      } catch (error) {}
      return apply(original, console, arguments);
    };
  }
}`;

// The platform's own script of a Page frame. It is the only thing in the document the frame is
// given, and the stored HTML is a text in it: the script writes the HTML into the document as
// its last step. So there is no Page before the guard is in place. A script that does not run,
// because the policy does not name its hash or because it throws, leaves an empty document, and
// there is no second request that could fail between the guard and the Page.
//
// What the header cannot do is done here. A link in a Page leads nowhere, because the shell
// refuses the address. But a click with a modifier key or the middle button opens the address
// in a new tab outside the frame, a person can drag a link out or open it from the context
// menu, and a script can send packets over WebRTC. So in a Page:
//
// - a link, an image map area and an SVG link have no address. It is removed as soon as it is
//   in the document or in a shadow tree, and a Page moves between its views with a listener
//   and its router's memory history. Every address goes, `#fragment` too: in a `srcdoc` frame
//   the browser resolves it against the address of the shell.
// - a click on a link with a modifier key or another button than the first is cancelled, and so
//   is such a click into a closed shadow tree, where the script cannot see what was clicked.
// - there is no frame inside the Page. A frame a Page writes would be a document of its own
//   that this script does not run in.
// - the document cannot be opened again, which would drop the listeners of this script, and
//   the calls that parse declarative shadow trees are gone.
// - the WebRTC constructors are removed by name.
//
// It runs in the same realm as the Page's scripts, so it is hardening and not a boundary like
// the header: it takes what it needs from the built-in objects before a script of the Page can
// change them, and it closes the ways around it that are known. `e2e/view-exits.spec.ts` holds
// one test per way.
const PAGE_GUARD_SOURCE = `(function (page) {
  "use strict";
  try {
    guard();
  } catch (error) {
    // Without the guard there is no Page: what was parsed so far goes and nothing follows.
    window.stop();
    document.documentElement.remove();
    throw error;
  }
  function guard() {
  var apply = Reflect.apply;
  var write = Document.prototype.write;
  var describe = Object.getOwnPropertyDescriptor;
  var define = Object.defineProperty;
  function getter(prototype, name) {
    var get = describe(prototype, name).get;
    return function (self) {
      return apply(get, self, []);
    };
  }
  function method(prototype, name) {
    var call = prototype[name];
    return function (self, first, second, third) {
      return apply(call, self, [first, second, third]);
    };
  }
  var nodeType = getter(Node.prototype, "nodeType");
  var localName = getter(Element.prototype, "localName");
  var listLength = getter(NodeList.prototype, "length");
  var listItem = method(NodeList.prototype, "item");
  var attributesOf = getter(Element.prototype, "attributes");
  var attributeCount = getter(NamedNodeMap.prototype, "length");
  var attributeAt = method(NamedNodeMap.prototype, "item");
  var attributeName = getter(Attr.prototype, "localName");
  var removeAttributeNode = method(Element.prototype, "removeAttributeNode");
  var removeElement = method(Element.prototype, "remove");
  var queryElement = method(Element.prototype, "querySelectorAll");
  var queryFragment = method(DocumentFragment.prototype, "querySelectorAll");
  var queryDocument = method(Document.prototype, "querySelectorAll");
  var recordType = getter(MutationRecord.prototype, "type");
  var recordTarget = getter(MutationRecord.prototype, "target");
  var recordAdded = getter(MutationRecord.prototype, "addedNodes");
  var observe = method(MutationObserver.prototype, "observe");
  var preventDefault = method(Event.prototype, "preventDefault");
  var composedPath = method(Event.prototype, "composedPath");
  var button = getter(MouseEvent.prototype, "button");
  var modifiers = [
    getter(MouseEvent.prototype, "ctrlKey"),
    getter(MouseEvent.prototype, "metaKey"),
    getter(MouseEvent.prototype, "shiftKey"),
    getter(MouseEvent.prototype, "altKey")
  ];
  var attachShadow = method(Element.prototype, "attachShadow");
  var listen = method(EventTarget.prototype, "addEventListener");
  var closedHosts = new WeakSet();
  var isClosedHost = method(WeakSet.prototype, "has");
  var addClosedHost = method(WeakSet.prototype, "add");

  var webRtc = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"];
  for (var index = 0; index < webRtc.length; index += 1) {
    try {
      delete window[webRtc[index]];
    } catch (error) {}
  }

  function refuse(owner, name) {
    if (!(name in owner)) {
      return;
    }
    define(owner, name, {
      value: function () {
        throw new TypeError("A Page cannot call " + name + "().");
      },
      writable: false,
      configurable: false
    });
  }
  refuse(Document.prototype, "open");
  refuse(Document.prototype, "write");
  refuse(Document.prototype, "writeln");
  refuse(Document, "parseHTMLUnsafe");
  refuse(Document, "parseHTML");
  refuse(Element.prototype, "setHTMLUnsafe");
  refuse(Element.prototype, "setHTML");
  refuse(ShadowRoot.prototype, "setHTMLUnsafe");
  refuse(ShadowRoot.prototype, "setHTML");

  // By local name, whatever the prefix: the address of a link in an SVG is one of XLink.
  function isAddress(attribute) {
    var name = attributeName(attribute);
    return name === "href" || name === "xlink:href" || name === "ping";
  }
  var FRAMES = "iframe,frame,frameset,object,embed,fencedframe,portal";
  function isElement(node) {
    return nodeType(node) === 1;
  }
  function isLink(node) {
    var name = localName(node);
    return name === "a" || name === "area";
  }
  function isFrame(node) {
    var name = localName(node);
    return (
      name === "iframe" ||
      name === "frame" ||
      name === "frameset" ||
      name === "object" ||
      name === "embed" ||
      name === "fencedframe" ||
      name === "portal"
    );
  }
  function hasAddress(link) {
    var attributes = attributesOf(link);
    for (var index = attributeCount(attributes) - 1; index >= 0; index -= 1) {
      if (isAddress(attributeAt(attributes, index))) {
        return true;
      }
    }
    return false;
  }
  function strip(link) {
    var attributes = attributesOf(link);
    for (var index = attributeCount(attributes) - 1; index >= 0; index -= 1) {
      var attribute = attributeAt(attributes, index);
      if (isAddress(attribute)) {
        removeAttributeNode(link, attribute);
      }
    }
  }
  function each(list, act) {
    for (var index = 0, length = listLength(list); index < length; index += 1) {
      act(listItem(list, index));
    }
  }
  function sweep(node) {
    var type = nodeType(node);
    if (type === 1) {
      if (isFrame(node)) {
        removeElement(node);
        return;
      }
      if (isLink(node)) {
        strip(node);
      }
    }
    var query = type === 1 ? queryElement : type === 9 ? queryDocument : type === 11 ? queryFragment : null;
    if (query) {
      each(query(node, FRAMES), removeElement);
      each(query(node, "a,area"), strip);
    }
  }
  var observer = new MutationObserver(function (records) {
    for (var index = 0; index < records.length; index += 1) {
      var record = records[index];
      if (recordType(record) === "attributes") {
        var target = recordTarget(record);
        if (isLink(target) && hasAddress(target)) {
          strip(target);
        }
      } else {
        each(recordAdded(record), sweep);
      }
    }
  });
  // No attribute filter: a filter leaves out every attribute that setAttributeNS sets.
  var watched = { subtree: true, childList: true, attributes: true };
  function watch(root) {
    observe(observer, root, watched);
    sweep(root);
  }
  watch(document);

  // A shadow tree is not below the document, so each one is watched as it is made.
  define(Element.prototype, "attachShadow", {
    value: function (init) {
      var root = attachShadow(this, init);
      if (init && init.mode !== "open") {
        addClosedHost(closedHosts, this);
      }
      watch(root);
      return root;
    },
    writable: false,
    configurable: false
  });

  function cancel(event) {
    var modified = button(event) !== 0;
    for (var index = 0; index < modifiers.length; index += 1) {
      modified = modified || modifiers[index](event);
    }
    var path = composedPath(event);
    for (var step = 0; step < path.length; step += 1) {
      var node = path[step];
      if (node === window || !isElement(node)) {
        continue;
      }
      if (
        (isLink(node) && (modified || hasAddress(node))) ||
        (modified && isClosedHost(closedHosts, node))
      ) {
        preventDefault(event);
        return;
      }
    }
  }
  var events = ["click", "auxclick", "dragstart"];
  for (var kind = 0; kind < events.length; kind += 1) {
    listen(window, events[kind], cancel, true);
  }

  // What the Page does is reported to the interface. A collector that fails leaves the Page.
  try {
    (${PREVIEW_COLLECTOR_SOURCE})(window, window.parent.parent);
  } catch (error) {}
  // A picture of the Page when a run asks for one (PREVIEW-SEE-1). It waits for the interface.
  try {
    (${PREVIEW_CAPTURE_SOURCE})(window, window.parent.parent);
  } catch (error) {}

  // The Page, now that everything above holds. The parser reads it from here on.
  apply(write, document, [page]);
  }
})`;

/**
 * The script of one Page document: the guard, called with the stored HTML as a text. No `<` of
 * the HTML is in the script as such, so nothing in it ends the script element early.
 */
function composePageScript(storedHtml: string, storage?: AppStorageBootstrap): string {
  return `${storage ? appStorageBootstrap(storage) : ""}${PAGE_GUARD_SOURCE}(${JSON.stringify(storedHtml).replaceAll("<", "\\u003c")});`;
}

// The document the frame is given holds the platform's frame style and script and nothing else.
// The stored HTML is never searched for a place to put anything: a tag name in a comment or an
// attribute would be found too. What the script writes follows it in the head, and the parser
// merges a later `<html>`, `<head>` or `<body>` of the stored HTML.
function composePageDocument(pageScript: string): string {
  return [
    "<!doctype html><html><head>",
    '<meta charset="utf-8">',
    '<meta http-equiv="x-dns-prefetch-control" content="off">',
    `<style>${PAGE_FRAME_STYLE}</style>`,
    `<script>${pageScript}</script>`
  ].join("");
}

/**
 * The one rule the platform holds against a Page's own CSS: no margin on `html` and `body`. A
 * page that fills its frame with `height: 100%` would otherwise scroll by the browser's default
 * body margin, which `all: revert`, `unset` or `initial` on `body` brings back. Only an
 * `!important` rule outlasts those; everything else stays the Page's to style.
 */
const PAGE_FRAME_STYLE = "html,body{margin:0!important}";

const SHELL_STYLE =
  "html, body { height: 100%; margin: 0; overflow: hidden; } iframe { display: block; width: 100%; height: 100%; border: 0; }";

export interface PageShell {
  document: string;
  /** The SHA-256 of the one inline script of the Page document, as a policy names it. */
  pageScriptHash: string;
}

/**
 * The shell document for one HTML file of a file set. The Page's frame is written here, by the
 * server, with scripts, form events and downloads, but without an origin. It may write to the
 * clipboard (`allow="clipboard-write"`) and read nothing from it. The Page document is the
 * value of an attribute, so only the two characters that end or change an attribute value are
 * escaped. The answer that carries the shell names `pageScriptHash` in its policy.
 */
export function composePageShell(storedHtml: string, storage?: AppStorageBootstrap): PageShell {
  const pageScript = composePageScript(storedHtml, storage);
  const pageDocument = composePageDocument(pageScript);
  const document = [
    "<!doctype html>",
    '<html><head><meta charset="utf-8"><title>Page</title>',
    `<style>${SHELL_STYLE}</style>`,
    "</head><body>",
    `<iframe sandbox="allow-scripts allow-forms allow-downloads" allow="clipboard-write" title="Page" srcdoc="${escapeAttribute(pageDocument)}"></iframe>`,
    "</body></html>",
    ""
  ].join("\n");
  return { document, pageScriptHash: createHash("sha256").update(pageScript).digest("base64") };
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}
