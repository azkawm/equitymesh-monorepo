import { Wordmark } from "@/components/ui/kinko-mark";
import { footer, links } from "@/lib/landing-content";

const FOOTER_LINKS = [
  { label: "Protocol", href: "#system" },
  { label: "Demo", href: "#demo" },
  { label: "Docs", href: links.architecture },
  { label: "GitHub", href: links.github },
];

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto grid max-w-[80rem] gap-10 px-6 py-12 lg:grid-cols-12 lg:px-16">
        <div className="lg:col-span-5">
          <Wordmark />
          <p className="mt-3 max-w-[26rem] text-sm text-muted">{footer.descriptor}</p>
        </div>
        <nav aria-label="Footer" className="lg:col-span-3">
          <ul className="flex flex-wrap gap-x-5 lg:flex-col">
            {FOOTER_LINKS.map((l) => (
              <li key={l.label}>
                <a href={l.href} className="inline-flex min-h-11 items-center text-sm text-muted transition-colors duration-150 hover:text-text">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p className="text-xs leading-relaxed text-muted lg:col-span-4">{footer.disclaimer}</p>
      </div>
    </footer>
  );
}
