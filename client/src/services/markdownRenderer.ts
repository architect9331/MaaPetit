/**
 * Markdown 渲染与 HTML 净化引擎（按需加载，不纳入首屏入口包）
 */

import { marked, Marked, type RendererObject } from 'marked';
import DOMPurify from 'dompurify';

/** HTML 属性值转义，防止引号或尖括号跳出属性上下文 */
function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 全局 Markdown 渲染样式（description、focus 日志等共用），使用 Tailwind class。
 *
 * 行内 label 复用同一份样式，只覆盖 paragraph / image（见 {@link inlineMarked}）。
 */
const tailwindRenderer: RendererObject = {
  heading({ tokens, depth }) {
    const text = this.parser.parseInline(tokens);
    const styles: Record<number, string> = {
      1: 'text-xl font-bold mt-4 mb-2',
      2: 'text-lg font-semibold mt-4 mb-2',
      3: 'text-base font-semibold mt-3 mb-1',
      4: 'text-sm font-semibold mt-2 mb-1',
      5: 'text-sm font-medium mt-2 mb-1',
      6: 'text-xs font-medium mt-2 mb-1',
    };
    return `<h${depth} class="${styles[depth] || ''}">${text}</h${depth}>`;
  },

  paragraph({ tokens }) {
    const text = this.parser.parseInline(tokens);
    return `<p class="my-1">${text}</p>`;
  },

  link({ href, tokens }) {
    const text = this.parser.parseInline(tokens);
    const safeHref = escapeHtmlAttr(href ?? '');
    return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">${text}</a>`;
  },

  code({ text, lang }) {
    const escapedCode = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeLang = lang ? lang.replace(/[^A-Za-z0-9_-]/g, '') : '';
    const langClass = safeLang ? ` language-${safeLang}` : '';
    return `<pre class="bg-bg-tertiary rounded p-2 my-2 overflow-x-auto text-sm"><code class="${langClass}">${escapedCode}</code></pre>`;
  },

  codespan({ text }) {
    return `<code class="bg-bg-tertiary px-1 rounded text-sm">${text}</code>`;
  },

  list(token) {
    const body = token.items.map((item) => this.listitem(item)).join('');
    const tag = token.ordered ? 'ol' : 'ul';
    const listClass = token.ordered ? 'list-decimal' : 'list-disc';
    return `<${tag} class="${listClass} list-inside my-1">${body}</${tag}>`;
  },

  listitem(item) {
    let text = this.parser.parse(item.tokens);
    if (item.task) {
      const checkbox = `<input type="checkbox" disabled ${item.checked ? 'checked' : ''} class="mr-1" />`;
      text = checkbox + text;
    }
    return `<li>${text}</li>`;
  },

  blockquote({ tokens }) {
    const text = this.parser.parse(tokens);
    return `<blockquote class="border-l-4 border-border pl-4 my-2 text-text-secondary italic">${text}</blockquote>`;
  },

  hr() {
    return '<hr class="my-4 border-border" />';
  },

  table(token) {
    const headerCells = token.header
      .map((cell, i) => this.tablecell({ ...cell, align: token.align[i] }))
      .join('');
    const header = `<tr class="border-b border-border">${headerCells}</tr>`;

    const bodyRows = token.rows
      .map((row) => {
        const cells = row
          .map((cell, i) => this.tablecell({ ...cell, align: token.align[i] }))
          .join('');
        return `<tr class="border-b border-border">${cells}</tr>`;
      })
      .join('');

    return `<table class="w-full my-2 border-collapse"><thead>${header}</thead><tbody>${bodyRows}</tbody></table>`;
  },

  tablecell(token) {
    const text = this.parser.parseInline(token.tokens);
    const tag = token.header ? 'th' : 'td';
    const safeAlign =
      token.align === 'left' || token.align === 'center' || token.align === 'right'
        ? token.align
        : null;
    const alignClass = safeAlign ? ` text-${safeAlign}` : '';
    const baseClass = token.header ? 'font-semibold' : '';
    return `<${tag} class="px-2 py-1${alignClass} ${baseClass}">${text}</${tag}>`;
  },

  strong({ tokens }) {
    return `<strong>${this.parser.parseInline(tokens)}</strong>`;
  },

  em({ tokens }) {
    return `<em>${this.parser.parseInline(tokens)}</em>`;
  },

  del({ tokens }) {
    return `<del>${this.parser.parseInline(tokens)}</del>`;
  },

  image({ href, title, text }) {
    const safeSrc = escapeHtmlAttr(href ?? '');
    const safeAlt = escapeHtmlAttr(text ?? '');
    const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : '';
    return `<img src="${safeSrc}" alt="${safeAlt}"${titleAttr} class="max-w-full my-2 rounded" />`;
  },
};

// 配置全局 marked 实例（description、focus 日志等）
marked.use({ breaks: true, gfm: true, renderer: tailwindRenderer });

/** 行内 label 里图片的样式：16px 行内图标，与 option case 的 `icon` 字段（`w-4 h-4`）视觉一致 */
const INLINE_IMAGE_CLASS = 'mx-1 inline-block h-4 w-4 object-contain rounded-sm align-middle';

/**
 * 行内 label 专用实例。
 */
const inlineMarked = new Marked({
  breaks: true,
  gfm: true,
  renderer: {
    ...tailwindRenderer,
    paragraph({ tokens }) {
      return this.parser.parseInline(tokens);
    },
    image({ href, title, text }) {
      const safeSrc = escapeHtmlAttr(href ?? '');
      const safeAlt = escapeHtmlAttr(text ?? '');
      const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : '';
      return `<img src="${safeSrc}" alt="${safeAlt}"${titleAttr} class="${INLINE_IMAGE_CLASS}" />`;
    },
  },
});

/** markdownToHtml 需要的最小解析能力 */
interface MarkdownParser {
  parse(src: string, options: { async: false }): string;
}

/**
 * DOMPurify 配置：集中一处，避免不同调用点的白名单漂移。
 */
export const PURIFY_CONFIG = { ADD_ATTR: ['target', 'rel', 'style'] };

/**
 * 将 Markdown 转换为安全的 HTML
 */
export function markdownToHtml(markdown: string, parser: MarkdownParser = marked): string {
  return DOMPurify.sanitize(parser.parse(markdown, { async: false }), PURIFY_CONFIG);
}

/** 仅解析为未净化的块级 HTML（供单次 sanitize 流水线内部使用） */
export function parseMarkdownRaw(markdown: string): string {
  return marked.parse(markdown, { async: false });
}

/** 仅解析为未净化的行内 HTML（供单次 sanitize 流水线内部使用） */
export function parseInlineMarkdownRaw(markdown: string): string {
  return inlineMarked.parse(markdown, { async: false });
}

/** 对 HTML 执行一次 DOMPurify 清理 */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, PURIFY_CONFIG);
}

/**
 * @deprecated 请使用 markdownToHtml
 */
export const simpleMarkdownToHtml = markdownToHtml;
