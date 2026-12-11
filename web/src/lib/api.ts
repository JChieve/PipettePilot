export async function api<T = any>(url: string, body?: unknown, method?: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export function formatMMSS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function splitTableRow(line: string): string[] | null {
  const cells: string[] = [];
  let cell = "";
  let offset = 0;
  let lastSeparator = -1;

  for (const match of line.matchAll(/\\[\\|]|\|/g)) {
    const [token] = match;
    cell += line.slice(offset, match.index);
    offset = match.index + token.length;
    if (token === "|") {
      cells.push(cell.trim());
      cell = "";
      lastSeparator = match.index;
    } else {
      cell += token[1];
    }
  }

  if (lastSeparator === -1) return null;
  if (lastSeparator < line.length - 1) cells.push((cell + line.slice(offset)).trim());
  if (line.startsWith("|")) cells.shift();
  return cells.length ? cells : null;
}

function renderTable(lines: string[], start: number, inline: (text: string) => string) {
  const header = splitTableRow(lines[start]);
  if (!header) return null;
  const separators = splitTableRow(lines[start + 1] ?? "");
  if (separators?.length !== header.length || !separators.every((cell) => /^:?-+:?$/.test(cell))) return null;

  const alignments = separators.map((cell) => {
    if (!cell.endsWith(":")) return "";
    return cell.startsWith(":") ? ' data-align="center"' : ' data-align="right"';
  });
  const heading = header.map((cell, index) => `<th scope="col"${alignments[index]}>${inline(cell)}</th>`).join("");
  const rows: string[] = [];
  let nextLine = start + 2;
  while (nextLine < lines.length) {
    const line = lines[nextLine];
    if (!line || /^(?:#{1,6}\s|>|[-*+]\s|\d+\.\s|`{3,}|~{3,})/.test(line)) break;
    const cells = splitTableRow(line);
    // Keep extra cells visible as text instead of silently discarding them.
    if (!cells || cells.length > header.length) break;
    const markup = alignments.map((align, index) => `<td${align}>${inline(cells[index] ?? "")}</td>`).join("");
    rows.push(`<tr>${markup}</tr>`);
    nextLine++;
  }

  const html = `<div class="prose-table-scroll" role="region" aria-label="消息表格" tabindex="0"><table>` +
    `<thead><tr>${heading}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  return { html, nextLine };
}

/** 轻量安全 Markdown → HTML（支持标题、列表、引用、行内代码、加粗、表格） */
export function renderMarkdown(raw: string): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  const lines = raw.split(/\r?\n/).map((line) => line.trim());
  const out: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let codeFence = "";

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let index = 0; index < lines.length; index++) {
    const trimmed = lines[index];
    const fence = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const [, marker, rest] = fence;
      if (!codeFence) codeFence = marker;
      else if (!rest && marker[0] === codeFence[0] && marker.length >= codeFence.length) codeFence = "";
    }
    if (!trimmed) {
      closeList();
      continue;
    }
    if (trimmed.startsWith("### ")) {
      closeList();
      out.push(`<h4>${inline(trimmed.slice(4))}</h4>`);
    } else if (trimmed.startsWith("## ")) {
      closeList();
      out.push(`<h3>${inline(trimmed.slice(3))}</h3>`);
    } else if (trimmed.startsWith("> ")) {
      closeList();
      out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
    } else if (/^[-*]\s+/.test(trimmed)) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push(`<li>${inline(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
    } else if (/^\d+\.\s+/.test(trimmed)) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push(`<li>${inline(trimmed.replace(/^\d+\.\s+/, ""))}</li>`);
    } else {
      closeList();
      const table = !codeFence && !fence && trimmed.includes("|") ? renderTable(lines, index, inline) : null;
      if (table) {
        out.push(table.html);
        index = table.nextLine - 1;
      } else {
        out.push(`<p>${inline(trimmed)}</p>`);
      }
    }
  }
  closeList();
  return out.join("");
}
