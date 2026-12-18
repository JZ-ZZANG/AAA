import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Search, Trash2 } from "lucide-react";

const SORT_KEY = "aaa-project-list-sort";
const columns = [
  { key: "name", label: "프로젝트 이름", ascending: true },
  { key: "assetCount", label: "에셋 수", ascending: false },
  { key: "updatedAt", label: "수정일", ascending: false }
];
const names = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
const dates = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit" });

function loadSort() {
  const [key, direction] = (localStorage.getItem(SORT_KEY) || "").split(":");
  if (!columns.some((column) => column.key === key)) return { key: "updatedAt", ascending: false };
  return { key, ascending: direction === "asc" };
}

function listProjects(projects, query, sort) {
  const search = query.trim().toLowerCase();
  const matches = projects.filter((project) => project.name.toLowerCase().includes(search));
  const direction = sort.ascending ? 1 : -1;
  return matches.sort((a, b) => {
    if (sort.key === "name") return direction * names.compare(a.name, b.name);
    if (sort.key === "assetCount") return direction * (a.assetCount - b.assetCount);
    return direction * (Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  });
}

function ProjectThumbnail({ image }) {
  return (
    <span className={`project-thumbnail ${image ? "has-image" : ""}`}>
      {image && <img loading="lazy" src={`aaa-asset://${image.id}?v=${encodeURIComponent(image.createdAt)}`} alt="" />}
    </span>
  );
}

function Home({ projects, loading, thumbnailRatio, onCreate, onOpen }) {
  return (
    <main className="page home-page">
      <section className="home-section home-project-section">
        <header className="home-heading">
          <h1>최근 프로젝트</h1>
          <button className="primary-button" onClick={onCreate}>＋ 프로젝트 생성</button>
        </header>
        {loading || !projects.length ? (
          <div className="empty-state">{loading ? "불러오는 중" : "프로젝트가 없습니다."}</div>
        ) : (
          <div className="recent-project-grid" data-thumbnail-ratio={thumbnailRatio}>
            {projects.slice(0, 3).map((project) => (
              <button className="project-card" key={project.id} title={project.name} onClick={() => onOpen(project.id)}>
                <ProjectThumbnail image={project.titleImage} />
                <strong>{project.name}</strong>
              </button>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

function ProjectList({ projects, loading, onCreate, onOpen, onDelete }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState(loadSort);
  const visible = listProjects(projects, query, sort);

  function sortBy(column) {
    const ascending = sort.key === column.key ? !sort.ascending : column.ascending;
    listRef.current?.scrollTo(0, 0);
    setSort({ key: column.key, ascending });
    localStorage.setItem(SORT_KEY, `${column.key}:${ascending ? "asc" : "desc"}`);
  }

  return (
    <main className="page home-page">
      <section className="home-section home-project-section">
        <header className="home-heading">
          <h1>전체 프로젝트{!loading && <span className="project-count">{projects.length}</span>}</h1>
          <div className="project-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="프로젝트 검색"
              placeholder="프로젝트 검색"
              value={query}
              onChange={(event) => {
                listRef.current?.scrollTo(0, 0);
                setQuery(event.target.value);
              }}
            />
          </div>
          <button className="primary-button" onClick={onCreate}>＋ 프로젝트 생성</button>
        </header>
        {loading || !projects.length ? (
          <div className="empty-state">{loading ? "불러오는 중" : "프로젝트가 없습니다."}</div>
        ) : (
          <div className="project-list" ref={listRef}>
            <table aria-label="전체 프로젝트">
              <thead>
                <tr>
                  {columns.map((column) => {
                    const active = sort.key === column.key;
                    const Arrow = sort.ascending ? ArrowUp : ArrowDown;
                    return (
                      <th key={column.key} scope="col" aria-sort={active ? (sort.ascending ? "ascending" : "descending") : undefined}>
                        <button onClick={() => sortBy(column)}>
                          {column.label}{active && <Arrow size={14} aria-hidden="true" />}
                        </button>
                      </th>
                    );
                  })}
                  <th scope="col" aria-label="삭제" />
                </tr>
              </thead>
              <tbody>
                {visible.map((project) => (
                  <tr key={project.id}>
                    <td>
                      <button className="project-open" onClick={() => onOpen(project.id)}>
                        <ProjectThumbnail image={project.titleImage} />
                        <span>{project.name}</span>
                      </button>
                    </td>
                    <td>{project.assetCount}</td>
                    <td><time dateTime={project.updatedAt}>{dates.format(new Date(project.updatedAt))}</time></td>
                    <td>
                      <button className="project-delete" aria-label={`${project.name} 삭제`} title="프로젝트 삭제" onClick={() => onDelete(project)}>
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!visible.length && <p className="project-no-results">검색 결과가 없습니다.</p>}
          </div>
        )}
      </section>
    </main>
  );
}

export { Home, ProjectList };
