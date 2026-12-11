import type {
  ConversationSession,
  ExperimentPlanRecord,
  StoredChatMessage,
  StoredToolCall,
} from "../../../src/types/plan";
import type { AgentRuntimeInfo } from "../../../src/types/agent-config";

export type { ConversationSession, ExperimentPlanRecord, StoredChatMessage, StoredToolCall };

export type AgentInfo = AgentRuntimeInfo;

export interface ChatMsg {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: StoredToolCall[];
  streaming: boolean;
  planId?: string;
  planTitle?: string;
  planPages?: number;
}

export interface DeviceStatus {
  online: boolean;
  device_id: string | null;
  ip: string | null;
  rssi: number | null;
  plan_id: string | null;
  current_index: number | null;
  module_code: string | null;
  seq: number | null;
  last_seen: string | null;
  target_plan_id: string | null;
  push_seq: number;
}

export interface AppState {
  connected: boolean;
  agent: AgentInfo | null;
  sessions: ConversationSession[];
  activeSessionId: string | null;
  plans: ExperimentPlanRecord[];
  activePlan: ExperimentPlanRecord | null;
  deviceStatus: DeviceStatus | null;
  messages: ChatMsg[];
  drawerOpen: boolean;
  drawerWide: boolean;
  drawerTab: "doc" | "oled" | "markdown" | "json";
}

export const initialState: AppState = {
  connected: false,
  agent: null,
  sessions: [],
  activeSessionId: null,
  plans: [],
  activePlan: null,
  deviceStatus: null,
  messages: [],
  drawerOpen: false,
  drawerWide: false,
  drawerTab: "doc",
};

export function toChatMessages(stored: StoredChatMessage[]): ChatMsg[] {
  return stored.map((m) => ({
    id: m.id,
    role: m.role,
    text: m.text,
    tools: m.tools || [],
    streaming: false,
    planId: m.plan_id,
    planTitle: m.plan_title,
    planPages: m.plan_pages,
  }));
}

export type Action =
  | { type: "ws"; connected: boolean }
  | { type: "init"; payload: any }
  | { type: "agent"; agent: AgentInfo }
  | { type: "sessions"; sessions: ConversationSession[]; activeSessionId?: string | null }
  | { type: "selectSession"; session: ConversationSession; activePlan: ExperimentPlanRecord | null }
  | { type: "plans"; activePlan: ExperimentPlanRecord | null; plans: ExperimentPlanRecord[]; openDrawer?: boolean }
  | { type: "deviceStatus"; deviceStatus: DeviceStatus }
  | { type: "setDrawer"; open: boolean; tab?: AppState["drawerTab"]; wide?: boolean }
  | { type: "userMsg"; text: string }
  | { type: "agentStart" }
  | { type: "delta"; delta: string }
  | { type: "toolStart"; id: string; name: string; args: unknown }
  | { type: "toolEnd"; id: string; isError: boolean; result: unknown }
  | { type: "agentEnd" }
  | { type: "syncAfterChat"; session: ConversationSession; sessions: ConversationSession[]; activePlan: ExperimentPlanRecord | null; plans: ExperimentPlanRecord[] }
  | { type: "assistantError"; text: string }
  | { type: "newChat"; session: ConversationSession; sessions: ConversationSession[] };

let seq = 0;
const uid = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

function updateStreaming(state: AppState, fn: (m: ChatMsg) => ChatMsg): AppState {
  const msgs = [...state.messages];
  let idx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "assistant" && msgs[i].streaming) {
      idx = i;
      break;
    }
  }
  if (idx < 0) {
    msgs.push({ id: uid(), role: "assistant", text: "", tools: [], streaming: true });
    idx = msgs.length - 1;
  }
  msgs[idx] = fn(msgs[idx]);
  return { ...state, messages: msgs };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "ws":
      return { ...state, connected: action.connected };
    case "init": {
      const activeSession = action.payload.activeSession as ConversationSession | null;
      return {
        ...state,
        agent: action.payload.agent,
        sessions: action.payload.sessions || [],
        activeSessionId: activeSession?.id || null,
        messages: activeSession ? toChatMessages(activeSession.messages) : [],
        activePlan: action.payload.activePlan || null,
        plans: action.payload.plans || [],
        deviceStatus: action.payload.deviceStatus || null,
      };
    }
    case "deviceStatus":
      return { ...state, deviceStatus: action.deviceStatus };
    case "agent":
      return { ...state, agent: action.agent };
    case "sessions":
      return {
        ...state,
        sessions: action.sessions,
        activeSessionId: action.activeSessionId !== undefined ? action.activeSessionId : state.activeSessionId,
      };
    case "selectSession":
      return {
        ...state,
        activeSessionId: action.session.id,
        messages: toChatMessages(action.session.messages),
        activePlan: action.activePlan ?? state.activePlan,
        drawerOpen: Boolean(action.activePlan),
      };
    case "plans": {
      const next: AppState = {
        ...state,
        activePlan: action.activePlan,
        plans: action.plans.length > 0 || !action.activePlan ? action.plans : state.plans,
        drawerOpen: action.openDrawer !== undefined ? action.openDrawer : state.drawerOpen,
      };
      if (action.activePlan && state.messages.some((m) => m.role === "assistant" && m.streaming)) {
        return updateStreaming(next, (m) => ({
          ...m,
          planId: action.activePlan!.plan.plan_id,
          planTitle: action.activePlan!.plan.title,
          planPages: action.activePlan!.plan.modules.length,
        }));
      }
      return next;
    }
    case "setDrawer":
      return {
        ...state,
        drawerOpen: action.open,
        drawerTab: action.tab ?? state.drawerTab,
        drawerWide: action.wide ?? state.drawerWide,
      };
    case "userMsg":
      return {
        ...state,
        messages: [...state.messages, { id: uid(), role: "user", text: action.text, tools: [], streaming: false }],
      };
    case "agentStart":
      return updateStreaming(state, (m) => m);
    case "delta":
      return updateStreaming(state, (m) => ({ ...m, text: m.text + action.delta }));
    case "toolStart":
      return updateStreaming(state, (m) => ({
        ...m,
        tools: [...m.tools, { id: action.id, name: action.name, args: action.args, status: "running" }],
      }));
    case "toolEnd":
      return updateStreaming(state, (m) => ({
        ...m,
        text: m.text && !m.text.endsWith("\n") ? `${m.text}\n\n` : m.text,
        tools: m.tools.map((t) =>
          t.id === action.id ? { ...t, status: action.isError ? "error" : "done", result: action.result } : t,
        ),
      }));
    case "agentEnd":
      return {
        ...state,
        messages: state.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
      };
    case "syncAfterChat":
      return {
        ...state,
        activeSessionId: action.session.id,
        sessions: action.sessions,
        messages: toChatMessages(action.session.messages),
        activePlan: action.activePlan ?? state.activePlan,
        plans: action.plans,
      };
    case "assistantError":
      return {
        ...state,
        messages: [
          ...state.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
          { id: uid(), role: "assistant", text: `> ⚠️ 请求失败：${action.text}`, tools: [], streaming: false },
        ],
      };
    case "newChat":
      return {
        ...state,
        activeSessionId: action.session.id,
        sessions: action.sessions,
        messages: [],
        drawerOpen: false,
      };
    default:
      return state;
  }
}
