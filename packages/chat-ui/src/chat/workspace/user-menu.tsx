import {
  CircleHelp,
  Languages,
  LogOut,
  MessageSquareText,
  Monitor,
  Moon,
  Sun,
  UserRound,
  type LucideIcon
} from "lucide-react";
import type { ApiUser } from "@work-shape/catalyst-api-client";
import {
  Avatar,
  Button,
  DropdownMenu,
  DropdownMenuChoice,
  DropdownMenuChoiceItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  useSidebarCollapsed
} from "@work-shape/catalyst-ui";
import type { PlatformIdentity } from "../../admin/control-plane/control-plane-model";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import type { ThemeModePreference } from "../../shared/theme";

const themeChoices: readonly {
  value: ThemeModePreference;
  labelKey: TranslationKey;
  Icon: LucideIcon;
}[] = [
  { value: "light", labelKey: "settings.themeLight", Icon: Sun },
  { value: "dark", labelKey: "settings.themeDark", Icon: Moon },
  { value: "system", labelKey: "settings.themeSystem", Icon: Monitor }
];

/**
 * The account menu in the rail's footer: who is signed in, the ways to the user's own Settings
 * pages, the theme choice (the one of Language and appearance), general feedback, the way to the documentation and sign out. It
 * opens upward, and to the side of the collapsed rail.
 */
export function UserMenu({
  user,
  signingOut,
  themePreference,
  platform,
  docsUrl,
  onOpenProfile,
  onOpenLanguageAppearance,
  onSelectThemePreference,
  onSendFeedback,
  onSignOut
}: {
  user: ApiUser | undefined;
  signingOut: boolean;
  themePreference: ThemeModePreference;
  /** The instance and its release, named at the foot of the menu once the instance answered. */
  platform?: PlatformIdentity;
  /** Where the instance's documentation is read. Without it the menu has no such item. */
  docsUrl?: string;
  onOpenProfile: () => void;
  onOpenLanguageAppearance: () => void;
  onSelectThemePreference: (preference: ThemeModePreference) => void;
  /** Opens general feedback. Without it, as with the module off, the menu has no such item. */
  onSendFeedback?: (() => void) | undefined;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const collapsed = useSidebarCollapsed();
  const label = user?.displayLabel || user?.email || t("userFallback");
  const triggerLabel = t("accountMenuLabel", { label });
  const avatar = <Avatar kind="person" size="sm" name={label} />;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {collapsed ? (
          <IconButton label={triggerLabel}>{avatar}</IconButton>
        ) : (
          <Button
            variant="ghost"
            className="min-w-0 flex-1 justify-start rounded-md px-2 text-body font-normal"
            aria-label={triggerLabel}
          >
            {avatar}
            <span className="min-w-0 truncate">{label}</span>
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={collapsed ? "right" : "top"}
        align={collapsed ? "end" : "start"}
        className="w-64"
      >
        <DropdownMenuGroup
          label={
            <span className="grid min-w-0">
              <span className="truncate text-label text-foreground">{label}</span>
              {user?.email ? <span className="truncate font-normal">{user.email}</span> : null}
            </span>
          }
        >
          <DropdownMenuItem icon={<UserRound aria-hidden="true" />} onSelect={onOpenProfile}>
            {t("settings.profile")}
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<Languages aria-hidden="true" />}
            onSelect={onOpenLanguageAppearance}
          >
            {t("settings.languageAppearance")}
          </DropdownMenuItem>
          <DropdownMenuChoice
            label={t("settings.theme")}
            value={themePreference}
            onValueChange={(value) => {
              const next = themeChoices.find((choice) => choice.value === value);
              if (next) {
                onSelectThemePreference(next.value);
              }
            }}
          >
            {themeChoices.map(({ value, labelKey, Icon }) => (
              <DropdownMenuChoiceItem key={value} value={value} icon={<Icon aria-hidden="true" />}>
                {t(labelKey)}
              </DropdownMenuChoiceItem>
            ))}
          </DropdownMenuChoice>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {onSendFeedback ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuItem
                icon={<MessageSquareText aria-hidden="true" />}
                onSelect={onSendFeedback}
              >
                {t("feedback.generalAction")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {docsUrl ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuItem
                icon={<CircleHelp aria-hidden="true" />}
                href={docsUrl}
                accessibleName={t("documentationOpensNewTab")}
              >
                {t("documentation")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem
          icon={<LogOut aria-hidden="true" />}
          disabled={signingOut}
          onSelect={onSignOut}
        >
          {t(signingOut ? "signingOut" : "signOut")}
        </DropdownMenuItem>
        {platform ? (
          <>
            <DropdownMenuSeparator />
            <p
              className="flex min-w-0 items-baseline justify-between gap-3 px-2 py-1 text-caption text-muted-foreground"
              data-platform-identity=""
            >
              <span className="min-w-0 truncate">{platform.instanceName}</span>
              <span className="shrink-0">
                {t("releaseVersion", { version: platform.releaseVersion })}
              </span>
            </p>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
