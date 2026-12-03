// Turns a report object (see server.js buildReport) into .xlsx and .pdf files.
import { buildXlsx } from "./xlsx.js";
import { PdfDoc } from "./pdf.js";
import { DIRECTION_LABEL, STATUS_LABEL, KR_BY_KEY } from "./krs.js";

const STATUS_XLSX = { exceeded: "exceeded", "on-track": "ontrack", "at-risk": "atrisk" };
const STATUS_PDF = {
  exceeded: { fill: "#dbeafe", color: "#1e40af" },
  "on-track": { fill: "#dcfce7", color: "#166534" },
  "at-risk": { fill: "#fef3c7", color: "#92400e" },
};

// Numeric cell for xlsx, typed by KR unit. Percentages are stored as fractions.
function numCell(unit, v) {
  if (v === null || v === undefined || Number.isNaN(v)) return { v: "—", s: "center" };
  if (unit === "%") return { v: v / 100, s: "pct" };
  if (unit === "hours") return { v: Math.round(v * 100) / 100, s: "hours" };
  return { v, s: "int" };
}

const fmtTarget = (unit, v) => {
  if (v === null || v === undefined) return "—";
  if (unit === "%") return `${Number(v).toFixed(1)}%`;
  if (unit === "hours") return `${Number(v).toFixed(2)} h`;
  return String(v);
};

const commentText = (row) => row.comments.map((c) => `${c.label.split(" ")[0]}: ${c.text}`).join("\n");
const statusText = (row) => (row.status ? STATUS_LABEL[row.status] + (row.status === "pending" && row.statusNote ? ` (${row.statusNote})` : "") : "");
const progressText = (row) => (row.progress === null || row.progress === undefined ? "—" : row.progress.toFixed(2));

// One report "subject": an engineer (individual report) or the team (team report).
// The KR rows have the same shape either way; the team has no names, comments or tickets.
function subjects(report) {
  if (report.kind === "team") {
    const t = report.team;
    return [{
      team: true,
      title: "Team Report",
      sheetName: "Team Report",
      lines: [
        `${t.memberCount} member${t.memberCount === 1 ? "" : "s"}: ${t.members.join(", ")}`,
        report.period.mode === "quarter"
          ? "Each value is the average of the members' own values. Status compares the team average with the average of the members' targets."
          : t.targetQuarter
            ? `Each value is the average of the members' own values. The target column shows ${t.targetQuarter.split("-")[1]} ${t.targetQuarter.split("-")[0]}'s target (average of the members' targets). Status appears in the quarter view.`
            : "Each value is the average of the members' own values. This period spans more than one quarter, so no single target applies. Status appears in the quarter view.",
      ],
      warnings: t.warnings || [],
      rows: t.rows,
      // Month / custom-range team reports also show that quarter's target.
      targetLabel: t.targetQuarter ? `${t.targetQuarter.split("-")[1]} ${t.targetQuarter.split("-")[0]} target` : "Target",
    }];
  }
  return report.engineers.map((res) => ({
    team: false,
    title: `QA OKR Report: ${res.engineer.name}`,
    sheetName: res.engineer.name,
    name: res.engineer.name,
    active: res.engineer.active,
    lines: [`Projects: ${res.projects.join(", ") || "none"}`],
    warnings: res.warnings,
    rows: res.rows,
    details: res.details,
  }));
}

