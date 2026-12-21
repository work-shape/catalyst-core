import { ShieldCheck, Wrench, type LucideIcon } from "lucide-react";
import type { CatalystPageProps } from "@work-shape/catalyst-frame";
import { Card, CardContent, CardHeader, CardTitle } from "@work-shape/catalyst-ui";
import { labels, type KnowledgeIcon } from "./labels";

const text = labels.knowledge;
const icons: Readonly<Record<KnowledgeIcon, LucideIcon>> = {
  maintenance: Wrench,
  safety: ShieldCheck
};

// Read-only sample content.
export function Knowledge(_props: CatalystPageProps) {
  return (
    <div className="grid max-w-5xl content-start gap-4 p-4 sm:p-6">
      <p className="text-body text-muted-foreground">{text.hint}</p>
      <div className="grid gap-4 md:grid-cols-2">
        {text.sections.map((section) => {
          const Icon = icons[section.icon];
          return (
            <Card key={section.title} padding="md">
              <CardHeader>
                <div className="flex items-center gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary-soft-foreground">
                    <Icon aria-hidden={true} className="size-5" />
                  </span>
                  <CardTitle>{section.title}</CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-4">
                  {section.articles.map((article) => (
                    <li key={article.title} className="grid gap-1">
                      <span className="text-label">{article.title}</span>
                      <span className="text-body text-muted-foreground">{article.text}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
