import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTuiTranscriptExporter } from "../../../../src/host/transcript-export.js";
import type { TuiMessage } from "../../../../src/runtime/stream-events.js";
import {
  formatTuiSessionHtml,
  renderMarkdownToHtml,
} from "../../../../src/tui/transcript/export.js";

const METADATA = { sessionId: "session-1", title: "Demo", exportedAtMs: 0 };

function sampleMessages(): TuiMessage[] {
  return [
    { id: "u1", turnId: "t1", role: "user", content: "Please **fix** the parser" },
    {
      id: "a1",
      turnId: "t1",
      role: "assistant",
      content:
        "## Plan\n\n- first `step`\n- second step\n\n```ts\nconst x = 1 < 2;\n```",
      toolCalls: [{ name: "bash", status: "succeeded" }],
    },
  ];
}

describe("formatTuiSessionHtml", () => {
  it("produces one self-contained document with the session content", () => {
    const html = formatTuiSessionHtml(sampleMessages(), METADATA);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<style>");
    expect(html).toContain("<title>Demo</title>");
    expect(html).toContain("session-1");
    expect(html).toContain("<h2>Turn 1</h2>");
    expect(html).toContain("<strong>fix</strong>");
    expect(html).toContain("<h2>Plan</h2>");
    expect(html).toContain("<li>first <code>step</code></li>");
    expect(html).toContain('<pre><code class="language-ts">const x = 1 &lt; 2;</code></pre>');
    expect(html).toContain("<li><code>bash</code> succeeded</li>");
  });

  it("loads nothing external: no scripts, images, links, or src attributes", () => {
    const html = formatTuiSessionHtml(sampleMessages(), METADATA);
    expect(/<(script|img|link)\b/.test(html)).toBe(false);
    expect(html).not.toContain("src=");
    expect(html).not.toContain("@import");
  });

  it("emits no empty Assistant block for tool-carrier messages", () => {
    const html = formatTuiSessionHtml(
      [
        { id: "u1", turnId: "t1", role: "user", content: "go" },
        {
          id: "a1",
          turnId: "t1",
          role: "assistant",
          toolCalls: [{ name: "bash", status: "succeeded" }],
        },
        { id: "a2", turnId: "t1", role: "assistant", content: "done" },
      ],
      METADATA,
    );
    expect(html.match(/message assistant/g)).toHaveLength(1);
    expect(html).toContain("<li><code>bash</code> succeeded</li>");
    expect(html).toContain("<p>done</p>");
  });

  it("demotes raw HTML in message content to visible text", () => {
    const html = formatTuiSessionHtml(
      [
        { id: "u1", turnId: "t1", role: "user", content: "look" },
        {
          id: "a1",
          turnId: "t1",
          role: "assistant",
          content: "run <script>alert(1)</script> now",
        },
      ],
      METADATA,
    );
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script");
  });
});

describe("renderMarkdownToHtml", () => {
  it("renders paragraphs with inline formatting", () => {
    expect(renderMarkdownToHtml("a **bold** and *calm* `code`")).toBe(
      "<p>a <strong>bold</strong> and <em>calm</em> <code>code</code></p>",
    );
  });

  it("never formats inside code spans", () => {
    expect(renderMarkdownToHtml("`*x*` and *y*")).toBe(
      "<p><code>*x*</code> and <em>y</em></p>",
    );
  });

  it("escapes fenced code and labels its language", () => {
    expect(renderMarkdownToHtml('```js\nlet a = "<b>";\n```')).toBe(
      '<pre><code class="language-js">let a = &quot;&lt;b&gt;&quot;;</code></pre>',
    );
  });

  it("keeps only safe link targets and demotes images to alt text", () => {
    const html = renderMarkdownToHtml(
      "[ok](https://example.com) [bad](javascript:alert) ![diagram](https://example.com/d.png)",
    );
    expect(html).toContain('<a href="https://example.com"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("diagram");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("d.png");
  });

  it("renders headings, lists, and blockquotes", () => {
    const html = renderMarkdownToHtml("### Head\n\n1. one\n2. two\n\n> quoted");
    expect(html).toContain("<h3>Head</h3>");
    expect(html).toContain("<ol><li>one</li><li>two</li></ol>");
    expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
  });
});

describe("createTuiTranscriptExporter with html", () => {
  it("writes the html payload under a .html default name", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mcode-export-"));
    try {
      const exporter = createTuiTranscriptExporter(dir);
      const file = await exporter({
        sessionId: "s1",
        markdown: "# md",
        html: "<!doctype html>",
        exportedAtMs: 0,
      });
      expect(file.endsWith(".html")).toBe(true);
      expect(await readFile(file, "utf8")).toBe("<!doctype html>");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the markdown default when no html payload is given", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mcode-export-"));
    try {
      const exporter = createTuiTranscriptExporter(dir);
      const file = await exporter({
        sessionId: "s1",
        markdown: "# md",
        exportedAtMs: 0,
      });
      expect(file.endsWith(".md")).toBe(true);
      expect(await readFile(file, "utf8")).toBe("# md");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("honors an explicit .html path and adds .html when the path has none", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mcode-export-"));
    try {
      const exporter = createTuiTranscriptExporter(dir);
      const named = await exporter({
        sessionId: "s1",
        markdown: "# md",
        html: "<!doctype html>",
        exportedAtMs: 0,
        outputPath: "out/session.html",
        workspaceDirectory: dir,
      });
      expect(named).toBe(path.join(dir, "out", "session.html"));
      const bare = await exporter({
        sessionId: "s1",
        markdown: "# md",
        html: "<!doctype html>",
        exportedAtMs: 0,
        outputPath: "plain",
        workspaceDirectory: dir,
      });
      expect(bare).toBe(path.join(dir, "plain.html"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
