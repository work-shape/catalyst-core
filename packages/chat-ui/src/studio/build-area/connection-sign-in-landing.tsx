import { useEffect, useState } from "react";
import {
  CONNECTION_OAUTH_ADMIN_CONSENTED,
  CONNECTION_OAUTH_CONNECTED
} from "@work-shape/catalyst-core";
import type { ConnectionOAuthStart } from "@work-shape/catalyst-api-client";
import { Banner, Button, FormNotice } from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";
import {
  SIGN_IN_CHANNEL,
  readSignInLanding,
  signInErrorOf,
  type SignInError,
  type SignInLanding
} from "./connection-sign-in-model";
import { useSignInFailureText } from "./connection-sign-in";

// The page a sign-in lands on in the tab the provider sent back (CS-4b4). The instance's
// callback has kept the code and the state and sends the tab here with the outcome and the
// Connection's name alone. The page takes even those out of the address, tells the tab that
// waits on the channel of the origin, and closes itself after a sign-in where the browser
// allows it. It shows no text of the address: the outcome picks one of the instance's own
// sentences, and anything it does not know is "did not work". An administrator back from the
// admin-consent link (MS-APP-2) reads that people can connect now, signed in or not. A sign-in
// that came back to a browser session other than the one it started in, such as one signed in
// only after the provider sent it back, cannot finish: the page says so and starts the same
// Connection's sign-in again in this tab, where the person is signed in by now.

/** The outcomes a new sign-in from this tab gets past. */
const RESTARTABLE: ReadonlySet<string> = new Set(["oauth_requires_person", "oauth_state_invalid"]);

/** The landing the address of this tab holds, read once when the app starts. */
export function useSignInLanding(): [SignInLanding | undefined, () => void] {
  const [landing, setLanding] = useState(() =>
    typeof window === "undefined" ? undefined : readSignInLanding(window.location)
  );
  return [landing, () => setLanding(undefined)];
}

export function ConnectionSignInLanding({
  landing,
  onOpen,
  start
}: {
  landing: SignInLanding;
  /** Leaves the landing for the Connection's page, or the list where no name came with it. */
  onOpen(connection: string | undefined): void;
  /** `connections.oauth_start` of the Connection, for a sign-in started again here. */
  start?(connection: string): Promise<ConnectionOAuthStart>;
}) {
  const { t } = useTranslation();
  const failureText = useSignInFailureText();
  const connected = landing.outcome === CONNECTION_OAUTH_CONNECTED;
  const approved = landing.outcome === CONNECTION_OAUTH_ADMIN_CONSENTED;
  const restartable = RESTARTABLE.has(landing.outcome);
  const { connection } = landing;
  const [restarting, setRestarting] = useState(false);
  const [refused, setRefused] = useState<SignInError>();
  const restart =
    restartable && connection !== undefined && start !== undefined
      ? () => {
          setRestarting(true);
          setRefused(undefined);
          start(connection).then(
            // The provider's page in this tab; the callback lands here again.
            (started) => window.location.assign(started.authorizationUrl),
            (error: unknown) => {
              setRestarting(false);
              setRefused(signInErrorOf(error));
            }
          );
        }
      : undefined;

  useEffect(() => {
    // The address keeps the path and loses the outcome: a reload shows the list.
    window.history.replaceState(window.history.state, "", window.location.pathname);
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(SIGN_IN_CHANNEL);
      channel.postMessage(landing);
      channel.close();
    }
    // A tab the instance opened for the sign-in closes; another stays and says it.
    if (connected) window.close();
  }, [connected, landing]);

  return (
    <div
      className="grid min-h-dvh w-full place-items-center bg-background p-4 text-foreground"
      data-sign-in-landing={landing.outcome}
    >
      <div className="grid w-full max-w-md gap-4">
        {landing.outcome === CONNECTION_OAUTH_CONNECTED ? (
          <Banner tone="success">{t("connectionSignIn.landingConnected")}</Banner>
        ) : landing.outcome === CONNECTION_OAUTH_ADMIN_CONSENTED ? (
          <Banner tone="success" title={t("connectionSignIn.landingApprovedTitle")}>
            {t("connectionSignIn.landingApproved")}
          </Banner>
        ) : (
          <Banner tone="danger" title={t("connectionSignIn.landingFailedTitle")}>
            {restartable
              ? t(
                  restart
                    ? "connectionSignIn.landingRestartText"
                    : "connectionSignIn.landingRestartUnnamed"
                )
              : failureText({ failure: landing.outcome })}
          </Banner>
        )}
        {refused ? (
          <FormNotice tone="error" data-sign-in-error={refused.failure}>
            {failureText(refused)}
          </FormNotice>
        ) : null}
        {/* The administrator who approved is often nobody of the instance: nothing to open. */}
        {approved ? null : (
          <div className="flex flex-wrap gap-2">
            {restart ? (
              <Button loading={restarting} onClick={restart} data-sign-in-restart="">
                {t("connectionSignIn.landingRestart")}
              </Button>
            ) : null}
            <Button variant="outline" disabled={restarting} onClick={() => onOpen(connection)}>
              {t(
                connection === undefined
                  ? "connectionSignIn.landingList"
                  : "connectionSignIn.landingOpen"
              )}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
