import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../web/src/lib/api";

describe("chat Markdown tables", () => {
  it("renders a Chinese page index as a table between other blocks", () => {
    const html = renderMarkdown("### 页码目录\r\n| 页 | 内容 |\r\n|---|---|\r\n| 01 | 第一页 |\r\n| 02 | 第二页 |\r\n\r\n下一段");

    expect(html).toContain("<h4>页码目录</h4>");
    expect(html).toContain('<th scope="col">页</th><th scope="col">内容</th>');
    expect(html).toContain("<tbody><tr><td>01</td><td>第一页</td></tr><tr><td>02</td><td>第二页</td></tr></tbody>");
    expect(html).toContain("</table></div><p>下一段</p>");
    expect(html).not.toContain("|---|---|");
  });

  it("preserves inline formatting, escaped pipes, alignment, and HTML escaping", () => {
    const html = renderMarkdown("测试 | 结果\n:---: | ---:\n`A\\|B` | **<example> & 文本**\n| 缺一项 |");

    expect(html).toContain('<th scope="col" data-align="center">测试</th>');
    expect(html).toContain('<td data-align="center"><code>A|B</code></td>');
    expect(html).toContain('<td data-align="right"><strong>&lt;example&gt; &amp; 文本</strong></td>');
    expect(html).toContain('<td data-align="right"></td>');
  });

  it("keeps ordinary pipe text and table examples in code fences as text", () => {
    expect(renderMarkdown("第一项 | 第二项\n另一个段落")).toBe("<p>第一项 | 第二项</p><p>另一个段落</p>");
    expect(renderMarkdown("```md\n| A | B |\n|---|---|\n| 1 | 2 |\n```")).not.toContain("<table>");
  });

  it("retains the text of rows with more cells than the header", () => {
    const html = renderMarkdown("| A | B |\n|---|---|\n| 1 | 2 | 3 |");

    expect(html).toContain("</table></div><p>| 1 | 2 | 3 |</p>");
  });
});
