import type { CatalystPageProps } from "@work-shape/catalyst-frame";
import { Card, CardContent, CardHeader, CardTitle } from "@work-shape/catalyst-ui";
import { labels } from "./labels";

const codeClassName = "rounded-sm bg-muted px-1 font-mono text-caption";
const { guide } = labels;

// The host header shows the page title, so pages start with their content.
export function Guide(_props: CatalystPageProps) {
  return (
    <div className="grid max-w-3xl content-start gap-4 p-4 sm:p-6">
      {[guide.addPage, guide.chat].map((section) => (
        <Card key={section.title} padding="md">
          <CardHeader>
            <CardTitle>{section.title}</CardTitle>
          </CardHeader>
          <CardContent className="text-body text-muted-foreground">{section.text}</CardContent>
        </Card>
      ))}
      <Card padding="md">
        <CardHeader>
          <CardTitle>{guide.filesTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-2 text-body sm:grid-cols-3">
            {guide.files.map(({ file, description }) => (
              <div key={file} className="contents">
                <dt>
                  <code className={codeClassName}>{file}</code>
                </dt>
                <dd className="text-muted-foreground sm:col-span-2">{description}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
