import { useWorkspaceAuditActivitiesQuery } from "../../../shared/api/workspace-queries";
import { AuditView } from "../../control-plane/audit-view";
import { useTranslation } from "../../../shared/i18n";
import { apiErrorMessage } from "../../../shared/workspace-utils";

/** Instance > Audit: who changed what, with its own data. */
export function AuditPage() {
  const { t } = useTranslation();
  const auditQuery = useWorkspaceAuditActivitiesQuery({
    enabled: true
  });

  return (
    <AuditView
      auditActivities={auditQuery.data}
      error={
        auditQuery.error
          ? apiErrorMessage(auditQuery.error, t("settings.requestFailed"))
          : undefined
      }
      onRetry={() => {
        auditQuery.refetch().catch(() => undefined);
      }}
    />
  );
}
