import { Lorebooks } from "./Lorebooks";
import { Prompts } from "./Prompts";

const TEMPLATE_SCOPE = { id: "global-templates", savePath: "" };

function TemplateSettings({ workspace }) {
  const { tab, sidebarCollapsed } = workspace;

  return (
    <main className="page project-page template-settings-page">
      {tab === "prompts" ? <Prompts project={TEMPLATE_SCOPE} sidebarCollapsed={sidebarCollapsed} api={window.aaa.promptTemplates} />
        : tab === "lorebook" ? <Lorebooks project={TEMPLATE_SCOPE} sidebarCollapsed={sidebarCollapsed} api={window.aaa.lorebookTemplates} />
          : tab === "situation" ? <Prompts project={TEMPLATE_SCOPE} sidebarCollapsed={sidebarCollapsed} kind="situation" api={window.aaa.situationTemplates} />
          : <div className="template-situation-page" />}
    </main>
  );
}

export { TemplateSettings };
