import { useEffect, useRef, useState } from "react";
import { Settings as SettingsIcon } from "lucide-react";
import { WindowControls, Modal, DeleteConfirmModal, ProjectTitlebarNav } from "./components/Shell";
import { flushCensorEdits } from "./features/censorship/edit-flushers";
import { withProjectCensorshipDefaults } from "./features/censorship/settings";
import { Home } from "./pages/Home";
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
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [globalDataVersion, setGlobalDataVersion] = useState(0);
  const [showGifMaker, setShowGifMaker] = useState(false);
  const [showStandaloneAi, setShowStandaloneAi] = useState(false);
  const [deleteProject, setDeleteProject] = useState(null);
  const [deleteProjectName, setDeleteProjectName] = useState("");
  const [updateState, setUpdateState] = useState({ status: "checking", currentVersion: "", latestVersion: "", percent: 0, message: "" });
  const [aiRuntimeSetup, setAiRuntimeSetup] = useState(null);
  const closing = useRef(false);
  const [preferences, setPreferences] = useState(loadAppPreferences);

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
      if (["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) return;
      if (matchesShortcut(event, preferences.shortcuts.settings)) {
        event.preventDefault();
        setShowSettings((current) => !current);
        return;
      }
      if (!project && matchesShortcut(event, preferences.shortcuts.home)) {
        event.preventDefault();
        setShowSettings(false);
        setShowTemplates(false);
        setShowGifMaker(false);
        setShowStandaloneAi(false);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [project, preferences.shortcuts.home, preferences.shortcuts.settings]);
  useEffect(() => { setDeleteProjectName(""); }, [deleteProject]);
  async function openProject(id) {
    setProject(withProjectCensorshipDefaults(await window.aaa.projects.get(id)));
  }

  function updateProject(saved) {
    setProject((current) => current?.id === saved.id ? withProjectCensorshipDefaults({ ...current, ...saved }) : current);
    setProjects((current) => current.map((item) => item.id === saved.id ? { ...item, name: saved.name, updatedAt: saved.updatedAt } : item));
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
  if (showStandaloneAi) {
    page = <StandaloneAiCensor onBack={() => setShowStandaloneAi(false)} />;
  } else if (showGifMaker) {
    page = <GifMaker onBack={() => setShowGifMaker(false)} />;
  } else if (showTemplates) {
    page = <TemplateSettings key={globalDataVersion} onBack={() => setShowTemplates(false)} />;
  } else if (project) {
    const classificationArea = preferences.classificationAreas?.[project.id] || {};
    page = (
      <ProjectPage
        project={project}
        suspended={showSettings}
        onBack={() => { setProject(null); loadProjects(); }}
        onProjectChanged={updateProject}
        classificationLayout={{
          columns: preferences.columns,
          ratio: preferences.ratio,
          sidebarTagIds: classificationArea.sidebarTagIds,
          topbarTagIds: classificationArea.topbarTagIds
        }}
        onClassificationLayoutChange={(layout) => updateClassificationLayout(project.id, layout)}
      />
    );
  } else {
    page = (
      <Home
        projects={projects}
        loading={loading}
        onCreate={() => setModal(true)}
        onOpen={openProject}
        onDelete={setDeleteProject}
        onTemplates={() => setShowTemplates(true)}
        onGifMaker={() => setShowGifMaker(true)}
        onStandaloneAi={() => setShowStandaloneAi(true)}
      />
    );
  }

  const updateBlocking = ["downloading", "installing"].includes(updateState.status);
  return (
    <div className="app">
      <div className="window-drag-region" />
      <WindowControls />
      <button
        className={`global-settings-titlebar ${showSettings ? "active" : ""}`}
        aria-label="설정"
        title="설정"
        onClick={() => setShowSettings(true)}
      >
        <SettingsIcon size={18} />
      </button>
      {!project && !showTemplates && !showGifMaker && !showStandaloneAi && (
        <ProjectTitlebarNav project={null} tab="home" homeActive onHome={() => {}} />
      )}
      {page}
      {showSettings && (
        <AppSettings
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
            setProject(withProjectCensorshipDefaults(created));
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
