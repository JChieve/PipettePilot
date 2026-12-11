import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPipettePilotApp, type AppInstance } from "../src/server.js";

async function listen(server: http.Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe("model settings", () => {
  let app: AppInstance | undefined;
  let service: http.Server | undefined;
  let directory: string | undefined;
  const tempRoot = fs.realpathSync(os.tmpdir());

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (service) {
      const server = service;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      service = undefined;
    }
    if (directory && path.dirname(directory) === tempRoot && path.basename(directory).startsWith("pipette-models-")) {
      fs.rmSync(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it("discovers models, applies the chat selection, and restores it after restart", async () => {
    directory = fs.mkdtempSync(path.join(tempRoot, "pipette-models-"));
    const requests: Array<{ url: string; key?: string; model?: string }> = [];
    service = http.createServer(async (req, res) => {
      const url = req.url ?? "";
      const key = req.headers.authorization;
      if (url.endsWith("/chat/completions")) {
        let body = "";
        for await (const chunk of req) body += chunk;
        const { model } = JSON.parse(body);
        requests.push({ url, key, model });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const chunk = { id: "test", object: "chat.completion.chunk", model, created: 0 };
        res.end(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { content: "pong" }, finish_reason: null }] })}\n\n` +
          `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      requests.push({ url, key });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "beta" }, { id: "alpha" }, { id: "beta" }] }));
    });
    const provider = await listen(service);
    const baseUrl = `${provider}/v1`;
    app = createPipettePilotApp({ dataDir: directory });
    let appUrl = await listen(app.server);
    const post = (suffix: string, body: object) => fetch(`${appUrl}/api/${suffix}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });

    const lookup = await post("config/agent/models", { baseUrl, apiKey: "Bearer demo-key" });
    expect(await lookup.json()).toEqual({ ok: true, models: ["alpha", "beta"] });
    expect(app.store.loadAgentConfig()).toBeNull();
    const save = await post("config/agent", { mode: "llm", baseUrl, apiKey: "demo-key", model: "alpha", models: ["alpha", "beta"] });
    expect(await save.json()).toMatchObject({ agent: { modelId: "alpha", hasApiKey: true } });

    await post("config/agent/models", { baseUrl: `${baseUrl}/` });
    await post("config/agent/models", { baseUrl: `${provider}/other` });
    expect(requests).toEqual([
      { url: "/v1/models", key: "Bearer demo-key" },
      { url: "/v1/models", key: "Bearer demo-key" },
      { url: "/other/models", key: undefined },
    ]);

    const switchModel = (model: string) => post("config/agent/model", { baseUrl, apiFormat: "openai", model });
    expect((await switchModel("unknown")).status).toBe(400);
    const selection = await switchModel("beta");
    expect(await selection.json()).toMatchObject({ agent: { modelId: "beta", models: ["alpha", "beta"] } });
    const chat = await post("chat", { message: "ping" });
    expect(await chat.json()).toMatchObject({ ok: true, reply: "pong" });
    expect(requests.at(-1)).toEqual({ url: "/v1/chat/completions", key: "Bearer demo-key", model: "beta" });

    await app.close();
    app = createPipettePilotApp({ dataDir: directory });
    appUrl = await listen(app.server);
    const status = await (await fetch(`${appUrl}/api/status`)).json();
    expect(status.agent).toMatchObject({ modelId: "beta", models: ["alpha", "beta"], hasApiKey: true });
    expect(status.agent).not.toHaveProperty("apiKey");
  });

  it("paginates an Anthropic list with the correct authentication headers", async () => {
    directory = fs.mkdtempSync(path.join(tempRoot, "pipette-models-"));
    const requests: Array<{ url?: string; key?: string | string[]; version?: string | string[] }> = [];
    service = http.createServer((req, res) => {
      requests.push({ url: req.url, key: req.headers["x-api-key"], version: req.headers["anthropic-version"] });
      const second = req.url?.includes("after_id=");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: second ? "second" : "first" }], last_id: "first", has_more: !second }));
    });
    const provider = await listen(service);
    app = createPipettePilotApp({ dataDir: directory, agentMode: "mock" });
    const appUrl = await listen(app.server);
    const response = await fetch(`${appUrl}/api/config/agent/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: `${provider}/anthropic/v1`, apiFormat: "anthropic", apiKey: "local-key" }),
    });
    expect(await response.json()).toEqual({ ok: true, models: ["first", "second"] });
    expect(requests).toEqual([
      { url: "/anthropic/v1/models", key: "local-key", version: "2023-06-01" },
      { url: "/anthropic/v1/models?after_id=first", key: "local-key", version: "2023-06-01" },
    ]);
  });
});
