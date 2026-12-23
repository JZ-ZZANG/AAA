import { readStoredPreferences } from "../../preferences/storage";
import { CENSOR_TARGET_OPTIONS } from "./model-targets";

export const DEFAULT_CENSORSHIP = {
  targets: CENSOR_TARGET_OPTIONS.map(([value]) => value),
  confidence: 50,
  imageSize: 1024,
  dilation: 8,
  method: "solid",
  shape: "circle",
  color: "#ffffff",
  size: 48,
  hardness: 80,
  opacity: 100,
  modelPath: ""
};

export function savedCensorshipSettings() {
  try { return { ...DEFAULT_CENSORSHIP, ...readStoredPreferences().censorship }; }
  catch { return DEFAULT_CENSORSHIP; }
}

export function withProjectCensorshipDefaults(project) {
  if (!project) return project;
  const config = project.censorshipConfig;
  return {
    ...project,
    censorshipConfig: {
      enabled: config?.enabled === true,
      targets: CENSOR_TARGET_OPTIONS.map(([value]) => value),
      method: config?.method || "solid",
      color: "#ffffff",
      modelPath: "",
      outputExtension: ".png",
      removeMetadata: false,
      ...config,
      outputPath: undefined,
      ...(config?.method === "block" ? { method: "solid" } : {})
    }
  };
}
