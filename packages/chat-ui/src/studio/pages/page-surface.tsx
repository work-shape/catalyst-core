import { useQuery } from "@tanstack/react-query";
import { forgetWhenSessionEnds } from "../../shared/shell-session";
import { TriangleAlert } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from "react";
import type { AppBridgeContext, PagePreviewResponse } from "@work-shape/catalyst-api-client";
import {
  Button,
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  SegmentedControl,
  SegmentedControlItem
} from "@work-shape/catalyst-ui";
import { useWorkspaceApiClient } from "../../shared/api/workspace-api-client";
import { PageAppAction, PreviewNeedsAppNotice, PreviewStateLine } from "../apps/page-app-action";
import { useTranslation } from "../../shared/i18n";
import type { PageBuildError, SurfaceOf } from "../../chat/surface/surface";
import { createPageBridge, type PageBridge } from "./bridge-host";
import { useFrameCallTexts } from "./frame-call-texts";
import { FrameApprovalWait, type FrameWait } from "./frame-approval-wait";
import { FrameTestRun, type FrameTestRunShown } from "./frame-test-run";
import { GuardrailAnswer } from "../../chat/guardrails/guardrail-answer";
import type { GuardrailAnswerRef } from "../../chat/guardrails/guardrail-answer-model";
import { createFrameCalls, frameSessionProof, type FrameAddress } from "./frame-calls";
import { bytesToBase64, registerPreviewCaptureTarget } from "./preview-capture";
import { createPreviewReporter, type PreviewReporter } from "./preview-report";
import { DraftHostsNotice } from "./draft-hosts-notice";
import {
  keepPageAddress,
  pageIsGone,
  retryUnlessGone,
  type PageAddressState
} from "./page-address";
import { PageFiles } from "./page-files";
import { usePageConversationId, usePageHost } from "./page-host";
import { buildErrorCountLabel, buildErrorPlace } from "./page-save";
import { PreviewPane, type PreviewState } from "./preview-pane";
import { useInstance } from "../../shared/api/instance";

/** The two views of a Page: what it looks like, and the files it is made of. */
type PageView = "preview" | "files";

/**
 * How often the surface asks whether its Page is still there for the viewer. The address of a
 * Page stops serving within the same time after a viewer lost the conversation.
 */
const PAGE_ACCESS_CHECK_MS = 30_000;

/**
 * What the reader chose per Page, kept while the window lives: the view, and the route the Page
 * last reported. The header's switch and the content stand in different slots of the frame, so
 * the choice lives beside both. A new revision of the Page opens in the same view and on the
 * same route.
 */
const pageViews = new Map<string, PageView>();
const pageRoutes = new Map<string, string>();
const viewListeners = new Set<() => void>();

forgetWhenSessionEnds(() => {
  pageViews.clear();
  pageRoutes.clear();
  for (const listener of viewListeners) listener();
});

function subscribeToViews(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}

function usePageView(pageId: string): [PageView, (view: PageView) => void] {
  const view = useSyncExternalStore<PageView>(
    subscribeToViews,
    () => pageViews.get(pageId) ?? "preview",
    () => "preview"
  );
  return [
    view,
    (next) => {
      pageViews.set(pageId, next);
      for (const listener of viewListeners) {
        listener();
      }
    }
  ];
}

/** The switch between the views of a Page, in the header of its surface. */
function PageSurfaceActions({ pageId }: { pageId: string }) {
  const { t } = useTranslation();
  const [view, setView] = usePageView(pageId);
  return (
    <SegmentedControl
      size="sm"
      label={t("pages.view")}
      value={view}
      onValueChange={(next) => setView(next === "files" ? "files" : "preview")}
    >
      <SegmentedControlItem value="preview">{t("pages.preview")}</SegmentedControlItem>
      <SegmentedControlItem value="files">{t("pages.files")}</SegmentedControlItem>
    </SegmentedControl>
  );
}

