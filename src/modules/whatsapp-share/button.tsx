import { buttonVariants } from "@/components/ui/button";
import { whatsappLink } from "./rules";

/**
 * "Share by WhatsApp": a link that opens WhatsApp with the message typed in. It sends nothing
 * itself, and no file or public link goes with it. With no usable phone on the customer the
 * button says so and WhatsApp opens without a number, to choose the contact there.
 */
export function WhatsAppShare({ phone, message, label = "Share by WhatsApp", testId = "whatsapp-share", size = "default" }: { phone: string | null; message: string; label?: string; testId?: string; size?: "default" | "sm" }) {
  const { href, hasNumber } = whatsappLink(phone, message);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <a href={href} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "outline", size })} data-testid={testId} data-has-number={hasNumber ? "yes" : "no"}>
        {hasNumber ? label : `${label} (no phone saved)`}
      </a>
      {hasNumber ? null : (
        <span className="text-xs text-muted-foreground" data-testid={`${testId}-no-phone`}>
          This customer has no phone number. WhatsApp opens without one: choose the contact there.
        </span>
      )}
    </span>
  );
}
