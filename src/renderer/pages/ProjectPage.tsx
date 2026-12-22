import { Classification } from "./Classification";
import { Censorship } from "./Censorship";
import { Prompts } from "./Prompts";
import { Lorebooks } from "./Lorebooks";
import { Work } from "./Work";
import { ExportProject } from "./Export";

function ProjectPage({ project, workspace, onProjectChanged, classificationLayout, onClassificationLayoutChange }) {
  const { tab, sidebarCollapsed, toggleSidebar } = workspace;
  let content = <Work project={project} onSaved={onProjectChanged} />;
  if (tab === "classification") content = <Classification project={project} sidebarCollapsed={sidebarCollapsed} layout={classificationLayout} onLayoutChange={onClassificationLayoutChange} onSaved={onProjectChanged} />;
  else if (tab === "prompts") content = <Prompts key={tab} project={project} sidebarCollapsed={sidebarCollapsed} />;
  else if (tab === "lorebook") content = <Lorebooks project={project} sidebarCollapsed={sidebarCollapsed} />;
  else if (tab === "situation") content = <Prompts key={tab} project={project} sidebarCollapsed={sidebarCollapsed} kind="situation" />;
  else if (tab === "censorship" && project.censorshipConfig.enabled) content = <Censorship onToggleSidebar={toggleSidebar} project={project} sidebarCollapsed={sidebarCollapsed} layout={classificationLayout} />;
  else if (tab === "export") content = <ExportProject project={project} />;
  return <main className="page project-page">{content}</main>;
}

export { ProjectPage };
