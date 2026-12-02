import type { Metadata } from "next";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import { EmailLinkCatcher } from "@/components/email-link-catcher";
import { DEFAULT_PRODUCT_NAME } from "@/modules/tenant/rules";
import "./globals.css";

// Inter for text, Plus Jakarta Sans for headings and figures; both served from this site by
// next/font, so no page asks Google for anything.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["600", "700", "800"], variable: "--font-jakarta", display: "swap" });

export const metadata: Metadata = {
  title: DEFAULT_PRODUCT_NAME,
  description: "Accounts, stock and sales for trading and distribution companies.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" dir="ltr" className={`h-full antialiased ${inter.variable} ${jakarta.variable}`}>
      <body className="flex min-h-full flex-col">
        <EmailLinkCatcher />
        {children}
      </body>
    </html>
  );
}
