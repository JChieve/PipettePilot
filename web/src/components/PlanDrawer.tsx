import { type Ref, useEffect, useState } from "react";
import type { ExperimentPlan, PlanModule, PlanTable } from "../../../src/types/plan";
import { api } from "../lib/api";
import type { AppState, DeviceStatus, ExperimentPlanRecord } from "../lib/store";
import { OledPreviewTab } from "./OledPreviewTab";
import { useToast } from "./Toasts";

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function SopTableBlock({ table }: { table: PlanTable }) {
  return (
    <div className="sop-section">
      <table className="sop-table">
        <caption className="sop-sec-title">{table.title}</caption>
        <thead>
          <tr>
            {table.headers.map((h, i) => (
              <th key={i} scope="col">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rIdx) => (
            <tr key={rIdx}>
              {row.map((cell, cIdx) => (
                <td key={cIdx}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SopPageCard({
  plan,
  mod,
  pageIndex,
  totalPages,
  showRefs,
  deviceStatus,
  onToggleCheck,
}: {
  plan: ExperimentPlan;
  mod: PlanModule;
  pageIndex: number;
  totalPages: number;
  showRefs: boolean;
  deviceStatus: DeviceStatus | null;
  onToggleCheck: (moduleCode: string, seq: number, checked: boolean) => void;
}) {
  return (
    <article className="sop-page">
      <div className="sop-top-bar" />
      <div className="sop-page-inner">
        <header className="sop-page-head">
          <h2 className="sop-h1">
            <span className="sop-code">{mod.code}</span>
            <span>{mod.title}</span>
          </h2>
          {mod.summary && <p className="sop-summary">{mod.summary}</p>}
        </header>

        {mod.materials.length > 0 && (
          <div className="sop-section">
            <table className="sop-table sop-table-materials">
              <caption className="sop-sec-title">本页材料表</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: "26%" }}>材料</th>
                  <th scope="col">用途 / 数量</th>
                </tr>
              </thead>
              <tbody>
                {mod.materials.map((m, idx) => (
                  <tr key={idx}>
                    <td className="sop-bold">{m.item}</td>
                    <td>{m.usage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {mod.tables.map((t, idx) => (
          <SopTableBlock key={idx} table={t} />
        ))}

        {mod.checklist.length > 0 && (
          <div className="sop-section">
            <table className="sop-table sop-table-check">
              <caption className="sop-sec-title">操作表</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: "44px", textAlign: "center" }}>序号</th>
                  <th scope="col">操作</th>
                  <th scope="col" style={{ width: "54px", textAlign: "center" }}>完成</th>
                </tr>
              </thead>
              <tbody>
                {mod.checklist.map((c) => {
                  const isDeviceHere = Boolean(
                    deviceStatus?.online &&
                      deviceStatus.plan_id === plan.plan_id &&
                      deviceStatus.module_code === mod.code &&
                      deviceStatus.seq === c.seq,
                  );
                  const rowCls = [
                    c.checked ? "sop-row-done" : "",
                    isDeviceHere ? "sop-row-device" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  const doneTime = c.checked ? formatShortTime(c.completed_at) : "";
                  return (
                    <tr
                      key={c.seq}
                      className={rowCls}
                      onClick={() => onToggleCheck(mod.code, c.seq, !c.checked)}
                    >
                      <td style={{ textAlign: "center" }}>{c.seq}</td>
                      <td>
                        {c.action}
                        {isDeviceHere && <span className="sop-device-tag no-print">ESP32 当前</span>}
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <input
                          type="checkbox"
                          className="sop-checkbox"
                          aria-label={`${mod.title}，步骤 ${c.seq}：${c.action}`}
                          checked={Boolean(c.checked)}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => onToggleCheck(mod.code, c.seq, event.currentTarget.checked)}
                        />
                        {doneTime && <div className="sop-done-time">{doneTime}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(mod.special_cases || []).map((t, idx) => (
          <SopTableBlock key={idx} table={t} />
        ))}

        {showRefs && plan.references && plan.references.length > 0 && (
          <div className="sop-section">
            <table className="sop-table">
              <caption className="sop-sec-title">参考依据</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: "52px", textAlign: "center" }}>编号</th>
                  <th scope="col">来源与适用边界</th>
                </tr>
              </thead>
              <tbody>
                {plan.references.map((r, i) => (
                  <tr key={i}>
                    <td style={{ textAlign: "center" }}>{r.id}</td>
                    <td>{r.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {mod.notes.length > 0 && (
          <div className="sop-section">
            <table className="sop-table">
              <caption className="sop-sec-title">注意事项</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: "44px", textAlign: "center" }}>序号</th>
                  <th scope="col">短句提醒</th>
                </tr>
              </thead>
              <tbody>
                {mod.notes.map((n, idx) => (
                  <tr key={idx}>
                    <td style={{ textAlign: "center" }}>{idx + 1}</td>
                    <td>{n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <footer className="sop-page-footer">
          <span>
            {plan.subtitle ? `${plan.subtitle} ｜ ` : ""}
            {plan.date} ｜ 日期________ 操作者________ 批次________
          </span>
          <span>
            {pageIndex + 1} / {totalPages}
          </span>
        </footer>
      </div>
    </article>
  );
}

export function PlanDrawer({
  record,
  deviceStatus,
  tab,
  wide,
  onTab,
  onToggleWide,
  onClose,
  closeButtonRef,
}: {
  record: ExperimentPlanRecord;
  deviceStatus: DeviceStatus | null;
  tab: AppState["drawerTab"];
  wide: boolean;
  onTab: (t: AppState["drawerTab"]) => void;
  onToggleWide: () => void;
  onClose: () => void;
  closeButtonRef: Ref<HTMLButtonElement>;
}) {
  const toast = useToast();
  const [pageFilter, setPageFilter] = useState<string>("all");
  const [markdown, setMarkdown] = useState("");
  const [busy, setBusy] = useState(false);

  const plan = record.plan;
  const isApproved = record.status === "approved";

  useEffect(() => {
    setPageFilter("all");
  }, [plan.plan_id]);

  useEffect(() => {
    if (tab === "markdown") {
      api<{ markdown: string }>(`/api/plans/${encodeURIComponent(plan.plan_id)}/markdown`)
        .then((res) => setMarkdown(res.markdown))
        .catch(() => {});
    }
  }, [tab, plan.plan_id, record.updated_at]);

  const toggleCheck = async (moduleCode: string, seq: number, checked: boolean) => {
    try {
      await api(`/api/plans/${encodeURIComponent(plan.plan_id)}/check`, {
        module_code: moduleCode,
        seq,
        checked,
      });
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const approve = async () => {
    setBusy(true);
    try {
      await api(`/api/plans/${encodeURIComponent(plan.plan_id)}/approve`, { approved_by: "实验员" });
      toast("实验计划已人工审核确认", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const resetAllChecks = async () => {
    setBusy(true);
    try {
      await api(`/api/plans/${encodeURIComponent(plan.plan_id)}/reset-check`, {});
      toast("已清空全部勾选，可开始新一批次实验", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const pushToDevice = async () => {
    setBusy(true);
    try {
      await api("/api/device/push", { plan_id: plan.plan_id });
      toast(
        deviceStatus?.online
          ? `📲 已推送至 ESP32-C3 (${deviceStatus.ip})，几秒内自动刷新屏幕`
          : "📲 已设为 ESP32 待同步计划（设备联网后自动拉取）",
        "success",
      );
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const visibleModules =
    pageFilter === "all" ? plan.modules : plan.modules.filter((m) => m.code === pageFilter);

  return (
    <aside className={`drawer ${wide ? "drawer-wide" : ""}`} aria-label="实验计划手册">
      <header className="drawer-header no-print">
        <div className="drawer-title-wrap">
          <div className="drawer-title">{plan.title}</div>
          <div className="drawer-sub">
            <span className={`pill-dot ${isApproved ? "ok" : "warn"}`} />
            {isApproved ? "已审核确认" : "待人工核对"} · 共 {plan.modules.length} 页
            {deviceStatus?.online && (
              <span className="device-online-pill">
                · 🟢 ESP32 在线 ({deviceStatus.ip})
              </span>
            )}
          </div>
        </div>
        <div className="drawer-head-btns">
          <button className="icon-btn" onClick={onToggleWide} title={wide ? "恢复侧栏宽度" : "宽屏预览 A4"}>
            {wide ? "⤡" : "⤢"}
          </button>
          <button ref={closeButtonRef} className="icon-btn" onClick={onClose} title="收起面板" aria-label="收起面板">
            ✕
          </button>
        </div>
      </header>

      <div className="drawer-bar no-print">
        <div className="seg-tabs">
          {(
            [
              ["doc", "A4 手册"],
              ["oled", "0.96\" OLED"],
              ["markdown", "Markdown"],
              ["json", "JSON"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={`seg-tab ${tab === id ? "active" : ""}`} onClick={() => onTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="drawer-tools">
          {tab === "doc" && (
            <>
              <button className="ghost-btn" disabled={busy} onClick={resetAllChecks} title="清空全部勾选以开始新批次">
                ↺ 新批次
              </button>
              <button className="ghost-btn" onClick={() => window.print()}>
                🖨 打印
              </button>
            </>
          )}
          <a className="ghost-btn" href={`/api/plans/${encodeURIComponent(plan.plan_id)}/markdown?download=1`}>
            ⬇ .md
          </a>
        </div>
      </div>

      {tab === "doc" && plan.modules.length > 1 && (
        <div className="page-nav no-print">
          <button
            className={`page-pill ${pageFilter === "all" ? "active" : ""}`}
            onClick={() => setPageFilter("all")}
          >
            全部 ({plan.modules.length}页)
          </button>
          {plan.modules.map((m) => (
            <button
              key={m.code}
              className={`page-pill ${pageFilter === m.code ? "active" : ""}`}
              onClick={() => setPageFilter(m.code)}
              title={m.title}
            >
              {m.code} {m.title}
            </button>
          ))}
        </div>
      )}

      <div className="drawer-body sop-scroll">
        {tab === "doc" && (
          <div className="sop-booklet">
            {visibleModules.map((mod) => {
              const realIdx = plan.modules.findIndex((x) => x.code === mod.code);
              return (
                <SopPageCard
                  key={mod.code}
                  plan={plan}
                  mod={mod}
                  pageIndex={realIdx}
                  totalPages={plan.modules.length}
                  showRefs={realIdx === plan.modules.length - 1}
                  deviceStatus={deviceStatus}
                  onToggleCheck={toggleCheck}
                />
              );
            })}
          </div>
        )}

        {tab === "oled" && (
          <OledPreviewTab
            planId={plan.plan_id}
            updatedAt={record.updated_at}
            deviceStatus={deviceStatus}
            onPush={pushToDevice}
          />
        )}
        {tab === "markdown" && <pre className="code-block eln-block">{markdown || "加载中…"}</pre>}
        {tab === "json" && <pre className="code-block">{JSON.stringify(plan, null, 2)}</pre>}
      </div>

      <footer className="drawer-footer no-print">
        <button
          className={`primary-btn ${isApproved ? "approved" : ""}`}
          disabled={busy || isApproved || !record.validation.valid}
          onClick={approve}
        >
          {isApproved ? "✓ 已确认" : "✓ 确认计划"}
        </button>
        <button className="secondary-btn" disabled={busy} onClick={pushToDevice}>
          📲 推至 ESP32
        </button>
        <button className="secondary-btn" onClick={() => window.print()}>
          🖨 PDF
        </button>
      </footer>
    </aside>
  );
}
