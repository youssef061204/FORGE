import { z } from "zod";
import { forge } from "@/server/forge";
import { body, handle, json } from "@/server/http";
import { egressStats } from "@/server/egress";
import type { ConnectorSettings } from "@/server/connectors/hub";

const HIDDEN = "••••••";
const id = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/, "lowercase letters, digits and dashes");
const url = z.string().url().max(500);
const settingsSchema = z
  .object({
    mail: z.object({ folder: z.string().min(1).max(400) }).strict().optional(),
    calendar: z.object({ file: z.string().min(1).max(400) }).strict().optional(),
    webhook: z.object({ url, kind: z.enum(["slack", "discord"]).optional(), channel: z.string().max(80).optional() }).strict().optional(),
    google: z.object({ clientId: z.string().max(200), clientSecret: z.string().max(200), refreshToken: z.string().max(600), gmail: z.boolean().optional(), calendar: z.boolean().optional(), send: z.boolean().optional() }).strict().optional(),
    http: z.array(z.object({ id, name: z.string().min(1).max(60), url }).strict()).max(20).optional(),
    mcp: z.array(z.object({ id, name: z.string().min(1).max(60), url }).strict()).max(20).optional(),
  })
  .strict();

function redacted(s: ConnectorSettings): ConnectorSettings {
  const out: ConnectorSettings = JSON.parse(JSON.stringify(s));
  if (out.google) out.google = { ...out.google, clientSecret: out.google.clientSecret ? HIDDEN : "", refreshToken: out.google.refreshToken ? HIDDEN : "" };
  if (out.webhook) out.webhook = { ...out.webhook, url: out.webhook.url.replace(/\/[^/]{8,}$/, `/${HIDDEN}`) };
  return out;
}

export async function GET(req: Request) {
  return handle(req, async () => {
    const { connectors, repo } = forge();
    return json({
      connectors: connectors.list(),
      settings: redacted(repo.setting<ConnectorSettings>("connectors", {})),
      egress: egressStats(),
      notifications: repo.notifications(30),
    });
  });
}

export async function POST(req: Request) {
  return handle(
    req,
    async () => {
      const b = await body(req, z.object({ settings: settingsSchema.optional(), markRead: z.boolean().optional() }));
      const { connectors, repo } = forge();
      if (b.markRead) repo.markNotificationsRead();
      if (b.settings) {
        const before = repo.setting<ConnectorSettings>("connectors", {});
        const next: ConnectorSettings = { ...b.settings };
        // Hidden values mean "keep what is saved".
        if (next.google && before.google) {
          if (next.google.clientSecret === HIDDEN) next.google.clientSecret = before.google.clientSecret;
          if (next.google.refreshToken === HIDDEN) next.google.refreshToken = before.google.refreshToken;
        }
        if (next.webhook?.url.includes(HIDDEN) && before.webhook) next.webhook.url = before.webhook.url;
        repo.setSetting("connectors", next);
        connectors.configure(next);
      }
      return json({ ok: true, connectors: connectors.list() });
    },
    { mutate: true },
  );
}
