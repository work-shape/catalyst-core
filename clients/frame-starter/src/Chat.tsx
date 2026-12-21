import { Sparkles } from "lucide-react";
import type { CatalystPageProps } from "@work-shape/catalyst-frame";
import { labels } from "./labels";

const text = labels.chat;

// Static sample questions and answers. Nothing is sent and there is no backend.
export function Chat(_props: CatalystPageProps) {
  return (
    <div className="mx-auto grid w-full max-w-2xl content-start gap-8 p-4 sm:p-6 lg:py-10">
      <p className="text-body text-muted-foreground">{text.hint}</p>
      <dl className="grid gap-8">
        {text.samples.map(({ question, answer }) => (
          <div key={question} className="grid gap-3">
            <dt className="max-w-md justify-self-end rounded-lg bg-primary-soft px-4 py-3 text-body text-primary-soft-foreground">
              {question}
            </dt>
            <dd className="flex max-w-xl items-start gap-3 text-body">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
                <Sparkles aria-hidden={true} className="size-4" />
              </span>
              <span className="pt-1">{answer}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
