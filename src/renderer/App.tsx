import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityBar, Modal, DeleteConfirmModal, ToolList, projectTabs, useWorkspaceTabs } from "./components/Shell";
import { FindShortcutContext } from "./components/PromptFind";
import { ProjectAgentProvider } from "./features/agent/ProjectAgent";
import { AgentPanel } from "./features/agent/AgentPanel";
import { flushCensorEdits } from "./features/censorship/edit-flushers";
import { withProjectCensorshipDefaults } from "./features/censorship/settings";
import { Home, ProjectList } from "./pages/Home";
import { AppSettings } from "./pages/AppSettings";
import { ProjectPage } from "./pages/ProjectPage";
import { TemplateSettings } from "./pages/TemplateSettings";
import { GifMaker } from "./pages/GifMaker";
import { StandaloneAiCensor } from "./pages/StandaloneAiCensor";
import { loadAppPreferences } from "./preferences/app-preferences";
import { matchesShortcut } from "./preferences/shortcuts";
import { writeStoredPreferences } from "./preferences/storage";

export default function App() {
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [overview, setOverview] = useState("home");
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [showSettings, setShowSettings] = useState<boolean | "agent">(false);
  const [tool, setTool] = useState<string | null>(null);
  const [globalDataVersion, setGlobalDataVersion] = useState(0);
  const [aiRunning, setAiRunning] = useState(false);
  const { projectWorkspace, templateWorkspace } = useWorkspaceTabs();
  const navigationId = useRef(0);
  const [deleteProject, setDeleteProject] = useState(null);
  const [deleteProjectName, setDeleteProjectName] = useState("");
  const [updateState, setUpdateState] = useState({ status: "checking", currentVersion: "", latestVersion: "", percent: 0, message: "" });
  const [aiRuntimeSetup, setAiRuntimeSetup] = useState(null);
  const closing = useRef(false);
  const [preferences, setPreferences] = useState(loadAppPreferences);

  useLayoutEffect(() => {
    window.aaa.window.setUiScale(preferences.uiScale);
  }, [preferences.uiScale]);

  useLayoutEffect(() => {
    document.documentElement.dataset.font = preferences.fontFamily;
    document.documentElement.style.setProperty("--prompt-font-size", `${preferences.promptFontSize}px`);
  }, [preferences.fontFamily, preferences.promptFontSize]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      const resolved = preferences.theme === "system" ? (media.matches ? "dark" : "light") : preferences.theme;
      document.documentElement.dataset.theme = resolved;
    };
    applyTheme();
    media.addEventListener("change", applyTheme);
    writeStoredPreferences(preferences);
    return () => media.removeEventListener("change", applyTheme);
  }, [preferences]);

  async function loadProjects() { setProjects(await window.aaa.projects.list()); setLoading(false); }
  useEffect(() => { loadProjects().catch(() => setLoading(false)); }, []);
  useEffect(() => {
    window.aaa.updates.getState().then(setUpdateState).catch(() => setUpdateState((current) => ({ ...current, status: "error" })));
    return window.aaa.updates.onStateChanged(setUpdateState);
  }, []);
  useEffect(() => {
    let active = true;
    const unsubscribe = window.aaa.aiRuntime.onProgress((progress) => {
      if (active) setAiRuntimeSetup((current) => current ? { ...current, progress, message: progress.message } : current);
    });
    window.aaa.aiRuntime.consumeInstallRequest().then(async (requested) => {
      if (!requested || !active) return;
      setAiRuntimeSetup({ status: "installing", progress: { percent: 0 }, message: "AI 검열 기능 준비 중" });
      try {
        const installed = await window.aaa.aiRuntime.install();
        if (active) setAiRuntimeSetup({ status: "complete", progress: { percent: 100 }, message: `AI 검열 기능 ${installed.version} 설치 완료` });
      } catch (error) {
        if (active) setAiRuntimeSetup({ status: "error", progress: null, message: error.message });
      }
    }).catch((error) => { if (active) setAiRuntimeSetup({ status: "error", progress: null, message: error.message }); });
    return () => { active = false; unsubscribe(); };
  }, []);
  useEffect(() => window.aaa.window.onCloseRequested(async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      await flushCensorEdits();
      await window.aaa.window.confirmClose();
    } catch (error) {
      closing.current = false;
      alert(`저장하지 못해 종료하지 않았습니다.\n${error.message}`);
    }
  }), []);
  useEffect(() => {
    const listener = (event) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!/^F\d+$/.test(event.key) && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName))) return;
      if (matchesShortcut(event, preferences.shortcuts.settings)) {
        event.preventDefault();
        setShowSettings((current) => !current);
        return;
      }
      const destination = ["home", "projects", "tools"].find((key) => matchesShortcut(event, preferences.shortcuts[key]));
      if (destination && !aiRunning) {
        event.preventDefault();
        setShowSettings(false);
        navigate({ destination });
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [project, aiRunning, preferences.shortcuts]);
  useEffect(() => { setDeleteProjectName(""); }, [deleteProject]);
  function enterProject(nextProject) {
    const opened = withProjectCensorshipDefaults(nextProject);
    const startPage = projectTabs.find(({ id }) => id === preferences.projectStartPage &&
      (id !== "censorship" || opened.censorshipConfig.enabled));
    setTool(null);
    projectWorkspace.setTab(startPage?.id ?? "work");
    setProject(opened);
  }

  async function navigate({ projectId = "", toolId = "", destination = "home" } = {}) {
    if (aiRunning) return;
    const request = ++navigationId.current;
    try {
      if (project) await flushCensorEdits();
      if (request !== navigationId.current) return;
      if (projectId) {
        const nextProject = await window.aaa.projects.get(projectId);
        if (request !== navigationId.current) return;
        if (!nextProject) {
          await loadProjects();
          return;
        }
        enterProject(nextProject);
      } else if (toolId) {
        setProject(null);
        templateWorkspace.setTab("prompts");
        setTool(toolId);
      } else {
        setOverview(destination);
        setTool(null);
        setProject(null);
        await loadProjects();
      }
    } catch (error) {
      if (request === navigationId.current) alert(error.message);
    }
  }

  function updateProject(saved) {
    setProject((current) => current?.id === saved.id ? withProjectCensorshipDefaults({ ...current, ...saved }) : current);
    setProjects((current) => current
      .map((item) => item.id === saved.id ? { ...item, name: saved.name, updatedAt: saved.updatedAt } : item)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
  }

  function updateClassificationLayout(projectId, layout) {
    setPreferences((current) => {
      const previousArea = current.classificationAreas?.[projectId] || {};
      const nextArea = {
        ...previousArea,
        ...(Array.isArray(layout.sidebarTagIds) ? { sidebarTagIds: layout.sidebarTagIds } : {}),
        ...(Array.isArray(layout.topbarTagIds) ? { topbarTagIds: layout.topbarTagIds } : {})
      };
      return {
        ...current,
        columns: layout.columns,
        ratio: layout.ratio,
        classificationAreas: { ...current.classificationAreas, [projectId]: nextArea }
      };
    });
  }

  let page;
  if (tool === "ai") {
    page = <StandaloneAiCensor running={aiRunning} setRunning={setAiRunning} />;
  } else if (tool === "gif") {
    page = <GifMaker />;
  } else if (tool === "templates") {
    page = <TemplateSettings key={globalDataVersion} workspace={templateWorkspace} />;
  } else if (project) {
    const classificationArea = preferences.classificationAreas?.[project.id] || {};
    page = (
      <ProjectAgentProvider key={project.id} projectId={project.id} setTab={projectWorkspace.setTab}>
        <ProjectPage
          project={project}
          workspace={projectWorkspace}
          onProjectChanged={updateProject}
          classificationLayout={{
            columns: preferences.columns,
            ratio: preferences.ratio,
            sidebarTagIds: classificationArea.sidebarTagIds,
            topbarTagIds: classificationArea.topbarTagIds
          }}
          onClassificationLayoutChange={(layout) => updateClassificationLayout(project.id, layout)}
        />
        <AgentPanel onSettings={() => setShowSettings("agent")} />
      </ProjectAgentProvider>
    );
  } else if (overview === "tools") {
    page = <ToolList onTool={(toolId) => navigate({ toolId })} />;
  } else if (overview === "projects") {
    page = (
      <ProjectList
        projects={projects}
        loading={loading}
        onCreate={() => setModal(true)}
        onOpen={(projectId) => navigate({ projectId })}
        onDelete={setDeleteProject}
      />
    );
  } else {
    page = <Home projects={projects} loading={loading}
      onCreate={() => setModal(true)} onOpen={(projectId) => navigate({ projectId })} />;
  }

  const updateBlocking = ["downloading", "installing"].includes(updateState.status);
  return (
    <div className="app" data-thumbnail-ratio={preferences.projectThumbnailRatio}>
      <ActivityBar
        project={project}
        tool={tool}
        workspace={project ? projectWorkspace : tool === "templates" ? templateWorkspace : null}
        locked={aiRunning}
        onHome={() => navigate()}
        overview={project || tool ? null : overview}
        onProjects={() => navigate({ destination: "projects" })}
        onTools={() => navigate({ destination: "tools" })}
        onSettings={() => setShowSettings(true)}
      />
      <FindShortcutContext.Provider value={preferences.findShortcuts}>{page}</FindShortcutContext.Provider>
      {showSettings && (
        <AppSettings
          initialTab={showSettings === "agent" ? "agent" : "general"}
          preferences={preferences}
          onChange={setPreferences}
          onBack={() => setShowSettings(false)}
          updateState={updateState}
          onCheckUpdate={() => window.aaa.updates.check()}
          onInstallUpdate={() => window.aaa.updates.install()}
          onDataRestored={() => setGlobalDataVersion((current) => current + 1)}
        />
      )}
      {modal && (
        <Modal
          onClose={() => setModal(false)}
          onCreated={(created) => {
            setModal(false);
            enterProject(created);
            loadProjects();
          }}
        />
      )}
      {deleteProject && (
        <DeleteConfirmModal
          title="프로젝트 삭제"
          target={deleteProject.name}
          confirmDisabled={deleteProjectName !== deleteProject.name}
          onClose={() => setDeleteProject(null)}
          onConfirm={async () => {
            await window.aaa.projects.delete(deleteProject.id);
            setDeleteProject(null);
            loadProjects();
          }}
        >
          <label className="project-delete-confirmation">
            <span>확인을 위해 프로젝트 이름을 입력하세요.</span>
            <input autoFocus value={deleteProjectName} onChange={(event) => setDeleteProjectName(event.target.value)} placeholder={deleteProject.name} />
          </label>
        </DeleteConfirmModal>
      )}
      {aiRuntimeSetup && (
        <div className="modal-backdrop ai-runtime-setup-backdrop">
          <section className="modal ai-runtime-setup-modal">
            <div className="modal-heading">
              <h2>AI 검열 기능 설치</h2>
              {aiRuntimeSetup.status !== "installing" && (
                <button className="modal-close" onClick={() => setAiRuntimeSetup(null)}>×</button>
              )}
            </div>
            {aiRuntimeSetup.progress && (
              <div className="ai-runtime-progress">
                <div><span style={{ width: `${aiRuntimeSetup.progress.percent || 0}%` }} /></div>
              </div>
            )}
            <p>{aiRuntimeSetup.message}</p>
            <div className="modal-actions">
              {aiRuntimeSetup.status === "installing" ? (
                <button className="danger-button" onClick={() => window.aaa.aiRuntime.cancelInstall()}>취소</button>
              ) : (
                <button className="primary-button" onClick={() => setAiRuntimeSetup(null)}>확인</button>
              )}
            </div>
          </section>
        </div>
      )}
      {updateBlocking && (
        <div className="update-blocking-overlay" role="alert" aria-live="assertive">
          <div className="update-blocking-dialog">
            <div className="update-progress-track">
              <span style={{ width: `${updateState.status === "installing" ? 100 : updateState.percent}%` }} />
            </div>
            <strong>{updateState.status === "installing" ? "업데이트를 설치하기 위해 앱을 종료합니다." : "업데이트를 다운로드하는 중입니다."}</strong>
            {updateState.status === "downloading" && <span>{Math.round(updateState.percent)}%</span>}
          </div>
        </div>
      )}
    </div>
  );
}
