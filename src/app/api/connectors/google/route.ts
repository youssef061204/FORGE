/**
 * Google sign-in with the person's own OAuth client (loopback redirect, the
 * flow Google documents for desktop apps). ?start=1 sends the browser to
 * Google's consent page; Google returns here with ?code, which is exchanged
 * for a refresh token stored only in the local FORGE database.
 */
import { randomBytes } from "node:crypto";
import { forge } from "@/server/forge";
import { allowConnectorHosts, connectorFetch, revokeConnectorHosts } from "@/server/egress";
import { guard, HttpError } from "@/server/http";
import type { ConnectorSettings } from "@/server/connectors/hub";

const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/calendar.events"];
const g = globalThis as typeof globalThis & { __forgeOauthState?: string };

export async function GET(req: Request) {
  try {
    guard(req);
    const u = new URL(req.url);
    const { repo, connectors } = forge();
    const saved = repo.setting<ConnectorSettings>("connectors", {});
    const google = saved.google;
    if (!google?.clientId || !google.clientSecret) throw new HttpError(400, "Save your Google client id and secret on the Connectors page first.");
    const redirect = `${u.origin}/api/connectors/google`;
    if (u.searchParams.get("start")) {
      g.__forgeOauthState = randomBytes(16).toString("hex");
      const consent = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      consent.search = new URLSearchParams({ client_id: google.clientId, redirect_uri: redirect, response_type: "code", scope: SCOPES.join(" "), access_type: "offline", prompt: "consent", state: g.__forgeOauthState }).toString();
      return Response.redirect(consent.toString(), 302);
    }
    const code = u.searchParams.get("code");
    if (!code || !g.__forgeOauthState || u.searchParams.get("state") !== g.__forgeOauthState) throw new HttpError(400, "That sign-in link has expired. Start again from the Connectors page.");
    g.__forgeOauthState = undefined;
    // Only for this exchange: the token endpoint, nothing else.
    allowConnectorHosts("google-signin", ["oauth2.googleapis.com"]);
    try {
      const res = await connectorFetch("google-signin", "https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: google.clientId, client_secret: google.clientSecret, redirect_uri: redirect, grant_type: "authorization_code" }),
      });
      const j = (await res.json()) as { refresh_token?: string; error_description?: string };
      if (!res.ok || !j.refresh_token) throw new HttpError(400, `Google did not grant access: ${j.error_description ?? res.status}`);
      const next = { ...saved, google: { ...google, refreshToken: j.refresh_token } };
      repo.setSetting("connectors", next);
      connectors.configure(next);
    } finally {
      revokeConnectorHosts("google-signin");
    }
    return Response.redirect(`${u.origin}/connectors?google=connected`, 302);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    return new Response(error instanceof Error ? error.message : "Sign-in failed.", { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}
