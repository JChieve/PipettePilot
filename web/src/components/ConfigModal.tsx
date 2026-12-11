import { type FormEvent, type MouseEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { AgentMode, AgentSettings, ApiFormat } from "../../../src/types/agent-config";
import { api } from "../lib/api";
import type { AgentInfo } from "../lib/store";

const PRESETS = [
  { label: "MiniMax · Anthropic", baseUrl: "https://api.minimaxi.com/anthropic", format: "anthropic" },
  { label: "MiniMax · OpenAI", baseUrl: "https://api.minimaxi.com/v1", format: "openai" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", format: "openai" },
  { label: "Anthropic", baseUrl: "https://api.anthropic.com", format: "anthropic" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", format: "openai" },
  { label: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", format: "openai" },
  { label: "本地 Ollama", baseUrl: "http://localhost:11434/v1", format: "openai" },
] as const;

function isOutsideDialog(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}

export function ConfigModal({
  agent,
  onClose,
  onApply,
}: {
  agent: AgentInfo | null;
  onClose: () => void;
  onApply: (cfg: AgentSettings) => Promise<void>;
}) {
  const [mode, setMode] = useState(agent?.configuredMode ?? "auto");
  const [baseUrl, setBaseUrl] = useState(agent?.baseUrl ?? "https://api.deepseek.com/v1");
  const [apiFormat, setApiFormat] = useState<ApiFormat>(agent?.apiFormat ?? "openai");
  const [model, setModel] = useState(agent?.modelId ?? "");
  const [models, setModels] = useState(agent?.models ?? []);
  const [apiKey, setApiKey] = useState("");
  const [discoveryStatus, setDiscoveryStatus] = useState<"idle" | "loading" | "done">("idle");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const baseUrlRef = useRef<HTMLInputElement>(null);
  const lookup = useRef<AbortController | null>(null);
  const pressedOutside = useRef(false);
  const titleId = useId();
  const supportsLightDismiss = "closedBy" in HTMLDialogElement.prototype;
  const endpoint = baseUrl.trim().replace(/\/+$/, "");
  const preset = PRESETS.find((entry) => entry.baseUrl === endpoint && entry.format === apiFormat);
  const savedKeyAvailable = agent?.hasApiKey && agent.baseUrl === endpoint;

  useEffect(() => () => lookup.current?.abort(), []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const dismiss = () => dialogRef.current?.close();

  const resetDiscovery = () => {
    lookup.current?.abort();
    lookup.current = null;
    setDiscoveryStatus("idle");
    setModels([]);
    setError("");
  };

  const changeEndpoint = (url: string, format: ApiFormat) => {
    resetDiscovery();
    if (url.trim().replace(/\/+$/, "") !== endpoint || format !== apiFormat) {
      setModel("");
    }
    setBaseUrl(url);
    setApiFormat(format);
  };

  const refreshModels = async () => {
    if (lookup.current || !baseUrlRef.current?.reportValidity()) return;
    const request = new AbortController();
    lookup.current = request;
    setError("");
    setDiscoveryStatus("loading");
    try {
      const result = await api<{ models: string[] }>("/api/config/agent/models", {
        baseUrl: endpoint,
        apiFormat,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }, undefined, request.signal);
      if (lookup.current !== request) return;
      setModels(result.models);
      setModel((current) => current || result.models[0] || "");
      setDiscoveryStatus("done");
    } catch (err) {
      if (lookup.current !== request) return;
      setDiscoveryStatus("idle");
      setError((err as Error).message);
    } finally {
      if (lookup.current === request) lookup.current = null;
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || lookup.current) return;
    if (mode !== "mock" && !model.trim()) {
      setError("请选择模型或输入模型 ID");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onApply(mode === "mock" ? { mode } : {
        mode, baseUrl: endpoint, apiFormat, model: model.trim(), models,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      dismiss();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby={titleId}
      closedby="any"
      onClose={onClose}
      onPointerDown={supportsLightDismiss ? undefined : (event) => {
        pressedOutside.current = isOutsideDialog(event);
      }}
      onClick={supportsLightDismiss ? undefined : (event) => {
        if (pressedOutside.current && isOutsideDialog(event)) dismiss();
        pressedOutside.current = false;
      }}
    >
      <div className="modal-header">
        <h1 id={titleId}>模型设置</h1>
        <button type="button" className="icon-btn" onClick={dismiss} aria-label="关闭">
          ✕
        </button>
      </div>

      <form className="modal-body" onSubmit={submit}>
        <fieldset className="config-fields" disabled={saving}>
          <div className="config-grid">
            <label className="field">
              <span>运行模式</span>
              <select value={mode} onChange={(e) => {
                const nextMode = e.target.value as AgentMode;
                if (nextMode === "mock" && lookup.current) {
                  lookup.current.abort();
                  lookup.current = null;
                  setDiscoveryStatus("idle");
                }
                setError("");
                setMode(nextMode);
              }}>
                <option value="auto">自动</option>
                <option value="llm">API 模型</option>
                <option value="mock">离线 Mock</option>
              </select>
            </label>
            {mode !== "mock" && (
              <label className="field">
                <span>服务商</span>
                <select value={preset?.baseUrl ?? ""} onChange={(event) => {
                  const entry = PRESETS.find((item) => item.baseUrl === event.target.value);
                  setApiKey("");
                  changeEndpoint(entry?.baseUrl ?? "", entry?.format ?? "openai");
                }}>
                  <option value="">自定义</option>
                  {PRESETS.map((entry) => <option key={entry.baseUrl} value={entry.baseUrl}>{entry.label}</option>)}
                </select>
              </label>
            )}
          </div>

          {mode !== "mock" && (
            <>
              <label className="field">
                <span>API Base URL</span>
                <input ref={baseUrlRef} type="url" required value={baseUrl} autoComplete="off"
                  onChange={(e) => {
                    setApiKey("");
                    changeEndpoint(e.target.value, apiFormat);
                  }} placeholder="https://api.openai.com/v1" />
              </label>
              {!preset && (
                <label className="field">
                  <span>接口协议</span>
                  <select value={apiFormat} onChange={(e) => changeEndpoint(baseUrl, e.target.value as ApiFormat)}>
                    <option value="openai">OpenAI 兼容</option>
                    <option value="anthropic">Anthropic 兼容</option>
                  </select>
                </label>
              )}
              <label className="field">
                <span>API Key</span>
                <input type="password" value={apiKey} autoComplete="off"
                  onChange={(e) => {
                    resetDiscovery();
                    setApiKey(e.target.value);
                  }} placeholder={savedKeyAvailable ? "已保存，留空继续使用" : "填写服务商提供的密钥"} />
              </label>

              <div className="model-discovery">
                <button type="button" className="secondary-btn" onClick={refreshModels} disabled={discoveryStatus === "loading"}>
                  {discoveryStatus === "loading" ? "正在获取…" : "获取模型"}
                </button>
                <span className="model-discovery-status" role="status">
                  {discoveryStatus === "done" && (models.length ? `已获取 ${models.length} 个模型` : "接口未返回模型，可手动输入")}
                </span>
              </div>

              {models.length > 0 && (
                <label className="field">
                  <span>模型</span>
                  <select value={models.includes(model) ? model : ""} onChange={(event) => setModel(event.target.value)}>
                    <option value="">手动输入模型 ID</option>
                    {models.map((id) => <option key={id} value={id}>{id}</option>)}
                  </select>
                </label>
              )}
              {!models.includes(model) && (
                <label className="field">
                  <span>模型 ID</span>
                  <input required value={model} autoComplete="off" spellCheck={false}
                    onChange={(event) => setModel(event.target.value)} placeholder="例如 deepseek-chat" />
                </label>
              )}
            </>
          )}
        </fieldset>

        <div className="form-error" role="alert">{error}</div>
        <div className="modal-footer">
          <button type="button" className="ghost-btn" onClick={dismiss}>
            取消
          </button>
          <button type="submit" className="primary-btn" disabled={saving || discoveryStatus === "loading"}>
            {saving ? "保存中…" : "保存并应用"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
