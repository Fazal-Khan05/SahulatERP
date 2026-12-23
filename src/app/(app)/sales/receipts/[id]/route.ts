import { getSessionUser, getTenantSession } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import { objectStore } from "@/lib/storage";
import { getReceiptPhoto } from "@/modules/delivery-receipts/queries";

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

// The photo of a signed delivery receipt, for whoever may see its delivery. One of another
// company, of a delivery this person may not see, or replaced since, is simply not found.
export async function GET(_: Request, { params }: RouteContext<"/sales/receipts/[id]">) {
  const { id } = await params;
  const user = await getSessionUser();
  const session = user ? await getTenantSession() : null;
  if (!session || !session.modules.sales) return notFound();

  try {
    const photo = await getReceiptPhoto(session, id);
    if (!photo) return notFound();
    const bytes = await (await objectStore()).get(photo.storageKey);
    return new Response(new Uint8Array(bytes), {
      headers: { "Content-Type": photo.contentType, "Content-Length": String(bytes.byteLength), "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    if (error instanceof UserError) return notFound();
    logFailure("open signed receipt", error);
    return new Response("The photo could not be fetched. Try again.", { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
