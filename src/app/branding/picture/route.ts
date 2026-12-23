import type { NextRequest } from "next/server";
import { isUuid } from "@/db";
import { getSessionUser, needsCodeFor } from "@/lib/auth/session";
import { getHeaderPicture } from "@/modules/letterhead/queries";

// The second picture of a company's header: /branding/picture?t=<company>&v=<version>. Served
// just as the logo is (../logo/route.ts): only to a signed-in member of that company, and kept
// by the browser for good only under its current version.
export async function GET(request: NextRequest) {
  const tenantId = request.nextUrl.searchParams.get("t");
  const version = request.nextUrl.searchParams.get("v");
  const user = await getSessionUser();
  const blocked = user && isUuid(tenantId) && (await needsCodeFor(user.id, tenantId));
  const picture = user && isUuid(tenantId) && !blocked ? await getHeaderPicture(user.id, tenantId) : null;
  if (!picture) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

  return new Response(new Uint8Array(picture.bytes), {
    headers: {
      "Content-Type": picture.contentType,
      "Content-Length": String(picture.bytes.byteLength),
      "Cache-Control": version === String(picture.version) ? "private, max-age=31536000, immutable" : "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
