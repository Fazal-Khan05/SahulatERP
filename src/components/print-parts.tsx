import { requireTenant } from "@/lib/auth/session";
import { LetterheadHtml } from "@/modules/letterhead/html";
import { getLetterhead } from "@/modules/letterhead/queries";

export { PrintButton } from "./print-button";

type HeaderProps = { companyName: string; productName: string; logoUrl: string | null };

/**
 * The top of every printed page: the company's letterhead, with its logo, address, phones and tax
 * numbers as an owner typed them in Settings, and the product's name. It reads them for itself,
 * so a page gives only what its session already holds.
 */
export async function PrintHeader({ companyName, productName, logoUrl }: HeaderProps) {
  const { letterhead, settings } = await getLetterhead(await requireTenant());
  return <LetterheadHtml letterhead={{ ...letterhead, companyName, productName }} pictures={{ logoUrl, pictureUrl: settings.pictureUrl }} showProduct />;
}