// ---------- XLSX ----------
export function buildXlsxReport(report) {
  const { period } = report;
  const isQuarter = period.mode === "quarter";
  const multiMonth = period.months.length > 1;
  const sheets = [];
  const demo = report.jiraMode === "demo" ? "  ·  DEMO Jira data" : "";

  for (const sub of subjects(report)) {
    const monthCols = multiMonth ? period.months.map((m) => m.label) : ["Value"];
    const header = [
      isQuarter ? "Quarter" : "Period",
      ...(sub.team ? [] : ["Engineer Name"]),
      "Category", "Objective", "Key Result", "Data Source", "Direction",
      ...(isQuarter ? ["Baseline", "Target"] : sub.team ? [sub.targetLabel] : []),
      ...monthCols,
      ...(multiMonth ? [isQuarter ? "Quarter Total" : "Period Total"] : []),
      "Calculation",
      ...(isQuarter ? ["% to Target", "Status"] : []),
      ...(sub.team ? [] : ["Notes / Comments", "Engineer Status"]),
    ];
    const rows = [
      [{ v: sub.title, s: "title" }],
      [{ v: `${period.label}  ·  generated ${report.generatedAt.slice(0, 10)}${demo}`, s: "subtitle" }],
      ...sub.lines.map((l) => [{ v: l, s: "subtitle" }]),
      ...(sub.warnings.length ? [[{ v: sub.warnings.join("  |  "), s: "subtitle" }]] : []),
      [],
    ];
    const headerRow = rows.length;
    rows.push(header.map((h) => ({ v: h, s: "header" })));
    sub.rows.forEach((r, i) => {
      rows.push([
        { v: period.label, s: "text" },
        ...(sub.team ? [] : [{ v: i === 0 ? sub.name : "", s: "text" }]),
        { v: r.category, s: "bold" },
        { v: r.objective, s: "text" },
        { v: r.name, s: "bold" },
        { v: r.source, s: "muted" },
        { v: DIRECTION_LABEL[r.direction], s: "center" },
        ...(isQuarter
          ? [
              r.direction === "monitor" || r.baseline === null ? { v: "N/A", s: "statusMuted" } : numCell(r.unit, r.baseline),
              r.direction === "monitor" || r.target === null ? { v: "N/A", s: "statusMuted" } : numCell(r.unit, r.target),
            ]
          : sub.team
            ? [r.direction === "monitor" || r.target === null ? { v: r.direction === "monitor" ? "N/A" : "—", s: "statusMuted" } : numCell(r.unit, r.target)]
            : []),
        ...r.months.map((m) => numCell(r.unit, m.value)),
        ...(multiMonth ? [numCell(r.unit, r.total.value)] : []),
        { v: r.total.inputs || "", s: "muted" },
        ...(isQuarter
          ? [
              r.progress === null || r.progress === undefined ? { v: "—", s: "center" } : { v: Math.round(r.progress * 100) / 100, s: "ratio" },
              { v: statusText(r), s: STATUS_XLSX[r.status] || "statusMuted" },
            ]
          : []),
        ...(sub.team ? [] : [
          { v: commentText(r), s: "text" },
          { v: i === 0 ? (sub.active ? "Active" : "Inactive") : "", s: "center" },
        ]),
      ]);
    });
    const widths = [
      11,
      ...(sub.team ? [] : [20]),
      10, 30, 26, 26, 13,
      ...(isQuarter ? [10, 10] : sub.team ? [14] : []),
      ...monthCols.map(() => 11),
      ...(multiMonth ? [13] : []),
      24,
      ...(isQuarter ? [10, 16] : []),
      ...(sub.team ? [] : [44, 12]),
    ];
    sheets.push({ name: sub.sheetName, columns: widths, rows, freezeRow: headerRow + 1, rowHeights: { [headerRow]: 30 } });

    if (sub.team) continue;
    // Detail sheet (individual reports only): the Jira tickets behind the numbers
    const det = [
      [{ v: `Jira details: ${sub.name}`, s: "title" }],
      [],
      ["Bugs reported", "Created", "Status", "Rejected?", "", "QA cycle tickets", "Closed", "Hours", "", "Merged PR", "Title", "Merged", "New tests", "", "Improvement / Spike", "Type", "Created", "Status"]
        .map((h, i) => (i === 4 || i === 8 || i === 13 ? null : { v: h, s: "header" })),
    ];
    const prs = sub.details.prs || [];
    const imps = sub.details.improvements || [];
    const n = Math.max(sub.details.bugs.length, sub.details.cycle.length, prs.length, imps.length);
    for (let i = 0; i < n; i++) {
      const b = sub.details.bugs[i], c = sub.details.cycle[i], p = prs[i], t = imps[i];
      det.push([
        b ? { v: b.key, s: "text" } : null, b ? { v: b.created, s: "text" } : null, b ? { v: b.status, s: "text" } : null,
        b ? { v: b.rejected ? "Yes" : "No", s: "center" } : null, null,
        c ? { v: c.key, s: "text" } : null, c ? { v: c.closed, s: "text" } : null, c ? { v: c.hours, s: "hours" } : null, null,
        p ? { v: `#${p.id}`, s: "text" } : null, p ? { v: p.title, s: "text" } : null, p ? { v: p.merged, s: "text" } : null, p ? { v: p.tests, s: "int" } : null, null,
        t ? { v: t.key, s: "text" } : null, t ? { v: t.type, s: "text" } : null, t ? { v: t.created, s: "text" } : null, t ? { v: t.status, s: "text" } : null,
      ]);
    }
    sheets.push({ name: `${sub.name.slice(0, 22)} details`, columns: [16, 12, 14, 10, 3, 18, 12, 10, 3, 11, 40, 12, 10, 3, 18, 12, 12, 14], rows: det, freezeRow: 3 });
  }
  return buildXlsx(sheets);
}

