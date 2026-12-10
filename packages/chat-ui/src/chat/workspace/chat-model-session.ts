import type { SafeConfig } from "@work-shape/catalyst-api-client";
import { USAGE_NOTICE_REQUIRED_REASON } from "@work-shape/catalyst-api-contract";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import {
  useWorkspaceConfigQuery,
  useWorkspaceMeQuery,
  useWorkspaceModelPreferenceQuery
} from "../../shared/api/workspace-queries";
import {
  apiErrorReason,
  applyFavicon,
  createEnvironmentDocumentTitle
} from "../../shared/workspace-utils";
import { useAccountLocale } from "./account-locale";
import type { useWorkspacePreferences } from "./workspace-ui-state";

// Who is signed in and what the instance is configured as: the person's record, what stands
// between them and the workspace, their language, the instance's configuration and their
// stored model.

/** The session of the workspace chat: the person, their language and the configuration. */
export function useChatSession({
  preferences,
  interfaceOutdated,
  onErrorMessage
}: {
  preferences: ReturnType<typeof useWorkspacePreferences>;
  interfaceOutdated: boolean;
  onErrorMessage: (message: string | undefined) => void;
}) {
  const meQuery = useWorkspaceMeQuery();
  // On an instance that requires a second factor, a person without one reaches their own record
  // and nothing else (TWO-FACTOR-1): nothing else is asked for until the setup screen is done.
  const twoFactorSetupRequired =
    meQuery.data?.twoFactor?.required === true && !meQuery.data.twoFactor.enrolled;
  // A person signed in with a one-time password sets their own before anything else is asked
  // for (USER-PASSWORD-1): until then the server answers their record and the change only.
  const passwordChangeRequired = meQuery.data?.passwordChangeRequired === true;
  // On an instance with a usage notice, a person accepts its current version before anything
  // else is asked for (USAGE-NOTICE-1).
  const usageNotice = meQuery.data?.usageNotice;
  const isAuthenticated =
    Boolean(meQuery.data) && !twoFactorSetupRequired && !passwordChangeRequired && !usageNotice;
  const { localePreference, selectLocale } = useAccountLocale({
    account: meQuery.data,
    stored: preferences.localePreference,
    selectStored: preferences.selectLocale,
    onErrorMessage
  });
  const configQuery = useWorkspaceConfigQuery({
    localePreference,
    enabled: isAuthenticated
  });
  const configFailure: "outdated" | "unavailable" | undefined = !configQuery.error
    ? undefined
    : interfaceOutdated
      ? "outdated"
      : "unavailable";
  const { refetch: refetchConfig } = configQuery;
  const retryConfig = useCallback(() => {
    // A refetch reports its failure through the query and does not reject.
    refetchConfig().catch(() => undefined);
  }, [refetchConfig]);
  const modelPreferenceQuery = useWorkspaceModelPreferenceQuery({
    enabled: isAuthenticated
  });
  return {
    meQuery,
    twoFactorSetupRequired,
    passwordChangeRequired,
    usageNotice,
    isAuthenticated,
    localePreference,
    selectLocale,
    configQuery,
    configFailure,
    retryConfig,
    modelPreferenceQuery
  };
}

/**
 * USAGE-NOTICE-1. A call refused for the usage notice means the notice changed while this tab
 * was open: the person is read again, and their record brings the notice to show.
 */
export function useUsageNoticeRefusals(invalidateCurrentUser: () => void): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const refused = (error: unknown) => {
      if (apiErrorReason(error) === USAGE_NOTICE_REQUIRED_REASON) {
        invalidateCurrentUser();
      }
    };
    const stopQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error") {
        refused(event.action.error);
      }
    });
    const stopMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error") {
        refused(event.action.error);
      }
    });
    return () => {
      stopQueries();
      stopMutations();
    };
  }, [invalidateCurrentUser, queryClient]);
}

/** The tab's title and icon, where the shell leaves them to the chat. */
export function useDocumentBranding(
  config: SafeConfig | undefined,
  manageDocumentTitle: boolean | undefined
): void {
  const documentTitle = config?.ui.title
    ? createEnvironmentDocumentTitle(config.ui.title, config.clientInstance.environment)
    : undefined;

  useEffect(() => {
    if (!manageDocumentTitle || !documentTitle) {
      return undefined;
    }
    const previousTitle = document.title;
    document.title = documentTitle;
    return () => {
      if (document.title === documentTitle) {
        document.title = previousTitle;
      }
    };
  }, [documentTitle, manageDocumentTitle]);

  useEffect(() => {
    if (!manageDocumentTitle) {
      return;
    }
    if (config?.ui.faviconUrl) {
      applyFavicon(config.ui.faviconUrl);
    }
  }, [config?.ui.faviconUrl, manageDocumentTitle]);
}
