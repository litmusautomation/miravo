import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";

export function CreditLine({ className, locale }: { className?: string; locale: Locale }) {
  const credit = homeCopy[locale].footer.credit;
  const linkClass = "underline-offset-4 hover:text-(--miravo-foreground) hover:underline";

  return (
    <p className={className}>
      {credit.lead}{" "}
      <a className={linkClass} href={credit.nameHref} rel="noreferrer" target="_blank">
        {credit.name}
      </a>{" "}
      {credit.between}{" "}
      <a className={linkClass} href={credit.orgHref} rel="noreferrer" target="_blank">
        {credit.org}
      </a>
    </p>
  );
}
