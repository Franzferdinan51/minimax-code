import { simplifyAssistantContentForTerminal } from '../../application/assistant-content.js';
import { sanitizeTerminalText } from '../rendering/terminal-text.js';
import type { TranscriptCell } from './model.js';
import type { TranscriptProjectionSource } from './projection-window.js';
import { redactTuiSensitiveText } from '../../user-facing-failure.js';
import type { TuiMessage, TuiToolCall } from '../../runtime/stream-events.js';

export interface TuiTranscriptExportMetadata {
  readonly sessionId?: string;
  readonly title?: string;
  readonly exportedAtMs?: number;
}

export interface TuiSessionMarkdownExportMetadata {
  readonly sessionId: string;
  readonly title?: string;
  readonly exportedAtMs: number;
}

export function formatTuiTranscriptMarkdown(
  source: TranscriptProjectionSource,
  metadata: TuiTranscriptExportMetadata = {},
): string {
  const cells = Array.from({ length: source.length }, (_, index) => source.cellAt(index)).filter(
    (cell): cell is TranscriptCell => Boolean(cell && !cell.ephemeral),
  );
  const messages = cells.filter((cell) => cell.kind === 'user' || cell.kind === 'assistant');
  const title = cleanMarkdownText(
    redactTuiCredentials(metadata.title?.trim() || 'MCode Transcript'),
  );
  const lines = [`# ${title}`, ''];
  if (metadata.sessionId) {
    lines.push(`Session: ${cleanInline(redactTuiCredentials(metadata.sessionId))}`, '');
  }
  if (metadata.exportedAtMs !== undefined) {
    lines.push(`Exported: ${new Date(metadata.exportedAtMs).toISOString()}`, '');
  }
  for (const cell of messages) {
    const content = exportCellContent(cell);
    if (!content) continue;
    lines.push(cell.kind === 'user' ? '## You' : '## Assistant', '', content, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Render the durable Runtime Session history as a compact, human-readable
 * Markdown transcript. Unlike the TranscriptStore exporter above, this
 * formatter intentionally keeps only user-facing content and short activity
 * summaries so internal protocol payloads do not become part of a shared file.
 */
export function formatTuiSessionMarkdown(
  messages: readonly TuiMessage[],
  metadata: TuiSessionMarkdownExportMetadata,
): string {
  const visibleMessages = messages.filter(isUserFacingSessionMessage);
  const turns = groupSessionMessages(visibleMessages);
  const title = cleanMarkdownText(
    redactTuiCredentials(metadata.title?.trim() || 'MCode Session Export'),
  );
  const lines = [
    '---',
    'schema_version: 1',
    `session_id: ${yamlScalar(redactTuiCredentials(metadata.sessionId))}`,
    `title: ${yamlScalar(title)}`,
    `exported_at: ${new Date(metadata.exportedAtMs).toISOString()}`,
    '---',
    '',
    `# ${title}`,
    '',
    '## Overview',
    '',
    `- Turns: ${String(turns.length)}`,
    `- Messages: ${String(visibleMessages.length)}`,
    '',
    '---',
    '',
  ];

  turns.forEach((turn, index) => {
    lines.push(`## Turn ${String(index + 1)}`, '');
    for (const message of turn) {
      const content = exportSessionMessageContent(message);
      if (message.role === 'user') {
        lines.push('### User', '');
        if (content) lines.push(content, '');
        continue;
      }
      if (message.role === 'assistant') {
        if (content) lines.push('### Assistant', '', content, '');
      }

      const activity = formatSessionActivity(message);
      if (activity.length > 0) lines.push('### Activity', '', ...activity, '');
    }
  });

  return `${lines.join('\n').trimEnd()}\n`;
}

export function latestAssistantReply(source: TranscriptProjectionSource): string | undefined {
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const cell = source.cellAt(index);
    if (!cell || cell.ephemeral || cell.kind !== 'assistant') continue;
    const content = exportCellContent(cell);
    if (content) return content;
  }
  return undefined;
}

function exportCellContent(cell: TranscriptCell): string {
  const visible =
    cell.kind === 'assistant' ? simplifyAssistantContentForTerminal(cell.content) : cell.content;
  const attachmentLines = (cell.attachments ?? []).map((attachment) => {
    const kind = attachment.type === 'image' ? 'Image' : 'File';
    const name = cleanInline(redactTuiCredentials(attachment.fileName)) || 'attachment';
    const mime = cleanInline(attachment.mimeType) || 'application/octet-stream';
    const size =
      attachment.sizeBytes === undefined ? '' : `, ${formatAttachmentBytes(attachment.sizeBytes)}`;
    return `- ${kind}: ${name} (${mime}${size})`;
  });
  return [attachmentLines.join('\n'), redactTuiCredentials(sanitizeTerminalText(visible))]
    .filter((value) => value.trim())
    .join('\n\n')
    .trim();
}

function formatAttachmentBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${String(sizeBytes)} B`;
  if (sizeBytes < 1024 * 1024) return `${formatAttachmentUnit(sizeBytes / 1024)} KB`;
  if (sizeBytes < 1024 * 1024 * 1024) {
    return `${formatAttachmentUnit(sizeBytes / (1024 * 1024))} MB`;
  }
  return `${formatAttachmentUnit(sizeBytes / (1024 * 1024 * 1024))} GB`;
}

function formatAttachmentUnit(value: number): string {
  return value >= 10 || Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
}

function cleanMarkdownText(value: string): string {
  return cleanInline(value).replace(/^#+\s*/u, '');
}

function cleanInline(value: string): string {
  return sanitizeTerminalText(value).replace(/\s+/gu, ' ').trim();
}

export function redactTuiCredentials(value: string): string {
  return redactTuiSensitiveText(value);
}

function isUserFacingSessionMessage(message: TuiMessage): boolean {
  return message.role === 'user' || message.role === 'assistant';
}

function groupSessionMessages(messages: readonly TuiMessage[]): TuiMessage[][] {
  const turns: TuiMessage[][] = [];
  let current: TuiMessage[] | undefined;
  let currentTurnId: string | undefined;
  let currentHasUser = false;

  for (const message of messages) {
    const turnId = message.turnId?.trim();
    const startsTurn =
      !current ||
      (turnId !== undefined && currentTurnId !== undefined && turnId !== currentTurnId) ||
      (turnId === undefined && message.role === 'user' && currentHasUser);
    if (startsTurn) {
      current = [];
      turns.push(current);
      currentTurnId = turnId;
      currentHasUser = false;
    }
    if (!current) continue;
    current.push(message);
    currentHasUser ||= message.role === 'user';
  }
  return turns;
}

function exportSessionMessageContent(message: TuiMessage): string {
  const parts = message.parts
    ?.filter(
      (part): part is Extract<NonNullable<TuiMessage['parts']>[number], { type: 'text' }> =>
        part.type === 'text',
    )
    .map((part) => part.content)
    .filter((content) => content.trim());
  const content = parts?.length ? parts.join('\n\n') : (message.content ?? '');
  const visible =
    message.role === 'assistant' ? simplifyAssistantContentForTerminal(content) : content;
  const attachmentLines = (message.attachments ?? []).map((attachment) => {
    const kind = attachment.type === 'image' ? 'Image' : 'File';
    const name = cleanInline(redactTuiCredentials(attachment.fileName)) || 'attachment';
    const mime = cleanInline(attachment.mimeType) || 'application/octet-stream';
    const size =
      attachment.sizeBytes === undefined ? '' : `, ${formatAttachmentBytes(attachment.sizeBytes)}`;
    return `- ${kind}: ${name} (${mime}${size})`;
  });
  return [attachmentLines.join('\n'), redactTuiCredentials(sanitizeTerminalText(visible)).trim()]
    .filter((value) => value.trim())
    .join('\n\n')
    .trim();
}

function formatSessionActivity(message: TuiMessage): string[] {
  const activity: string[] = [];
  for (const toolCall of sessionToolCalls(message)) {
    const name = cleanInline(redactTuiCredentials(toolCall.name)) || 'tool';
    const status = formatToolStatus(toolCall);
    activity.push(`- \`${name}\` ${status}`);
  }
  if (message.error?.trim()) {
    activity.push(`- Error: ${redactTuiCredentials(sanitizeTerminalText(message.error)).trim()}`);
  }
  if (message.kind === 'compaction_start') activity.push('- Context compaction started');
  if (message.kind === 'compaction') activity.push('- Context compacted');
  if (message.kind === 'compaction_failed') activity.push('- Context compaction failed');
  if (message.finishReason === 'error') activity.push('- Response failed');
  if (message.finishReason === 'aborted' || message.finishReason === 'cancelled') {
    activity.push('- Response cancelled');
  }
  return activity;
}

