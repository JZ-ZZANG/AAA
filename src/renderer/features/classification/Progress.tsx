import { useEffect, useState } from "react";

function ProgressGroups({ groups, primaryName }) {
  return <section className="progress-groups">{groups.map((group) => {
    const percentage = group.total ? Math.round(group.complete / group.total * 100) : 0;
    return <article className="progress-group" key={group.valueId || "project"}><header><div><small>{group.primaryName || primaryName}</small><h2>{group.name}</h2></div><strong>{group.complete} / {group.total}</strong></header><div className="progress-track small"><div className="progress-fill" style={{ width: `${percentage}%` }} /></div>{group.incomplete.length ? <ul>{group.incomplete.map((item) => <li className={item.state} key={item.key}>{item.label}</li>)}</ul> : <p className="complete-label">완료</p>}</article>;
  })}</section>;
}

function Progress({ project, refreshVersion }) {
  const [progress, setProgress] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    window.aaa.assets.progress(project.id).then((result) => {
      if (active) setProgress(result);
    }).catch((reason) => {
      if (active) setError(reason.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [project.id, project.updatedAt, refreshVersion]);

  if (loading) return <div className="empty-state">불러오는 중</div>;
  if (error) return <div className="empty-state">{error}</div>;
  if (!progress) return <div className="empty-state">설정에서 에셋 분류 기준과 에셋 저장 규칙을 추가하세요.</div>;
  const percentage = progress.overallTotal ? Math.round(progress.complete / progress.overallTotal * 100) : 0;
  const classificationPercentage = progress.total ? Math.round(progress.classified / progress.total * 100) : 0;
  const censorshipPercentage = progress.total ? Math.round(progress.censored / progress.total * 100) : 0;

  return <div className="progress-page">
    <section className="progress-summary"><div className="progress-number"><strong>{percentage}%</strong><span>전체 진행률</span></div><div><div className="progress-track"><div className="progress-fill" style={{ width: `${percentage}%` }} /></div><p>{progress.complete} / {progress.overallTotal}</p></div><div className="progress-breakdown"><article><header><span>분류 진행률</span><strong>{classificationPercentage}%</strong></header><div className="progress-track small"><div className="progress-fill classification" style={{ width: `${classificationPercentage}%` }} /></div><p>{progress.classified} / {progress.total}</p></article><article className={!project.censorshipConfig.enabled ? "disabled" : ""}><header><span>검열 진행률</span><strong>{project.censorshipConfig.enabled ? `${censorshipPercentage}%` : "비활성화"}</strong></header><div className="progress-track small"><div className="progress-fill censorship" style={{ width: project.censorshipConfig.enabled ? `${censorshipPercentage}%` : "0%" }} /></div><p>{project.censorshipConfig.enabled ? `${progress.censored} / ${progress.total}` : "전체 진행률에서 제외"}</p></article></div></section>
    <ProgressGroups groups={progress.groups} primaryName={progress.primaryName} />
  </div>;
}

export { Progress };
