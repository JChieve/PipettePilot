import "dotenv/config";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { PipettePilotAgent } from "./agent/pipette-agent.js";
import { SessionStore } from "./store/session-store.js";
import { renderExperimentPlanMarkdown } from "./types/plan.js";

async function main() {
  const store = new SessionStore();
  const agent = new PipettePilotAgent(store);
  const info = agent.getRuntimeInfo();

  console.log("==========================================================");
  console.log(" 🧪 PipettePilot CLI · 生物湿实验 SOP 规划 Agent");
  console.log(` 模式: ${info.effectiveMode === "mock" ? "离线引擎 (Mock)" : `${info.model} (${info.baseUrl})`}`);
  console.log(" 指令: /plan 打印当前计划 Markdown | /approve 审核确认 | /reset 新对话 | /exit 退出");
  console.log("==========================================================\n");

  agent.subscribe((evt) => {
    if (evt.type === "tool_execution_start") {
      console.log(`\n🔧 [工具] ${evt.toolName}`);
    } else if (evt.type === "tool_execution_end") {
      console.log(evt.isError ? `❌ ${evt.toolName} 失败` : `✓ ${evt.toolName} 完成`);
    } else if (evt.type === "message_update" && evt.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(evt.assistantMessageEvent.delta);
    }
  });

  const rl = readline.createInterface({ input, output });
  try {
    while (true) {
      const line = (await rl.question("\n你 > ")).trim();
      if (!line) continue;
      if (line === "/exit" || line === "/quit") break;

      if (line === "/reset") {
        store.createSession("CLI 新对话");
        agent.reset();
        console.log("已新建对话。");
        continue;
      }

      if (line === "/plan") {
        const active = store.getActivePlan();
        if (!active) console.log("暂无实验计划。");
        else console.log("\n" + renderExperimentPlanMarkdown(active.plan));
        continue;
      }

      if (line === "/approve") {
        const active = store.getActivePlan();
        if (!active) console.log("暂无实验计划。");
        else {
          const ok = store.approvePlan(active.plan.plan_id, "CLI实验员");
          console.log(`✅ 计划「${ok.plan.title}」已确认。`);
        }
        continue;
      }

      process.stdout.write("\nPipettePilot > ");
      await agent.chat(line);
      console.log("");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
