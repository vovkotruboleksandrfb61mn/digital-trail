/**
 * The model's summary as HTML for the report page. Everything is escaped first; only headings,
 * bold and lists become markup. Links, images and raw HTML stay plain text.
 */

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Inline markup on already escaped text. */
const inline = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/__(.+?)__/g, "<strong>$1</strong>");

export function renderMarkdown(md: string): string {
  const out: string[] = [];
  let list: "ul" | "ol" | undefined;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = undefined;
  };

  for (const rawLine of md.replace(/\r\n?/g, "\n").split("\n")) {
    const line = escapeHtml(rawLine.trimEnd());
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      closeList();
      // The page title is h1 and sections are h2: summary headings start at h3.
      const h = `h${Math.min(Math.max(heading[1]!.length + 1, 3), 6)}`;
      out.push(`<${h}>${inline(heading[2]!)}</${h}>`);
    } else if (bullet || numbered) {
      flushPara();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        closeList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inline((bullet ?? numbered)![1]!)}</li>`);
    } else if (!line.trim()) {
      flushPara();
      closeList();
    } else {
      closeList();
      para.push(inline(line.trim()));
    }
  }
  flushPara();
  closeList();
  return out.join("");
}