function sessionToolCalls(message: TuiMessage): readonly TuiToolCall[] {
  if (message.toolCalls?.length) return message.toolCalls;
  return (
    message.parts
      ?.filter(
        (part): part is Extract<NonNullable<TuiMessage['parts']>[number], { type: 'tool' }> =>
          part.type === 'tool',
      )
      .map((part) => part.toolCall) ?? []
  );
}

function formatToolStatus(toolCall: TuiToolCall): string {
  if (toolCall.error) return 'failed';
  const status = String(toolCall.status ?? '').toLocaleLowerCase();
  if (status === '3' || status.includes('fail') || status.includes('error')) {
    return 'failed';
  }
  if (status.includes('cancel')) return 'cancelled';
  if (
    status === '1' ||
    status.includes('run') ||
    status.includes('pend') ||
    status.includes('progress')
  ) {
    return 'in progress';
  }
  return 'succeeded';
}

function yamlScalar(value: string): string {
  return JSON.stringify(value);
}
/**
 * Render the durable Runtime Session history as a single self-contained
 * HTML document (local fork port of grok-local's HTML session export):
 * inline CSS only, no scripts, and no external references the document
 * would load. Transcript text is HTML-escaped and message Markdown goes
 * through the safe subset renderer below, so raw HTML inside a message is
 * demoted to visible text instead of becoming markup in a shared file.
 */
