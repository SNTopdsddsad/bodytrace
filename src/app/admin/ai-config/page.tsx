import { AdminAiConfigManager } from "@/components/admin/admin-ai-config-manager";
import { AdminMigrationNotice } from "@/components/admin/admin-server-ui";
import { requireAdminPageSession } from "@/lib/admin-auth";
import { isMysqlSchemaNotMigratedError } from "@/services/admin";
import { getAdminAiConfig, type AdminAiConfigView } from "@/services/ai-config";

export default async function AdminAiConfigPage() {
  await requireAdminPageSession();
  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

  let config: AdminAiConfigView | null = null;
  let notMigrated = false;

  try {
    config = await getAdminAiConfig({ strictMigrationCheck: true });
  } catch (error) {
    if (isMysqlSchemaNotMigratedError(error)) {
      notMigrated = true;
    } else {
      throw error;
    }
  }

  if (notMigrated || !config) {
    return (
      <AdminMigrationNotice
        pageTitle="云端托管 AI 动态配置"
        subtitle="视觉与文本模型网关、加密密钥、分层配额与全局紧急熔断"
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          云端托管 AI 动态配置
        </h1>
        <p className="text-xs leading-5 text-muted-foreground">
          支持三级优先级（数据库覆盖 &gt; .env 环境变量 &gt; 内置默认值）无重启热更新模型网关、AES-256-GCM 静态加密密钥、分层每日配额与紧急熔断，多实例在 15 秒内自动同步。
        </p>
      </div>

      <AdminAiConfigManager initialConfig={config} timeZone={timeZone} />
    </div>
  );
}