/**
 * What the surface frame shows for a Page: the switch in its header and the revision as its
 * content, which reaches the frame's edges.
 */
export function pageSurfaceRendering(surface: SurfaceOf<"page">): {
  actions: ReactNode;
  content: ReactNode;
  flush: true;
} {
  return {
    actions: (
      <>
        <PageAppAction
          conversationId={surface.conversationId}
          pageId={surface.pageId}
          pageName={surface.title}
        />
        <PageSurfaceActions pageId={surface.pageId} />
      </>
    ),
    content: (
      <PageSurface
        // Another revision is another frame and another list of files.
        key={surface.key}
        name={surface.title}
        conversationId={surface.conversationId}
        pageId={surface.pageId}
        fileSetId={surface.fileSetId}
        buildErrors={surface.buildErrors}
      />
    ),
    flush: true
  };
}

/**
 * What the surface frame shows while a Page's first save builds: the place of its preview,
 * and what the build found when it refused the save.
 */
export function pageBuildingSurfaceRendering(surface: SurfaceOf<"page_building">): {
  content: ReactNode;
  flush: true;
} {
  return { content: <PageBuildingSurface surface={surface} />, flush: true };
}

function PageBuildingSurface({ surface }: { surface: SurfaceOf<"page_building"> }) {
  const { t } = useTranslation();
  const errors = surface.buildErrors ?? [];
  const refused = surface.failed === true || surface.buildErrors !== undefined;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="page-building-surface">
      <div className="min-h-0 flex-1">
        <PreviewPane
          source={undefined}
          state={refused ? "failed" : "starting"}
          title={t("pages.previewOf", { name: surface.title })}
          message={t(
            surface.failed === true
              ? "pages.cardFailed"
              : refused
                ? "pages.cardErrors"
                : "pages.cardBuilding"
          )}
        />
      </div>
      {errors.length > 0 ? <PageBuildErrors errors={errors} /> : null}
    </div>
  );
}

/** An address of the instance as the frame needs it: absolute, on the API's origin. */
export function pageFrameAddress(path: string, apiBaseUrl: string, pageAddress: string): string {
  return new URL(path, new URL(apiBaseUrl, pageAddress)).toString();
}

/**
 * One revision of a Page in the surface slot. It asks the instance for the address of the
 * revision, shows it in a sandboxed frame and answers the Page's bridge. While it is shown it
 * keeps asking whether the Page is still there for the viewer.
 */