export function formatTuiSessionHtml(
  messages: readonly TuiMessage[],
  metadata: TuiSessionMarkdownExportMetadata,
): string {
  const visibleMessages = messages.filter(isUserFacingSessionMessage);
  const turns = groupSessionMessages(visibleMessages);
  const title = cleanMarkdownText(
    redactTuiCredentials(metadata.title?.trim() || 'MCode Session Export'),
  );
  const body: string[] = [];
  body.push(`<h1>${escapeHtml(title)}</h1>`);
  body.push('<dl class="meta">');
  body.push(
    `<dt>Session</dt><dd>${escapeHtml(redactTuiCredentials(metadata.sessionId))}</dd>`,
  );
  body.push(
    `<dt>Exported</dt><dd>${escapeHtml(new Date(metadata.exportedAtMs).toISOString())}</dd>`,
  );
  body.push(`<dt>Turns</dt><dd>${String(turns.length)}</dd>`);
  body.push(`<dt>Messages</dt><dd>${String(visibleMessages.length)}</dd>`);
  body.push('</dl>');
  turns.forEach((turn, index) => {
    body.push('<section class="turn">');
    body.push(`<h2>Turn ${String(index + 1)}</h2>`);
    for (const message of turn) {
      const content = exportSessionMessageContent(message);
      if (message.role === 'user') {
        body.push('<div class="message user"><h3>User</h3>');
        if (content) body.push(renderMarkdownToHtml(content));
        body.push('</div>');
        continue;
      }
      if (message.role === 'assistant') {
        body.push('<div class="message assistant"><h3>Assistant</h3>');
        if (content) body.push(renderMarkdownToHtml(content));
        body.push('</div>');
      }
      const activity = formatSessionActivity(message);
      if (activity.length > 0) {
        body.push('<div class="activity"><h3>Activity</h3><ul>');
        for (const line of activity) {
          body.push(`<li>${renderInlineMarkdown(line.replace(/^-\s+/, ''))}</li>`);
        }
        body.push('</ul></div>');
      }
    }
    body.push('</section>');
  });
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${SESSION_HTML_CSS}</style>`,
    '</head>',
    '<body>',
    '<main>',
    ...body,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

const SESSION_HTML_CSS = [
  ':root{color-scheme:light dark}',
  'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.55;margin:0;padding:2rem 1rem;background:#ffffff;color:#1a1a1a}',
  'main{max-width:860px;margin:0 auto}',
  'h1{font-size:1.6rem}',
  'h2{font-size:1.25rem;margin:0 0 .5rem}',
  'h3{font-size:.85rem;text-transform:uppercase;letter-spacing:.05em;color:#6b7280;margin:0 0 .5rem}',
  'section.turn{border-top:1px solid #e5e7eb;padding-top:1rem;margin-top:1.5rem}',
  '.message{border:1px solid #e5e7eb;border-radius:8px;padding:.75rem 1rem;margin:.75rem 0;background:#fafafa}',
  'dl.meta{display:grid;grid-template-columns:auto 1fr;gap:.15rem 1rem;font-size:.9rem}',
  'dl.meta dt{font-weight:600;color:#6b7280}',
  'dl.meta dd{margin:0}',
  'pre{background:#f3f4f6;border-radius:6px;padding:.75rem;overflow-x:auto}',
  'code{background:#f3f4f6;border-radius:4px;padding:.1em .3em;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}',
  'pre code{background:transparent;padding:0}',
  'blockquote{border-left:3px solid #d1d5db;margin:.5rem 0;padding:.1rem 0 .1rem 1rem;color:#4b5563}',
  '.activity{font-size:.9rem}',
  '.activity ul{margin:.25rem 0;padding-left:1.25rem}',
  'a{color:#2563eb}',
  '@media (prefers-color-scheme:dark){body{background:#14161a;color:#e8e8e8}.message{background:#1d2026;border-color:#2c3038}pre,code{background:#23262d}section.turn{border-color:#2c3038}dl.meta dt{color:#9aa0a6}}',
].join('\n');

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/**
 * Escape-first Markdown subset renderer for exported transcripts. Supports
 * fenced code blocks, headings, horizontal rules, blockquotes, flat lists,
 * and paragraphs; inline code spans, bold, italic, strikethrough, and
 * links whose href uses http/https/mailto or a fragment. Images are
 * demoted to their alt text so the document loads nothing external, and
 * any raw HTML in the source is escaped into visible text.
 */
export function renderMarkdownToHtml(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let index = 0;
  const isBlank = (line: string): boolean => line.trim() === '';
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const fence = /^```\s*([A-Za-z0-9_-]*)\s*$/.exec(line);
    if (fence) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index] ?? '')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      index += 1;
      const lang = fence[1] ?? '';
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      blocks.push(`<pre><code${cls}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = (heading[1] ?? '#').length;
      blocks.push(
        `<h${String(level)}>${renderInlineMarkdown(heading[2] ?? '')}</h${String(level)}>`,
      );
      index += 1;
      continue;
    }
    if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push('<hr>');
      index += 1;
      continue;
    }
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s{0,3}>\s?/.test(lines[index] ?? '')) {
        quoted.push((lines[index] ?? '').replace(/^\s{0,3}>\s?/, ''));
        index += 1;
      }
      blocks.push(`<blockquote>${renderMarkdownToHtml(quoted.join('\n'))}</blockquote>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*[-*+]\s+/, ''));
        index += 1;
      }
      blocks.push(
        `<ul>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</ul>`,
      );
      continue;
    }
    if (/^\s*\d{1,9}[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d{1,9}[.)]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*\d{1,9}[.)]\s+/, ''));
        index += 1;
      }
      blocks.push(
        `<ol>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</ol>`,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (isBlank(current)) break;
      if (paragraph.length > 0 && isMarkdownBlockStart(current)) break;
      paragraph.push(current);
      index += 1;
    }
    blocks.push(`<p>${renderInlineMarkdown(paragraph.join('\n'))}</p>`);
  }
  return blocks.join('\n');
}

