import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType
} from "react";
import {
  BookOpen,
  CircleHelp,
  Hammer,
  LayoutGrid,
  ListChecks,
  MessageSquare,
  X,
  type LucideIcon
} from "lucide-react";
import type {
  CatalystPage,
  CatalystPageProps,
  ChatReference,
  PageRegistry
} from "@work-shape/catalyst-frame";
import {
  Avatar,
  Badge,
  Button,
  TextLink,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  UiRoot,
  uiLabelsDe,
  uiLabelsEn
} from "@work-shape/catalyst-ui";
import { chatEnabled } from "./app";
import { labels, language } from "./labels";

type PageComponent = ComponentType<CatalystPageProps>;
type PageEntry = CatalystPage<PageComponent>;

interface Props {
  registry: PageRegistry<PageComponent>;
  appName: string;
  user: CatalystPageProps["user"];
}

interface ContentProps {
  path: string;
  page: PageEntry | undefined;
  startPage: PageEntry;
  user: CatalystPageProps["user"];
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function getHash() {
  return window.location.hash;
}

// Rail icons by path. Pages without an entry get the fallback icon.
const pageIcons: Readonly<Record<string, LucideIcon>> = {
  "/worklist": ListChecks,
  "/chat": MessageSquare,
  "/knowledge": BookOpen,
  "/guide": CircleHelp
};
const FallbackIcon = LayoutGrid;
// These pages sit at the bottom of the rail.
const bottomPaths = new Set(["/guide"]);

const uiLabels = language === "en" ? uiLabelsEn : uiLabelsDe;
const chatTitleId = "chat-preview-title";
const { host } = labels;

const railLinkClassName =
  "flex min-w-16 flex-col items-center justify-center gap-1 rounded-md px-3 py-1.5 text-caption text-background no-underline opacity-75 hover:bg-background/10 hover:opacity-100 aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground aria-[current=page]:opacity-100 md:size-10 md:min-w-0 md:p-0";

export function PreviewHost({ registry, appName, user }: Props) {
  const hash = useSyncExternalStore(subscribe, getHash);
  // The start page is the default for an empty hash only.
  const path = hash.slice(1) || registry.startPage.path;
  const activePage = registry.findPage(path);
  // A hash route has no anchor for the browser to scroll to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);

  const topPages = registry.pages.filter((page) => !bottomPaths.has(page.path));
  const bottomPages = registry.pages.filter((page) => bottomPaths.has(page.path));

  function renderLinks(pages: readonly PageEntry[]) {
    return pages.map((page) => (
      <RailLink key={page.path} page={page} active={page.path === activePage?.path} />
    ));
  }

  return (
    <UiRoot mode="light" labels={uiLabels}>
      <div className="flex min-h-screen bg-background text-foreground">
        <aside className="fixed inset-x-0 bottom-0 z-20 bg-foreground text-background md:sticky md:top-0 md:flex md:h-screen md:w-14 md:shrink-0 md:flex-col md:items-center md:gap-4 md:py-3">
          <span className="hidden size-10 items-center justify-center text-primary md:flex">
            <Hammer aria-hidden={true} className="size-6" />
            <span className="sr-only">{appName}</span>
          </span>
          <nav
            aria-label={labels.nav.label}
            className="overflow-x-auto px-2 py-2 md:flex md:min-h-0 md:flex-1 md:flex-col md:overflow-y-auto md:p-0"
          >
            <div className="mx-auto flex w-max gap-1 md:mx-0 md:w-auto md:flex-1 md:flex-col md:items-center md:gap-2">
              <ul className="flex gap-1 md:flex-col md:gap-2">{renderLinks(topPages)}</ul>
              <ul className="flex gap-1 md:mt-auto md:flex-col md:gap-2">
                {renderLinks(bottomPages)}
              </ul>
            </div>
          </nav>
          <span className="hidden md:block">
            <Avatar kind="person" name={user.displayName} size="md" />
          </span>
        </aside>
        <div className="flex min-h-screen min-w-0 flex-1 flex-col pb-20 md:pb-0">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4 sm:px-6">
            <h1 className="truncate text-title-sm">{activePage?.label ?? host.notFoundTitle}</h1>
            <span className="shrink-0">
              <Badge appearance="outline" size="sm">
                {host.previewBadge}
              </Badge>
            </span>
            <span className="ml-auto truncate text-caption text-muted-foreground">{appName}</span>
            <span className="shrink-0 md:hidden">
              <Avatar kind="person" name={user.displayName} size="md" />
            </span>
          </header>
          <PageContent
            key={path}
            path={path}
            page={activePage}
            startPage={registry.startPage}
            user={user}
          />
        </div>
      </div>
    </UiRoot>
  );
}

function RailLink({ page, active }: { page: PageEntry; active: boolean }) {
  const Icon = pageIcons[page.path] ?? FallbackIcon;
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>
          <TextLink
            href={`#${page.path}`}
            aria-label={page.label}
            aria-current={active ? "page" : undefined}
            className={railLinkClassName}
          >
            <Icon aria-hidden={true} className="size-5 shrink-0" />
            <span aria-hidden={true} className="max-w-20 truncate md:hidden">
              {page.label}
            </span>
          </TextLink>
        </TooltipTrigger>
        <TooltipContent side="right">{page.label}</TooltipContent>
      </Tooltip>
    </li>
  );
}

