export type AgentMode = "auto" | "llm" | "mock";
export type ApiFormat = "openai" | "anthropic";

export interface AgentRuntimeInfo {
  configuredMode: AgentMode;
  effectiveMode: "llm" | "mock";
  model: string;
  modelId: string;
  models: string[];
  baseUrl: string;
  apiFormat: ApiFormat;
  provider: string;
  hasApiKey: boolean;
}

export interface AgentSettings {
  mode: AgentMode;
  baseUrl?: string;
  apiFormat?: ApiFormat;
  apiKey?: string;
  model?: string;
  models?: string[];
}
