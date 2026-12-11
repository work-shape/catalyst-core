import { useState } from "react";
import { Button } from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";
import type { RunRetryOffer } from "../workspace/workspace-chat-state";

/** The offer beside the notice, with the way to start the run again. */
export interface RunRetry extends RunRetryOffer {
  /** False while the composer could not send either. */
  canSend: boolean;
  /** Starts a new run on the failed run's message. It settles when the server has answered. */
  retry(): Promise<void>;
}

/**
 * The button on the notice of a failed run: it starts a new run on the same message, so the
 * person does not send it again and the thread keeps one message. Its key is the run, so the
 * notice of a run that fails again offers it again.
 */
export function RunRetryAction({ offer }: { offer: RunRetry }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      data-testid="run-retry"
      loading={pending}
      disabled={!offer.canSend}
      onClick={() => {
        setPending(true);
        void offer.retry().finally(() => setPending(false));
      }}
    >
      {t("runRetry")}
    </Button>
  );
}