function PageSurface({
  name,
  conversationId,
  pageId,
  fileSetId,
  buildErrors
}: {
  name: string;
  conversationId: string;
  pageId: string;
  fileSetId: string;
  buildErrors?: readonly PageBuildError[];
}) {
  const { t } = useTranslation();
  const { apiBaseUrl, client } = useWorkspaceApiClient();
  const { keys } = useInstance();
  const [view] = usePageView(pageId);
  const params = { conversationId, pageId };
  const detail = useQuery({
    queryKey: keys.pageDetail(conversationId, pageId),
    queryFn: () => client.pages.get({ params }),
    refetchInterval: PAGE_ACCESS_CHECK_MS,
    retry: retryUnlessGone
  });
  const preview = usePageAddress(conversationId, pageId, fileSetId);
  const address = preview.shown;
  // A call of this revision was refused because a preview is no App. Each revision is a new
  // mount of the surface, so a new revision starts without the notice.
  const [needsApp, setNeedsApp] = useState(false);
  const onPreviewIsNoApp = useCallback(() => setNeedsApp(true), []);

  const gone = pageIsGone(detail.error) || preview.gone;
  const state: PreviewState = gone
    ? "stopped"
    : address
      ? "ready"
      : preview.failed
        ? "failed"
        : "starting";
  const fileSets = detail.data?.fileSets ?? [];
  const number = address?.number;
  const previousFileSetId =
    number === undefined ? undefined : fileSets.find((set) => set.number === number - 1)?.id;

  return (
    <PageSurfaceView
      view={view}
      stateLine={<PreviewStateLine conversationId={conversationId} pageId={pageId} />}
      buildErrors={gone ? undefined : buildErrors}
      revision={number}
      preview={
        state === "ready" && address ? (
          <div className="flex size-full flex-col">
            {/* Only an offer to allow: a Page of a conversation names no hosts it holds back. */}
            <DraftHostsNotice
              fileSetId={address.fileSetId}
              heldBackHosts={address.heldBackHosts ?? []}
              draftHosts={address.draftHosts}
              onAllowed={preview.reload}
            />
            {needsApp ? (
              <PreviewNeedsAppNotice conversationId={conversationId} pageId={pageId} />
            ) : null}
            <div className="min-h-0 flex-1">
              <LivePagePreview
                title={t("pages.previewOf", { name })}
                pageId={pageId}
                number={address.number}
                session={address.pageSessionId}
                url={pageFrameAddress(address.url, apiBaseUrl, window.location.href)}
                address={address}
                onPreviewIsNoApp={onPreviewIsNoApp}
                onAddressEnded={preview.replace}
              />
            </div>
          </div>
        ) : (
          <PreviewPane
            source={undefined}
            state={state}
            title={t("pages.previewOf", { name })}
            message={t(
              state === "stopped"
                ? "pages.gone"
                : state === "failed"
                  ? "pages.loadFailed"
                  : "pages.loading"
            )}
            action={
              // A Page that is gone for the viewer stays gone: asking again changes nothing.
              state !== "failed" ? undefined : (
                <Button variant="outline" size="sm" onClick={preview.again}>
                  {t("pages.retry")}
                </Button>
              )
            }
          />
        )
      }
      files={
        gone ? (
          <PreviewPane
            source={undefined}
            state="stopped"
            title={t("pages.filesList")}
            message={t("pages.gone")}
          />
        ) : (
          <PageFiles
            conversationId={conversationId}
            pageId={pageId}
            fileSetId={fileSetId}
            // Until the history is known, nothing says which files the revision changed.
            previousFileSetId={detail.data && number !== undefined ? previousFileSetId : undefined}
            historyKnown={detail.data !== undefined && number !== undefined}
          />
        )
      }
    />
  );
}

/**
 * The address of one revision for the frame, kept while the surface is mounted: renewed before
 * its token expires, and gone when the instance says the viewer lost the Page.
 */
function usePageAddress(conversationId: string, pageId: string, fileSetId: string) {
  const { client } = useWorkspaceApiClient();
  const [state, setState] = useState<PageAddressState<PagePreviewResponse>>({
    gone: false,
    failed: false
  });
  const keeper = useRef<{ again: () => void; replace: () => void }>(undefined);
  // Each turn is a new mount of the frame: a valid address is not kept for it.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (turn > 0) {
      setState({ gone: false, failed: false });
    }
    const kept = keepPageAddress(
      () => client.pages.preview({ params: { conversationId, pageId }, body: { fileSetId } }),
      setState
    );
    keeper.current = kept;
    return kept.stop;
  }, [client, conversationId, pageId, fileSetId, turn]);
  const again = useCallback(() => keeper.current?.again(), []);
  // A host allowed for this viewer reaches the frame only with a new address.
  const reload = useCallback(() => setTurn((count) => count + 1), []);
  const replace = useCallback(() => keeper.current?.replace(), []);
  return { ...state, again, reload, replace };
}

/**
 * The content of a Page surface: under the head what the preview is (PREVIEW-1), then the
 * preview with the build errors as one line under it, or the files. The preview stays mounted
 * under the files, so the Page keeps its state while the reader looks at its source.
 */
