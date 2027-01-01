import { z } from "zod";
import { forge } from "@/server/forge";
import { body, handle, json } from "@/server/http";

const file = z.object({ name: z.string().min(1).max(120).regex(/^[^/\\:*?"<>|]+$/), format: z.enum(["csv", "tsv", "json", "text"]), text: z.string().max(10 * 1024 * 1024) });

/** A rule learned in the browser, sent for review. It is checked again before anyone sees it. */
export async function POST(req: Request) {
  return handle(
    req,
    async () => {
      const b = await body(req, z.object({ files: z.array(file).min(1).max(4), report: file, recipe: z.unknown(), request: z.string().max(2000).optional(), now: z.iso.datetime() }));
      return json({ id: forge().builds.teach(b) });
    },
    { mutate: true },
  );
}
