import type { ApiFormat } from "../types/agent-config.js";

export function inferApiFormat(baseUrl: string): ApiFormat {
  try {
    const url = new URL(baseUrl);
    if (url.hostname === "api.anthropic.com" || /\/anthropic(?:\/v\d+)?\/?$/i.test(url.pathname)) {
      return "anthropic";
    }
  } catch {
    // Older settings can contain an invalid URL. Validate it when it is edited or used for discovery.
  }
  return "openai";
}

export function isLoopbackHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname.toLowerCase());
}

export function normalizeApiBaseUrl(raw: string, format: ApiFormat): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("请输入完整的 API Base URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("API Base URL 必须是 HTTP(S) 地址，且不能包含凭据、查询参数或片段");
  }
  const endpoint = url.href.replace(/\/+$/, "");
  return format === "anthropic" ? endpoint.replace(/\/v1$/i, "") : endpoint;
}

export function isMiniMaxHost(hostname: string): boolean {
  return /^(?:api(?:-bj)?\.minimaxi\.com|api\.minimax\.(?:io|chat))$/i.test(hostname);
}

export function normalizeModelIds(models: readonly unknown[]): string[] {
  return [...new Set(models.flatMap((id) => typeof id === "string" && id.trim() ? [id.trim()] : []))];
}

const unsupportedStatus = [404, 405, 501];

export async function discoverModels(baseUrl: string, apiFormat: ApiFormat, apiKey: string): Promise<string[]> {
  const base = new URL(baseUrl);
  if (base.protocol !== "https:" && !isLoopbackHost(base.hostname)) {
    throw new Error("远程 API 的模型列表需要通过 HTTPS 获取；本机服务可使用 HTTP");
  }

  const signal = AbortSignal.timeout(12_000);
  const request = (url: URL, format: ApiFormat) => fetch(url, {
    signal,
    redirect: "error",
    headers: format === "anthropic"
      ? { Accept: "application/json", "anthropic-version": "2023-06-01", ...(apiKey ? { "x-api-key": apiKey } : {}) }
      : { Accept: "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
  });
  const modelIds = new Set<string>();
  const cursors = new Set<string>();
  let format = apiFormat;
  let url = new URL(`${baseUrl}/${format === "anthropic" ? "v1/" : ""}models`);

  try {
    let response = await request(url, format);
    if (format === "anthropic" && isMiniMaxHost(base.hostname) && unsupportedStatus.includes(response.status)) {
      await response.body?.cancel();
      url = new URL("/v1/models", base);
      format = "openai";
      response = await request(url, format);
    }

    for (;;) {
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) throw new Error("API 拒绝访问，请检查密钥和模型列表权限");
        if (unsupportedStatus.includes(response.status)) throw new Error("该接口未提供模型列表，可以手动输入模型 ID");
        throw new Error(`获取模型失败（HTTP ${response.status}）`);
      }

      const page: { data?: Array<{ id?: unknown }>; has_more?: boolean; last_id?: string } | null =
        await response.json().catch(() => null);
      if (!Array.isArray(page?.data)) throw new Error("该接口未返回模型列表，可以手动输入模型 ID");
      normalizeModelIds(page.data.map((item) => item?.id)).forEach((id) => modelIds.add(id));

      if (format !== "anthropic" || !page.has_more) break;
      const cursor = page.last_id;
      if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) {
        throw new Error("模型列表分页异常，请重试");
      }
      cursors.add(cursor);
      url.searchParams.set("after_id", cursor);
      response = await request(url, format);
    }
  } catch (error) {
    if (signal.aborted) throw new Error("获取模型超时，请重试");
    if (error instanceof TypeError) throw new Error("无法连接模型列表接口，请检查 API Base URL 和网络");
    throw error;
  }

  return [...modelIds].sort((a, b) => a.localeCompare(b));
}