export function PageSurfaceView({
  view,
  stateLine,
  preview,
  files,
  buildErrors,
  revision
}: {
  view: PageView;
  /** What the preview is, read whole on its own line: the head has no room for it. */
  stateLine?: ReactNode;
  preview: ReactNode;
  files: ReactNode;
  buildErrors?: readonly PageBuildError[];
  /**
   * The number of the revision the preview shows, once it is known. No member reads it: it
   * stands on the frame for tests to wait on.
   */
  revision?: number;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col" data-page-view={view} data-revision={revision}>
      {stateLine}
      <div className="min-h-0 flex-1" hidden={view !== "preview"}>
        {preview}
      </div>
      {view === "files" ? <div className="min-h-0 flex-1">{files}</div> : null}
      {view === "preview" && buildErrors && buildErrors.length > 0 ? (
        <PageBuildErrors errors={buildErrors} previewShown={revision !== undefined} />
      ) : null}
    </div>
  );
}

/**
 * The findings of the build that refused the newest save, folded into one line, and under it
 * what the preview above still shows and what to do about it.
 */
export function PageBuildErrors({
  errors,
  previewShown = false
}: {
  errors: readonly PageBuildError[];
  /** The instance said which revision the preview shows. */
  previewShown?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Disclosure className="shrink-0 border-t bg-card px-4 py-1" data-testid="page-build-errors">
      <DisclosureTrigger>
        <span className="flex items-center gap-2">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
          {buildErrorCountLabel(errors.length, t)}
        </span>
      </DisclosureTrigger>
      {previewShown ? (
        <p className="pb-1 pl-6 text-caption text-muted-foreground">
          {t(errors.length === 1 ? "pages.errorsKeepShownOne" : "pages.errorsKeepShown")}
        </p>
      ) : null}
      <DisclosureContent>
        <BuildErrorList errors={errors} className="max-h-40 overflow-y-auto pb-2" />
      </DisclosureContent>
    </Disclosure>
  );
}

/** Each finding with where it lies. */
export function BuildErrorList({
  errors,
  className
}: {
  errors: readonly PageBuildError[];
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <ul className={className}>
      {errors.map((error, index) => (
        <li key={index} className="grid min-w-0 gap-0.5 py-1">
          <span className="font-mono text-caption text-muted-foreground">
            {buildErrorPlace(error, t)}
          </span>
          <span className="text-body break-words text-foreground">{error.message}</span>
        </li>
      ))}
    </ul>
  );
}

/** Where a mounted frame starts and where it tells its moves, when that is not the Page's own memory. */
export interface PreviewRoute {
  /** The route the frame opens on, asked each time its document loads. */
  current(): string;
  /** The document moved to this route. */
  changed(path: string): void;
}

/**
 * One built revision in its frame, with the interface's end of the bridge: the frame is told
 * who looks at it and how the interface looks, and it tells where it moved. A Page keeps its
 * route while the window lives; an App hands `route` and keeps it in the address.
 */