// ---------- PDF ----------
// PDF text sizes (points). TABLE is the KR table's text; the layout measures columns from it.
const PDF_SIZE = { TABLE: 12, TITLE: 18, SUBTITLE: 11, LINE: 10.5, WARNING: 10, FOOTER: 9 };

export function buildPdfReport(report) {
  const { period } = report;
  const isQuarter = period.mode === "quarter";
  const multiMonth = period.months.length > 1;
  const doc = new PdfDoc({ width: 842, height: 595, margin: 32 });
  const fullW = doc.W - doc.margin * 2;
  const x = doc.margin;
  const S = PDF_SIZE.TABLE;
  const PAD = 5;
  const demo = report.jiraMode === "demo" ? "   ·   DEMO Jira data (Jira not connected)" : "";

  // Width a column needs at the table size: its longest value, or its longest header word.
  const textW = (t, bold) => doc.textWidth(String(t ?? ""), S, bold);
  const colWidth = (title, cells) => Math.ceil(Math.max(
    ...String(title).split(/\s+/).map((w) => textW(w, true)),
    ...cells.map((c) => Math.max(...String(c.text ?? "").split("\n").map((ln) => textW(ln, !!c.bold)))),
  ) + PAD * 2 + 2);

  subjects(report).forEach((sub, idx) => {
    if (idx > 0) doc.addPage();
    doc.text(x, doc.y, sub.title, { size: PDF_SIZE.TITLE, bold: true });
    doc.y += PDF_SIZE.TITLE + 7;
    doc.text(x, doc.y, `${period.label}   ·   Generated ${report.generatedAt.slice(0, 10)}${demo}`, { size: PDF_SIZE.SUBTITLE, color: "#64748b" });
    doc.y += PDF_SIZE.SUBTITLE + 7;
    for (const l of sub.lines) {
      for (const ln of doc.wrap(l, fullW, PDF_SIZE.LINE)) {
        doc.text(x, doc.y, ln, { size: PDF_SIZE.LINE, color: "#334155" });
        doc.y += PDF_SIZE.LINE + 4;
      }
    }
    for (const w of sub.warnings) {
      for (const ln of doc.wrap(`! ${w}`, fullW, PDF_SIZE.WARNING)) {
        doc.text(x, doc.y, ln, { size: PDF_SIZE.WARNING, color: "#b45309" });
        doc.y += PDF_SIZE.WARNING + 4;
      }
    }
    doc.y += 8;

    // Every column except Key Result and Notes, with how to fill its cell.
    const monthTitles = multiMonth ? period.months.map((m) => m.label) : ["Value"];
    const tgtText = (r, v) => (r.direction === "monitor" ? "N/A" : fmtTarget(r.unit, v));
    const specs = [
      { title: "Direction", align: "center", cell: (r) => ({ text: DIRECTION_LABEL[r.direction], color: "#475569" }) },
      ...(isQuarter
        ? [
            { title: "Baseline", align: "right", cell: (r) => ({ text: tgtText(r, r.baseline), color: "#475569" }) },
            { title: "Target", align: "right", cell: (r) => ({ text: tgtText(r, r.target), bold: true }) },
          ]
        : sub.team ? [{ title: sub.targetLabel, align: "right", cell: (r) => ({ text: tgtText(r, r.target), bold: true }) }] : []),
      ...monthTitles.map((t, i) => ({ title: t, align: "right", cell: (r) => ({ text: r.months[i].display }) })),
      ...(multiMonth ? [{ title: isQuarter ? "Quarter" : "Total", align: "right", cell: (r) => ({ text: r.total.display, bold: true }) }] : []),
      ...(isQuarter
        ? [
            { title: "% to Target", align: "right", cell: (r) => ({ text: progressText(r) }) },
            { title: "Status", align: "center", cell: (r) => { const st = STATUS_PDF[r.status]; return { text: statusText(r), fill: st?.fill, color: st?.color || "#64748b", bold: !!st }; } },
          ]
        : []),
    ];
    for (const sp of specs) sp.width = colWidth(sp.title, sub.rows.map(sp.cell));

    // Key Result takes what's left. Individual reports also want Notes: a column if there's
    // room for a readable one, otherwise a full-width line under each KR.
    const KR_MIN = 170, NOTES_MIN = 160;
    let used = specs.reduce((a, c) => a + c.width, 0);
    if (fullW - used < KR_MIN) {
      // Very many columns (long custom ranges): shrink them evenly; text wraps inside cells.
      const k = (fullW - KR_MIN) / used;
      for (const sp of specs) sp.width = Math.floor(sp.width * k);
      used = specs.reduce((a, c) => a + c.width, 0);
    }
    let left = fullW - used;
    const notesAsColumn = !sub.team && left >= KR_MIN + NOTES_MIN;
    // Without a notes column, don't let Key Result swallow the page: cap it and share the
    // spare width among the other columns (e.g. a one-month team report has few columns).
    const KR_MAX = 330;
    if (!notesAsColumn && left > KR_MAX) {
      const extra = left - KR_MAX;
      for (const sp of specs) sp.width += Math.floor((extra * sp.width) / used);
      used = specs.reduce((a, c) => a + c.width, 0);
      left = fullW - used;
    }
    const krW = notesAsColumn ? Math.max(KR_MIN, Math.min(KR_MAX, left - NOTES_MIN)) : left;
    const notesW = notesAsColumn ? left - krW : 0;
    const columns = [
      { title: "Key Result", width: krW },
      ...specs.map((sp) => ({ title: sp.title, width: sp.width, align: sp.align })),
      ...(notesAsColumn ? [{ title: "Notes / Comments", width: notesW }] : []),
    ];

    const rows = [];
    let cat = null;
    for (const r of sub.rows) {
      if (r.category !== cat) { cat = r.category; rows.push({ group: `${cat}: ${r.objective}` }); }
      const kr = KR_BY_KEY[r.key];
      rows.push({
        cells: [
          { text: `${r.name}\n${r.total.inputs || kr.formula}` },
          ...specs.map((sp) => sp.cell(r)),
          ...(notesAsColumn ? [{ text: commentText(r), color: "#334155" }] : []),
        ],
      });
      if (!sub.team && !notesAsColumn && commentText(r)) rows.push({ note: `Notes: ${commentText(r).replace(/\n/g, "  ·  ")}` });
    }
    doc.table({ columns, rows, size: S, pad: PAD });
  });

  return doc.toBuffer({ footer: `QA OKR Tracker   ·   ${period.label}`, footerSize: PDF_SIZE.FOOTER });
}
