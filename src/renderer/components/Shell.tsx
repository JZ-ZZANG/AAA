import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Clapperboard, Copy, FileText, FolderOpen, Home as HomeIcon, Images, LibraryBig, MessagesSquare, Minus, PackageOpen, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, ScanEye, Settings, ShieldCheck, Square, Wrench, X } from "lucide-react";
import { shortcutFromEvent, wheelShortcutFromEvent } from "../preferences/shortcuts";

function displayedShortcut(value) {
  return String(value || "").replaceAll("WheelUp", "Wheel↑").replaceAll("WheelDown", "Wheel↓");
}

function ShortcutInput({ value, onChange, allowWheel = false, ariaLabel = "단축키", readShortcut = shortcutFromEvent }) {
  const [capturing, setCapturing] = useState(false);
  return <input
    className={capturing ? "shortcut-input-capturing" : ""}
    aria-label={ariaLabel}
    readOnly
    value={capturing ? "입력 대기..." : displayedShortcut(value)}
    onClick={(event) => { setCapturing(true); event.currentTarget.select(); }}
    onBlur={() => setCapturing(false)}
    onKeyDown={(event) => {
      if (!capturing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") { setCapturing(false); return; }
      const shortcut = readShortcut(event);
      if (!shortcut) return;
      const error = onChange(shortcut);
      if (typeof error === "string") {
        event.currentTarget.setCustomValidity(error);
        event.currentTarget.reportValidity();
        event.currentTarget.setCustomValidity("");
        return;
      }
      setCapturing(false);
    }}
    onWheel={allowWheel ? (event) => {
      if (!capturing) return;
      event.preventDefault();
      event.stopPropagation();
      onChange(wheelShortcutFromEvent(event));
      setCapturing(false);
    } : undefined}
  />;
}

function WindowControls() {
  const [isMaximized, setMaximized] = useState(false);
  useEffect(() => {
    window.aaa.window.isMaximized().then(setMaximized);
    return window.aaa.window.onMaximizedChanged(setMaximized);
  }, []);
  return <div className="window-controls"><button aria-label="최소화" title="최소화" onClick={() => window.aaa.window.minimize()}><Minus size={15} /></button><button aria-label={isMaximized ? "이전 크기로" : "최대화"} title={isMaximized ? "이전 크기로" : "최대화"} onClick={() => window.aaa.window.toggleMaximize()}>{isMaximized ? <Copy size={14} /> : <Square size={13} />}</button><button aria-label="닫기" title="닫기" className="close" onClick={() => window.aaa.window.close()}><X size={16} /></button></div>;
}

function Modal({ onClose, onCreated }) {
  const [mode, setMode] = useState(null);
  const [name, setName] = useState("");
  const [savePath, setSavePath] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [archivePath, setArchivePath] = useState("");

  async function chooseDirectory() {
    const selected = await window.aaa.chooseDirectory();
    if (selected) setSavePath(selected);
  }

  async function submit(event) {
    event.preventDefault();
    setSaving(true); setError("");
    try { onCreated(mode === "restore" ? await window.aaa.projects.restore({ archivePath, savePath }) : await window.aaa.projects.create({ name })); }
    catch (reason) { setError(reason.message); }
    finally { setSaving(false); }
  }

  async function chooseArchive() {
    try { const selected = await window.aaa.projects.chooseArchive(); if (selected) { setArchivePath(selected.archivePath); setName(selected.name); setError(""); } }
    catch (reason) { setError(reason.message); }
  }

  if (!mode) return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="modal project-mode-modal"><div className="modal-heading"><h2>프로젝트 추가</h2><button className="modal-close" onClick={onClose}>×</button></div><div className="project-mode-options"><button className="outline-button" onClick={() => setMode("new")}><strong>새 프로젝트 생성</strong><span>새로운 빈 프로젝트를 만듭니다.</span></button><button className="outline-button" onClick={() => setMode("restore")}><strong>기존 프로젝트 복원</strong><span>프로젝트 ZIP 파일을 통해 프로젝트를 복원합니다.</span></button></div></section></div>;

  const restoreMode = mode === "restore";
  const locationField = <label>프로젝트 저장 위치<div className="directory-field"><input readOnly value={savePath} placeholder="저장할 폴더를 선택해 주세요" /><button type="button" className="outline-button" onClick={chooseDirectory}>위치 선택</button></div></label>;
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="modal"><div className="modal-heading"><h2>{restoreMode ? "기존 프로젝트 복원" : "새 프로젝트 생성"}</h2><button className="modal-close" onClick={onClose}>×</button></div><form className="project-create-form" onSubmit={submit}>{restoreMode ? <><label>프로젝트 압축파일<div className="directory-field"><input readOnly value={archivePath} placeholder="ZIP 파일을 선택해 주세요" /><button type="button" className="outline-button" onClick={chooseArchive}>파일 선택</button></div></label>{name && <label>복원할 프로젝트<input readOnly value={name} /></label>}{locationField}</> : <><label>프로젝트 이름<input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label></>}{error && <p className="error">{error}</p>}<div className="modal-actions"><button type="button" className="text-button" onClick={() => { setMode(null); setError(""); }}>이전</button><button className="primary-button" disabled={saving || !name.trim() || (restoreMode && (!savePath.trim() || !archivePath))}>{restoreMode ? "복원" : "생성"}</button></div></form></section></div>;
}

function ConfirmModal({ title, target, message, action, busy = false, confirmDisabled = false, onClose, onConfirm, children = null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  return createPortal(<dialog ref={dialog} className="modal delete-modal" aria-label={title}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    <div className="modal-heading">
      <h2>{title}</h2>
      <button type="button" className="modal-close icon-button" aria-label="닫기" disabled={busy} onClick={onClose}><X size={18} /></button>
    </div>
    <p><strong>{target}</strong><span>{message}</span><span>이 작업은 되돌릴 수 없습니다.</span></p>
    {children}
    <div className="modal-actions">
      <button type="button" className="text-button" disabled={busy} onClick={onClose}>취소</button>
      <button type="button" className="danger-button" disabled={busy || confirmDisabled} onClick={onConfirm}>{busy ? `${action} 중…` : action}</button>
    </div>
  </dialog>, document.body);
}

function DeleteConfirmModal(props: Omit<Parameters<typeof ConfirmModal>[0], "message" | "action">) {
  return <ConfirmModal {...props} message="이 항목을 삭제하시겠습니까?" action="삭제" />;
}

export const projectTabs = [
  { id: "work", label: "작품", icon: PanelsTopLeft },
  { id: "prompts", label: "프롬프트", icon: FileText, sidebar: "prompt", template: true },
  { id: "lorebook", label: "로어북", icon: BookOpen, sidebar: "lorebook", template: true },
  { id: "situation", label: "시작 상황", icon: MessagesSquare, sidebar: "situation", template: true },
  { id: "classification", label: "에셋 분류", icon: Images, sidebar: "classification" },
  { id: "censorship", label: "에셋 검열", icon: ScanEye, sidebar: "censorship" },
  { id: "export", label: "내보내기", icon: PackageOpen }
];

const SIDEBAR_KEY = "aaa-sidebar-collapsed";

function useWorkspaceTabs() {
  const [projectTab, setProjectTab] = useState("work");
  const [templateTab, setTemplateTab] = useState("prompts");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "true");

  function toggleSidebar() {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    localStorage.setItem(SIDEBAR_KEY, String(next));
  }

  function workspace(tab, setTab, templateMode) {
    const hasSidebar = projectTabs.some((item) => item.id === tab && item.sidebar);
    return { tab, setTab, templateMode, hasSidebar, sidebarCollapsed, toggleSidebar };
  }

  return {
    projectWorkspace: workspace(projectTab, setProjectTab, false),
    templateWorkspace: workspace(templateTab, setTemplateTab, true)
  };
}

const tools = [
  { id: "templates", label: "템플릿 설정", icon: LibraryBig },
  { id: "gif", label: "움짤 생성", icon: Clapperboard },
  { id: "ai", label: "에셋 AI 검열", icon: ShieldCheck }
];

function WorkspaceButtons({ workspace, censorshipEnabled }) {
  const { tab, setTab, templateMode } = workspace;
  return (
    <div className="activity-group" role="group" aria-label={templateMode ? "템플릿" : "프로젝트 작업"}>
      {projectTabs.map(({ id, label, icon: Icon, template }) => {
        if (templateMode && !template) return null;
        const active = tab === id;
        return (
          <button
            key={id}
            className={active ? "active" : ""}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            data-tooltip={label}
            disabled={id === "censorship" && !censorshipEnabled}
            onClick={(event) => {
              event.currentTarget.scrollIntoView({ block: "nearest" });
              if (!active) setTab(id);
            }}
          >
            <Icon size={26} strokeWidth={1.65} />
          </button>
        );
      })}
    </div>
  );
}

function ToolList({ onTool }) {
  return (
    <main className="page home-page">
      <section className="home-section">
        <header className="home-heading"><h1>제작 도구</h1></header>
        <div className="tool-list">
          {tools.map(({ id, label, icon: Icon }) => (
            <button key={id} onClick={() => onTool(id)}>
              <Icon size={22} strokeWidth={1.65} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

function ActivityBar({ project, tool, workspace, locked, overview, onHome, onProjects, onTools, onSettings }) {
  const currentTool = tools.find((item) => item.id === tool);
  const context = overview === "projects" ? "전체 프로젝트" : overview === "tools" ? "제작 도구" : project?.name || currentTool?.label;
  const sidebarLabel = workspace?.sidebarCollapsed ? "사이드바 펼치기" : "사이드바 접기";

  return <>
    <header className="window-titlebar">
      {workspace?.hasSidebar && (
        <button className="titlebar-sidebar-toggle" title={sidebarLabel} aria-label={sidebarLabel}
          aria-expanded={!workspace.sidebarCollapsed} onClick={workspace.toggleSidebar}>
          {workspace.sidebarCollapsed ? <PanelLeftOpen size={20} strokeWidth={1.65} /> : <PanelLeftClose size={20} strokeWidth={1.65} />}
        </button>
      )}
      <div className="window-drag-region">
        <strong>AAA</strong>
        {context && <><span>/</span><span className="titlebar-context-label">{context}</span></>}
      </div>
      <WindowControls />
    </header>
    <nav className="activity-bar" aria-label="작업 탐색">
      <button className={!context ? "active" : ""} aria-label="홈" data-tooltip="홈" disabled={locked} onClick={onHome}>
        <HomeIcon size={26} strokeWidth={1.65} />
      </button>
      <div className="activity-section">
        <button className={overview === "projects" ? "active" : project ? "parent-active" : ""} aria-label="프로젝트" data-tooltip="프로젝트"
          disabled={locked} onClick={onProjects}>
          <FolderOpen size={26} strokeWidth={1.65} />
        </button>
        {project && <WorkspaceButtons workspace={workspace} censorshipEnabled={project.censorshipConfig.enabled} />}
      </div>
      <div className="activity-section">
        <button className={overview === "tools" ? "active" : tool ? "parent-active" : ""} aria-label="제작 도구" data-tooltip="제작 도구"
          disabled={locked} onClick={onTools}>
          <Wrench size={26} strokeWidth={1.65} />
        </button>
        {tool === "templates" && <WorkspaceButtons workspace={workspace} censorshipEnabled={false} />}
      </div>
      <button className="activity-settings" aria-label="설정" data-tooltip="설정" onClick={onSettings}>
        <Settings size={26} strokeWidth={1.65} />
      </button>
    </nav>
  </>;
}

export { ShortcutInput, Modal, ConfirmModal, DeleteConfirmModal, ActivityBar, ToolList, useWorkspaceTabs };