export function LivePagePreview({
  title,
  pageId,
  number,
  session,
  url,
  route,
  address,
  makesCalls = true,
  offersFeedback = false,
  onPreviewIsNoApp,
  onAddressEnded
}: {
  /** Names the frame for someone who does not see it. */
  title: string;
  /** What the document is told it is: the id of the Page or of the App. */
  pageId: string;
  number: number;
  session: string;
  url: string;
  route?: PreviewRoute;
  /**
   * The address the instance answered, for the calls the document makes through the bridge.
   * They are made with the viewer's session and name this address. Without it none is made.
   */
  address?: FrameAddress;
  /**
   * Whether the document may call through the bridge. A preview of an asset's draft that a
   * kind brings stands in for every call and is answered that it can make none.
   */
  makesCalls?: boolean;
  /**
   * Whether the frame shows a published App, which may offer the viewer to send feedback
   * (LU-6). The frame is told so only where the instance has the feedback module on.
   */
  offersFeedback?: boolean;
  /** A call was refused because the frame is a preview of a conversation, which is no App. */
  onPreviewIsNoApp?: () => void;
  /**
   * The instance ended the frame's address because a picture of the preview was stored, which
   * may show it: the surface asks for a new one and the Page loads again on it.
   */
  onAddressEnded?: () => void;
}) {
  const { locale } = useTranslation();
  const { client } = useWorkspaceApiClient();
  const host = usePageHost();
  const texts = useFrameCallTexts();
  // The answer of a guardrail that refused a call of this frame session (GR-3), shown over the
  // frame until the person closes it or the frame shows another document.
  const [guardrail, setGuardrail] = useState<{ session: string; answer: GuardrailAnswerRef }>();
  const shownGuardrail = guardrail?.session === session ? guardrail.answer : undefined;
  const closeGuardrail = useCallback(() => setGuardrail(undefined), []);
  const onGuardrailAnswer = useCallback(
    (answer: GuardrailAnswerRef) => setGuardrail({ session, answer }),
    [session]
  );
  const calls = useMemo(
    () =>
      address && makesCalls
        ? createFrameCalls(client, address, texts, {
            ...(onPreviewIsNoApp ? { onPreviewIsNoApp } : {}),
            onGuardrailAnswer
          })
        : undefined,
    [client, address, makesCalls, texts, onPreviewIsNoApp, onGuardrailAnswer]
  );
  const callsRef = useRef(calls);
  const onAddressEndedRef = useRef(onAddressEnded);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const bridgeRef = useRef<PageBridge | undefined>(undefined);
  const routeRef = useRef(route);
  // A call that waits for an approval belongs to the frame session it was made from: a frame
  // that shows another document no longer waits on it.
  const [wait, setWait] = useState<FrameWait>();
  const waitingRun = wait?.session === session ? wait.runId : undefined;
  const endWait = useCallback(() => setWait(undefined), []);
  // The last test run a call of the draft started, in the frame session it was made from.
  const [testRun, setTestRun] = useState<FrameTestRunShown>();
  const shownTestRun = testRun?.session === session ? testRun.run : undefined;
  const closeTestRun = useCallback(() => setTestRun(undefined), []);
  const context: AppBridgeContext | undefined = host
    ? {
        viewer: host.viewer,
        workspace: host.workspace,
        theme: host.theme,
        mode: host.mode,
        ...(host.feedbackModule === true && offersFeedback && calls ? { feedback: true } : {}),
        locale,
        pageId,
        fileSetNumber: number,
        initialRoute: route?.current() ?? pageRoutes.get(pageId) ?? "/"
      }
    : undefined;
  // The Page asks when it has loaded, which is later than this render: it gets what holds then.
  const contextRef = useRef(context);
  useEffect(() => {
    contextRef.current = context;
    routeRef.current = route;
    callsRef.current = calls;
    onAddressEndedRef.current = onAddressEnded;
  });
  const hosted = host !== undefined;

  // What the preview does is reported for the conversation's agent (PREVIEW-STATUS-1): one
  // reporter per address, which is one mount of the frame. The instance decides which
  // conversation a report counts for: a Page's own, or for the draft of an App the open
  // conversation when it is about that App. The draft stays mounted when the person opens or
  // changes the chat beside it, so the reporter keeps what it saw and sends it again for the
  // conversation that is open now.
  const reporterRef = useRef<PreviewReporter | undefined>(undefined);
  const conversationId = usePageConversationId();
  const conversationRef = useRef(conversationId);
  const reportUrl = address?.url;
  const reportFileSetId = address?.fileSetId;
  const reportSession = address?.pageSessionId;
  const proof = useMemo(
    () =>
      reportUrl === undefined || reportFileSetId === undefined || reportSession === undefined
        ? undefined
        : frameSessionProof({
            url: reportUrl,
            fileSetId: reportFileSetId,
            pageSessionId: reportSession
          }),
    [reportUrl, reportFileSetId, reportSession]
  );
  useEffect(() => {
    if (conversationRef.current === conversationId) return;
    conversationRef.current = conversationId;
    reporterRef.current?.resend();
  }, [conversationId]);
  useEffect(() => {
    if (!proof) {
      return undefined;
    }
    const reporter = createPreviewReporter((report) => {
      const conversation = conversationRef.current;
      return client.apps.sessions.report({
        params: { pageSessionId: proof.pageSessionId },
        body: {
          fileSetId: proof.fileSetId,
          token: proof.token,
          ...(conversation === undefined ? {} : { conversationId: conversation }),
          report
        }
      });
    });
    reporterRef.current = reporter;
    const frame = frameRef.current;
    const onLoad = () => reporter.frameLoaded();
    frame?.addEventListener("load", onLoad);
    return () => {
      frame?.removeEventListener("load", onLoad);
      reporter.stop();
      if (reporterRef.current === reporter) reporterRef.current = undefined;
    };
  }, [client, proof]);
  useEffect(() => {
    if (!proof) {
      return undefined;
    }
    // The same frame answers a run that asks for a picture of it (PREVIEW-SEE-1).
    return registerPreviewCaptureTarget({
      conversationId,
      fileSetId: proof.fileSetId,
      capture: (requestId) =>
        bridgeRef.current?.capture(requestId) ?? Promise.resolve({ unavailable: true }),
      answer: (captureId, capture) =>
        client.apps.sessions.capture({
          params: { pageSessionId: proof.pageSessionId, captureId },
          body: {
            fileSetId: proof.fileSetId,
            token: proof.token,
            ...(conversationId === undefined ? {} : { conversationId }),
            ...("image" in capture
              ? { image: bytesToBase64(capture.image) }
              : { unavailable: true as const })
          }
        }),
      ended: () => onAddressEndedRef.current?.()
    });
  }, [client, conversationId, proof]);

  useEffect(() => {
    if (!hosted) {
      return undefined;
    }
    const bridge = createPageBridge({
      frame: () => frameRef.current?.contentWindow,
      session,
      context: () => {
        const current = contextRef.current;
        if (!current) {
          throw new Error("A Page is shown inside a workspace");
        }
        return {
          ...current,
          initialRoute: routeRef.current?.current() ?? pageRoutes.get(pageId) ?? "/"
        };
      },
      onNavigate: (path) => {
        if (routeRef.current) {
          routeRef.current.changed(path);
        } else {
          pageRoutes.set(pageId, path);
        }
      },
      // The frame fills the surface, whatever height the Page's content has.
      onResize: () => undefined,
      calls: () => callsRef.current,
      onCallWaits: (runId) => setWait({ session, runId }),
      onTestRun: (run) => setTestRun({ session, run }),
      onGreeted: () => reporterRef.current?.greeted(),
      onReport: (report) => reporterRef.current?.guardReport(report),
      onCallFailed: (name, code) => reporterRef.current?.callFailed(name, code)
    });
    bridgeRef.current = bridge;
    const onMessage = (event: MessageEvent) => bridge.receive(event);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      bridgeRef.current = undefined;
    };
  }, [hosted, pageId, session]);

  const theme = host?.theme;
  const mode = host?.mode;
  useEffect(() => {
    if (theme && mode) {
      bridgeRef.current?.sendLook({ theme, mode });
    }
  }, [mode, theme]);

  return (
    <div className="relative flex size-full flex-col">
      {shownTestRun === undefined ? null : (
        <FrameTestRun run={shownTestRun} onClose={closeTestRun} />
      )}
      {shownGuardrail === undefined ? null : (
        <div className="max-h-[50%] overflow-auto p-2" data-testid="frame-guardrail-answer">
          <GuardrailAnswer answer={shownGuardrail} onDismiss={closeGuardrail} />
        </div>
      )}
      {/* While a call waits, the frame stays loaded but takes no keys and no pointer. */}
      <div className="min-h-0 w-full flex-1" inert={waitingRun !== undefined}>
        <PreviewPane
          frameRef={frameRef}
          source={{ kind: "bundle", url }}
          state="ready"
          title={title}
        />
      </div>
      {waitingRun === undefined ? null : (
        <FrameApprovalWait key={waitingRun} runId={waitingRun} onEnd={endWait} />
      )}
    </div>
  );
}
