import { type Dispatch, useEffect } from "react";
import type { Action } from "./store";

export function usePipetteSocket(dispatch: Dispatch<Action>): void {
  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${location.host}/ws`);
      ws.onopen = () => dispatch({ type: "ws", connected: true });
      ws.onclose = () => {
        dispatch({ type: "ws", connected: false });
        if (!disposed) retry = setTimeout(connect, 2000);
      };
      ws.onmessage = (evt) => {
        const { type, payload } = JSON.parse(evt.data);
        switch (type) {
          case "init":
            dispatch({ type: "init", payload });
            break;
          case "agent_config":
            dispatch({ type: "agent", agent: payload });
            break;
          case "agent_start":
            dispatch({ type: "agentStart" });
            break;
          case "agent_text_delta":
            dispatch({ type: "delta", delta: payload.delta });
            break;
          case "agent_tool_start":
            dispatch({ type: "toolStart", id: payload.toolCallId, name: payload.toolName, args: payload.args });
            break;
          case "agent_tool_end":
            dispatch({ type: "toolEnd", id: payload.toolCallId, isError: payload.isError, result: payload.result });
            break;
          case "agent_end":
            dispatch({ type: "agentEnd" });
            break;
          case "sessions_updated":
            dispatch({
              type: "sessions",
              sessions: payload.sessions || [],
              activeSessionId: payload.activeSessionId,
            });
            break;
          case "plan_updated":
            dispatch({
              type: "plans",
              activePlan: payload.activePlan ?? payload,
              plans: payload.plans ?? [],
            });
            break;
          case "device_status":
            dispatch({ type: "deviceStatus", deviceStatus: payload });
            break;
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }, [dispatch]);
}
