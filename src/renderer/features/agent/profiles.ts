import { useEffect, useState } from "react";
import type { AgentApi, AgentHistoryApi } from "../../../../electron/agent/contracts.cjs";

export const agent: AgentApi = window.aaa.agent;
export const historyApi: AgentHistoryApi = window.aaa.agentHistory;
export const profilesChanged = "aaa-agent-profiles-changed";

export function useProfiles() {
  const [data, setData] = useState<Awaited<ReturnType<AgentApi["profiles"]>>>({
    profiles: [], presets: [], defaultModel: null, roleModels: { decision: null, summary: null }
  });
  const [error, setError] = useState("");
  useEffect(() => {
    let generation = 0;
    function load() {
      const current = ++generation;
      agent.profiles().then((value) => {
        if (current === generation) { setData(value); setError(""); }
      }).catch((reason) => { if (current === generation) setError(reason.message); });
    }
    load();
    window.addEventListener(profilesChanged, load);
    return () => { generation++; window.removeEventListener(profilesChanged, load); };
  }, []);
  return { ...data, error };
}
