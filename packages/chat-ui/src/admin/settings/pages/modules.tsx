import { useQuery } from "@tanstack/react-query";
import type { InstanceModule } from "@work-shape/catalyst-api-client";
import {
  Badge,
  PageHeader,
  ReadView,
  SkeletonList,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  readOf
} from "@work-shape/catalyst-ui";
import { useTranslation } from "../../../shared/i18n";
import { moduleTexts } from "../../../shared/module-texts";
import { OperatorManaged } from "../operator-managed";
import { useInstance } from "../../../shared/api/instance";

/**
 * Instance > Modules: which optional features this instance runs. The switch of a module is
 * release config, so the page has none: it says where the switch is.
 */
export function ModulesPage() {
  const { t } = useTranslation();
  const { client, keys } = useInstance();
  const modulesQuery = useQuery({
    queryKey: keys.instanceModules(),
    queryFn: async () => (await client.instance.modules.list()).items
  });
  const modules = modulesQuery.data;

  return (
    <>
      <PageHeader title={t("modules.title")} description={t("modules.description")} />
      <div className="grid gap-4">
        <OperatorManaged>{t("modules.operatorManaged")}</OperatorManaged>
        {/* A refresh that failed leaves the table that was loaded. */}
        <ReadView
          read={readOf({
            data: modules,
            isError: modulesQuery.isError && modules === undefined,
            refetch: modulesQuery.refetch
          })}
          error={t("modules.loadFailed")}
          loading={<SkeletonList rows={4} />}
        >
          {(listed) => <ModuleTable modules={listed} />}
        </ReadView>
      </div>
    </>
  );
}

function ModuleTable({ modules }: { modules: readonly InstanceModule[] }) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("modules.module")}</TableHead>
          <TableHead>{t("modules.state")}</TableHead>
          <TableHead>{t("modules.contributes")}</TableHead>
          <TableHead>{t("modules.configKey")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {modules.map((module) => {
          const texts = moduleTexts[module.name];
          return (
            <TableRow key={module.name} data-module={module.name}>
              <TableCell>
                {texts ? t(texts.name) : module.name}
                {texts ? (
                  <div className="mt-1 text-caption text-muted-foreground">
                    {t(texts.description)}
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <Badge tone={module.enabled ? "success" : "neutral"} dot>
                  {t(module.enabled ? "modules.on" : "modules.off")}
                </Badge>
              </TableCell>
              <TableCell className="text-muted-foreground">
                <Contributions module={module} />
              </TableCell>
              <TableCell className="font-mono whitespace-nowrap">{module.configKey}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** What the module adds while it is on: its kinds and job kinds by name, the rest counted. */
function Contributions({ module }: { module: InstanceModule }) {
  const { t, locale } = useTranslation();
  if (!module.shipped) {
    return t("modules.notShipped");
  }
  const parts = [
    module.kinds.length > 0 ? t("modules.kinds", { kinds: module.kinds.join(", ") }) : undefined,
    module.operationCount > 0
      ? t("modules.operations", { count: module.operationCount.toLocaleString(locale) })
      : undefined,
    module.jobKinds.length > 0
      ? t("modules.jobKinds", { kinds: module.jobKinds.join(", ") })
      : undefined,
    module.toolCount > 0
      ? t("modules.tools", { count: module.toolCount.toLocaleString(locale) })
      : undefined
  ].filter((part) => part !== undefined);
  if (parts.length === 0) {
    return t("modules.interfaceOnly");
  }
  return (
    <ul className="grid gap-1">
      {parts.map((part) => (
        <li key={part}>{part}</li>
      ))}
    </ul>
  );
}