function isMarkdownBlockStart(line: string): boolean {
  return (
    /^```/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    /^\s{0,3}>\s?/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d{1,9}[.)]\s+/.test(line) ||
    /^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)
  );
}

function renderInlineMarkdown(source: string): string {
  // Split out code spans first so their contents are never formatted.
  const segments = source.split(/(`+)([^`]*?)\1/g);
  const rendered: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    if (i % 3 === 2) {
      rendered.push(`<code>${escapeHtml(segments[i] ?? '')}</code>`);
    } else if (i % 3 === 0) {
      rendered.push(renderInlineText(segments[i] ?? ''));
    }
  }
  return rendered.join('');
}

function renderInlineText(source: string): string {
  const anchors: string[] = [];
  const withoutImages = source.replace(
    /!\[([^\]]*)\]\([^)\s]+\)/g,
    (_match, alt: string) => alt,
  );
  const withPlaceholders = withoutImages.replace(
    /\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_match, text: string, url: string) => {
      if (!isSafeLinkUrl(url)) return text;
      const label = applyEmphasis(escapeHtml(text));
      anchors.push(
        `<a href="${escapeHtml(url)}" rel="noreferrer noopener">${label}</a>`,
      );
      return `\u0001${String(anchors.length - 1)}\u0002`;
    },
  );
  const escaped = applyEmphasis(escapeHtml(withPlaceholders));
  return escaped.replace(
    /\u0001(\d+)\u0002/g,
    (_match, i: string) => anchors[Number(i)] ?? '',
  );
}

function isSafeLinkUrl(url: string): boolean {
  const value = url.trim().toLowerCase();
  return (
    value.startsWith('http://') ||
    value.startsWith('https://') ||
    value.startsWith('mailto:') ||
    value.startsWith('#')
  );
}

function applyEmphasis(escaped: string): string {
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
}