// Keyed by path, so navigating remounts the page and resets the chat preview.
function PageContent({ path, page, startPage, user }: ContentProps) {
  const [chat, setChat] = useState<ChatReference>();
  const originRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (chat !== undefined) {
      panelRef.current?.focus();
    }
  }, [chat]);

  const openChat = useCallback((reference: ChatReference) => {
    const active = document.activeElement;
    originRef.current = active instanceof HTMLElement ? active : null;
    setChat({ type: reference.type, id: reference.id });
  }, []);

  const closeChat = useCallback(() => {
    setChat(undefined);
  }, []);

  function closePanel() {
    const origin = originRef.current;
    originRef.current = null;
    setChat(undefined);
    if (origin?.isConnected) {
      origin.focus();
    }
  }

  const chatProps = useMemo(
    () => (chatEnabled ? { openChat, closeChat } : {}),
    [openChat, closeChat]
  );
  const Page = page?.component;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <main className="flex min-w-0 flex-1 flex-col">
        {Page === undefined ? (
          <div className="grid max-w-3xl content-start gap-3 p-4 sm:p-6">
            <p className="text-body text-muted-foreground">{host.notFoundText(path)}</p>
            <TextLink href={`#${startPage.path}`} className="justify-self-start">
              {host.toStart(startPage.label)}
            </TextLink>
          </div>
        ) : (
          <Page user={user} {...chatProps} />
        )}
      </main>
      {chat === undefined ? null : (
        <aside
          ref={panelRef}
          tabIndex={-1}
          aria-labelledby={chatTitleId}
          className="order-first grid content-start gap-4 border-b border-border bg-card p-4 sm:p-6 lg:order-none lg:w-80 lg:shrink-0 lg:border-b-0 lg:border-l"
        >
          <div className="grid gap-1">
            <h2 id={chatTitleId} className="text-title-sm">
              {host.chatTitle}
            </h2>
            <p className="text-caption text-muted-foreground">{host.chatHint}</p>
          </div>
          <dl className="grid grid-cols-3 gap-x-3 gap-y-1 rounded-md bg-muted p-3 text-body">
            <dt className="text-muted-foreground">{host.chatType}</dt>
            <dd className="col-span-2 break-all">{chat.type}</dd>
            <dt className="text-muted-foreground">{host.chatId}</dt>
            <dd className="col-span-2 break-all">{chat.id}</dd>
          </dl>
          <Button variant="outline" size="sm" className="justify-self-start" onClick={closePanel}>
            <X aria-hidden={true} />
            {host.close}
          </Button>
        </aside>
      )}
    </div>
  );
}
