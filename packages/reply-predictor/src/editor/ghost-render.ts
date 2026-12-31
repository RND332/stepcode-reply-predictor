export type GhostRenderResult =
  | { readonly kind: "rendered"; readonly lines: readonly string[] }
  | { readonly kind: "hidden" };

const CURSOR_CELL = "\x1b[7m \x1b[0m";

export function hasCursorRow(lines: readonly string[], marker: string): boolean {
  const marked = lines.filter((line) => line.includes(marker));
  if (marked.length !== 1) return false;
  const line = marked[0]!;
  const markerIndex = line.indexOf(marker);
  return markerIndex === line.lastIndexOf(marker) && line.startsWith(CURSOR_CELL, markerIndex + marker.length);
}

export function renderGhost(
  lines: readonly string[],
  width: number,
  styledGhost: string,
  measureWidth: (text: string) => number,
  marker = "\x1b_pi_cursor\x1b\\",
): GhostRenderResult {
  if (styledGhost.length === 0 || !hasCursorRow(lines, marker)) return { kind: "hidden" };
  const index = lines.findIndex((line) => line.includes(marker));
  const line = lines[index]!;
  const markerIndex = line.indexOf(marker);
  const cursorEnd = markerIndex + marker.length + CURSOR_CELL.length;
  const before = line.slice(0, cursorEnd);
  const after = line.slice(cursorEnd);
  if (measureWidth(before) + measureWidth(styledGhost) > width) return { kind: "hidden" };
  const trailing = after.match(/ *$/)?.[0].length ?? 0;
  const consumed = Math.min(trailing, measureWidth(styledGhost));
  const insertion = cursorEnd + after.length - trailing;
  const rendered = before + line.slice(cursorEnd, insertion) + styledGhost + line.slice(insertion + consumed);
  if (measureWidth(rendered) > width) return { kind: "hidden" };
  return { kind: "rendered", lines: lines.map((entry, lineIndex) => lineIndex === index ? rendered : entry) };
}
