import { useWorkspaceAuditActivitiesQuery } from "../../../shared/api/workspace-queries";
import { AuditView } from "../../control-plane/audit-view";
import { apiErrorMessage } from "../../../shared/workspace-utils";

/** Instance > Audit: who changed what, with its own data. */
export function AuditPage() {
  const auditQuery = useWorkspaceAuditActivitiesQuery({
    enabled: true
  });

  return (
    <AuditView
      auditActivities={auditQuery.data}
      error={auditQuery.error ? apiErrorMessage(auditQuery.error, undefined) : undefined}
    />
  );
}
