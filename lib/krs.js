// KR definitions and calculation engine.
import { fetchBugs, fetchCycleTickets, fetchImprovements, jiraMode, siteCount, siteLabel, projectSite } from "./jira.js";
import { fetchMergedPRs, bitbucketEnabled, bitbucketInfo } from "./bitbucket.js";
import {
  getEngineer, projectsForEngineer, getEntries, getComments, getTargets,
} from "./db.js";
import { quarterOfMonth } from "./period.js";

const QUALITY = "Improve the reliability and effectiveness of QA testing output";
const DELIVERY = "Ensure predictable, on-time QA delivery within sprints/releases";
const PROCESS = "Strengthen QA practices and grow team capability";

export const KRS = [
  {
    key: "drr", name: "Defect Rejection Rate", category: "Quality", objective: QUALITY,
    source: "Jira: Bugs with status Won’t Do ÷ Bugs reported", unit: "%", direction: "lower",
    rule: "max", ruleText: "On Track if ≤ target, otherwise At Risk",
    manualFields: [], formula: "Bugs rejected ÷ Bugs reported",
  },
  {
    key: "dde", name: "Defect Detection Efficiency", category: "Quality", objective: QUALITY,
    source: "Jira (valid bugs) ÷ Manual (test cases executed)", unit: "%", direction: "monitor",
    rule: "none", ruleText: "No target (trend only)",
    manualFields: ["test_cases"], formula: "(Bugs reported − Bugs rejected) ÷ Test cases executed",
  },
  {
    key: "pdl", name: "Production Defect Leakage Rate", category: "Quality", objective: QUALITY,
    source: "Manual (production bugs) ÷ Jira (bugs reported)", unit: "%", direction: "lower",
    rule: "max", ruleText: "On Track if ≤ target, otherwise At Risk",
    manualFields: ["production_bugs"], formula: "Production bugs ÷ Bugs reported",
  },
  {
    key: "cycle", name: "Average QA Cycle Time", category: "Delivery", objective: DELIVERY,
    source: "Jira status history (In QA → Closed)", unit: "hours", direction: "lower",
    rule: "max", ruleText: "On Track if ≤ target, otherwise At Risk",
    manualFields: [], formula: "Average hours from last entry into In QA to Closed",
  },
  {
    key: "otrs", name: "On-Time Release Sign-off Rate", category: "Delivery", objective: DELIVERY,
    source: "Manual (sign-offs ÷ releases)", unit: "%", direction: "higher",
    rule: "min", ruleText: "On Track if ≥ target, otherwise At Risk",
    manualFields: ["releases", "signoffs"], formula: "Sign-offs provided ÷ Releases done",
  },
  {
    key: "scripts", name: "Automated Test Scripts Added", category: "Process", objective: PROCESS,
    source: "Manual (or Bitbucket when configured)", unit: "count", direction: "higher",
    rule: "exact", ruleText: "On Track if = target, Exceeded if more, At Risk if less",
    manualFields: ["scripts_added"], formula: "Sum of scripts added",
  },
  {
    key: "prs", name: "PR Merged (Automation)", category: "Process", objective: PROCESS,
    source: "Manual (or Bitbucket when configured)", unit: "count", direction: "higher",
    rule: "exact", ruleText: "On Track if = target, Exceeded if more, At Risk if less",
    manualFields: ["prs_merged"], formula: "Sum of PRs merged",
  },
];

export const KR_BY_KEY = Object.fromEntries(KRS.map((k) => [k.key, k]));

export const DIRECTION_LABEL = { higher: "Higher Better", lower: "Lower Better", monitor: "Monitor" };

export function formatValue(kr, v) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  if (kr.unit === "%") return `${(Math.round(v * 10) / 10).toFixed(1)}%`;
  if (kr.unit === "hours") return `${v.toFixed(2)} h`;
  return String(Math.round(v * 100) / 100);
}

// ---------- Raw numbers ----------
const emptyRaw = () => ({
  bugsReported: 0, bugsRejected: 0, cycleHours: [],
  improvements: 0, improvementsRejected: 0, // Improvement + Spike tickets (shown next to bugs; not part of the rate)
  test_cases: null, production_bugs: null, releases: null, signoffs: null, scripts_added: null, prs_merged: null,
});

const addNullable = (a, b) => (a === null && b === null ? null : (a || 0) + (b || 0));

export function mergeRaw(list) {
  const out = emptyRaw();
  for (const r of list) {
    out.bugsReported += r.bugsReported;
    out.bugsRejected += r.bugsRejected;
    out.improvements += r.improvements || 0;
    out.improvementsRejected += r.improvementsRejected || 0;
    out.cycleHours = out.cycleHours.concat(r.cycleHours);
    for (const f of ["test_cases", "production_bugs", "releases", "signoffs", "scripts_added", "prs_merged"]) {
      out[f] = addNullable(out[f], r[f]);
    }
  }
  return out;
}

export function krValue(key, r) {
  switch (key) {
    case "drr": return r.bugsReported > 0 ? (r.bugsRejected / r.bugsReported) * 100 : null;
    case "dde": return r.test_cases > 0 ? ((r.bugsReported - r.bugsRejected) / r.test_cases) * 100 : null;
    case "pdl": return r.production_bugs !== null && r.bugsReported > 0 ? (r.production_bugs / r.bugsReported) * 100 : null;
    case "cycle": return r.cycleHours.length ? r.cycleHours.reduce((a, b) => a + b, 0) / r.cycleHours.length : null;
    case "otrs": return r.releases > 0 && r.signoffs !== null ? (r.signoffs / r.releases) * 100 : null;
    case "scripts": return r.scripts_added;
    case "prs": return r.prs_merged;
    default: return null;
  }
}

// The raw inputs behind a value, shown as "4 / 50" style hints.
export function krInputs(key, r) {
  const n = (v) => (v === null ? "—" : v);
  switch (key) {
    case "drr": return `${r.bugsRejected} Won’t Do / ${r.bugsReported} bugs reported · ${r.improvementsRejected} Won’t Do / ${r.improvements} improvement & spike tickets reported`;
    case "dde": return `${r.bugsReported - r.bugsRejected} valid bugs / ${n(r.test_cases)} test cases`;
    case "pdl": return `${n(r.production_bugs)} prod bugs / ${r.bugsReported} reported`;
    case "cycle": return `${r.cycleHours.length} tickets`;
    case "otrs": return `${n(r.signoffs)} sign-offs / ${n(r.releases)} releases`;
    default: return "";
  }
}

// ---------- Status ----------
const round2 = (v) => Math.round(v * 100) / 100;

export function evaluate({ kr, direction, target, value, period, missingMonths }) {
  // Targets are quarterly, so status is only given for a quarter view.
  if (period.mode !== "quarter") return { status: null, progress: null, note: "" };
  let progress = null;
  if (target !== null && value !== null && direction !== "monitor") {
    if (direction === "higher") progress = target > 0 ? value / target : null;
    else progress = value > 0 ? target / value : null;
  }
  if (kr.rule === "none") return { status: "trend", progress: null, note: "Trend only" };
  if (target === null || target === undefined) return { status: "none", progress, note: "No target set" };
  if (!period.complete) return { status: "pending", progress, note: "Quarter in progress" };
  if (missingMonths.length) return { status: "pending", progress, note: `Missing entries: ${missingMonths.join(", ")}` };
  if (value === null) return { status: "pending", progress, note: "No data" };
  // Compare at display precision so 4.96% vs a 5% target isn't decided by float noise.
  const v = round2(value), t = round2(target);
  let status;
  if (kr.rule === "max") status = v <= t ? "on-track" : "at-risk";        // DRR, PDL, Cycle time
  else if (kr.rule === "min") status = v >= t ? "on-track" : "at-risk";   // Sign-off rate
  else status = v === t ? "on-track" : v > t ? "exceeded" : "at-risk";    // Scripts, PRs
  return { status, progress, note: "" };
}

export const STATUS_LABEL = {
  "exceeded": "Exceeded", "on-track": "On Track", "at-risk": "At Risk",
  "pending": "Pending", "trend": "Trend only", "none": "No target",
};

// ---------- Engineer computation ----------
export async function computeEngineer(engineerId, period, { refresh = false } = {}) {
  const engineer = await getEngineer(engineerId);
  if (!engineer) throw new Error("Engineer not found");
  const projects = await projectsForEngineer(engineerId);
  // With several Jira sites, show where each project lives: "EMC (emctech)".
  const projectLabels = projects.map((p) => (siteCount() > 1 ? `${p.jiraKey} (${siteLabel(projectSite(p))})` : p.jiraKey));
  const monthKeys = period.months.map((m) => m.key);
  const warnings = [];

  if (!projects.length) warnings.push("No Jira projects are assigned to this engineer (Setup → Projects).");

  let bugs = [], cycle = [], improvements = [], jiraError = null;
  try {
    let imp;
    [bugs, cycle, imp] = await Promise.all([
      fetchBugs({ engineer, projects, start: period.start, end: period.end, refresh }),
      fetchCycleTickets({ engineer, projects, start: period.start, end: period.end, refresh }),
      fetchImprovements({ engineer, projects, start: period.start, end: period.end, refresh }),
    ]);
    improvements = imp.tickets;
    warnings.push(...imp.warnings);
  } catch (e) {
    jiraError = e.message;
    warnings.push(`Jira data unavailable: ${e.message}`);
  }

  // Bitbucket: this engineer's PRs merged into the main branch (matched by Atlassian account ID).
  const bbOn = bitbucketEnabled();
  let prs = [], bbError = null;
  if (bbOn) {
    try {
      if (!engineer.jiraAccountId) throw new Error(`${engineer.name} has no Atlassian account linked, so their PRs can't be matched`);
      const all = await fetchMergedPRs({ start: period.start, end: period.end, refresh });
      prs = all.filter((p) => p.authorId === engineer.jiraAccountId);
    } catch (e) {
      bbError = e.message;
      warnings.push(`Bitbucket data unavailable (scripts and PRs use manual entries only): ${e.message}`);
    }
  }
  const auto = {}; // month -> { prs, tests } from Bitbucket
  for (const m of monthKeys) auto[m] = { prs: 0, tests: 0 };
  for (const p of prs) {
    const m = String(p.mergedAt).slice(0, 7);
    if (!auto[m]) continue;
    auto[m].prs++;
    auto[m].tests += p.testsAdded;
  }
  const useAuto = bbOn && !bbError;

  const entries = await getEntries(engineerId, monthKeys);
  const comments = await getComments(engineerId, monthKeys);
  const targets = period.quarterKey ? await getTargets(engineerId, period.quarterKey) : {};
  // The quarter whose targets apply: the period's quarter, or (for a month or a custom range
  // inside one quarter) that quarter. Only shown in team reports; it never sets a status here.
  const periodQuarters = [...new Set(monthKeys.map(quarterOfMonth))];
  const targetQuarter = period.quarterKey || (periodQuarters.length === 1 ? periodQuarters[0] : null);
  const quarterTargets = period.quarterKey ? targets : targetQuarter ? await getTargets(engineerId, targetQuarter) : {};

  // Per-month raw buckets
  const months = {};
  for (const m of monthKeys) {
    const r = emptyRaw();
    const e = entries[m];
    if (e) for (const f of ["test_cases", "production_bugs", "releases", "signoffs", "scripts_added", "prs_merged"]) r[f] = e[f];
    // Scripts and PRs: a number typed on the entry page overrides Bitbucket for that month.
    if (useAuto) {
      if (r.scripts_added === null) r.scripts_added = auto[m].tests;
      if (r.prs_merged === null) r.prs_merged = auto[m].prs;
    }
    months[m] = r;
  }
  for (const b of bugs) {
    const m = String(b.created).slice(0, 7);
    if (!months[m]) continue;
    months[m].bugsReported++;
    if (b.rejected) months[m].bugsRejected++;
  }
  // Improvement + Spike tickets: Jira's count per month, then a typed number replaces the total.
  const jiraImprovements = {};
  for (const m of monthKeys) jiraImprovements[m] = { tickets: 0, rejected: 0 };
  for (const t of improvements) {
    const m = String(t.created).slice(0, 7);
    if (!jiraImprovements[m]) continue;
    jiraImprovements[m].tickets++;
    if (t.rejected) jiraImprovements[m].rejected++;
  }
  for (const m of monthKeys) {
    const o = entries[m]?.improvements;
    months[m].improvements = o === null || o === undefined ? jiraImprovements[m].tickets : o;
    months[m].improvementsRejected = jiraImprovements[m].rejected;
  }
  // Projects with more than one QA: a ticket belongs to the QA who closed it.
  // Projects with one QA: all of the project's tickets belong to that QA.
  const sharedProject = (t) => {
    const p = projects.find((x) => x.jiraKey === t.project && (!t.site || projectSite(x) === t.site));
    return !!p && p.engineerIds.length > 1;
  };
  cycle = cycle.filter((t) => !sharedProject(t) || (engineer.jiraAccountId && t.closedBy === engineer.jiraAccountId));
  for (const t of cycle) {
    const m = String(t.closedAt).slice(0, 7);
    if (months[m]) months[m].cycleHours.push(t.hours);
  }
  // Cycle time from Jira per month (shown on the entry page), before any override.
  const jiraCycle = {};
  for (const m of monthKeys) {
    const h = months[m].cycleHours;
    jiraCycle[m] = { tickets: h.length, hours: h.length ? h.reduce((a, b) => a + b, 0) / h.length : null };
  }
  // A cycle time typed on the entry page replaces that month's Jira average. In longer
  // periods it keeps the weight of that month's tickets (at least 1), so quarter averages stay fair.
  const cycleEdited = new Set();
  for (const m of monthKeys) {
    const o = entries[m]?.cycle_hours;
    if (o === null || o === undefined) continue;
    months[m].cycleHours = Array(Math.max(1, months[m].cycleHours.length)).fill(o);
    cycleEdited.add(m);
  }
  const total = mergeRaw(Object.values(months));

  const rows = KRS.map((kr) => {
    const t = targets[kr.key] || {};
    const direction = kr.direction; // fixed per KR
    const target = t.target ?? null;
    const baseline = t.baseline ?? null;
    const missingMonths = period.months
      .filter((m) => kr.manualFields.some((f) => months[m.key][f] === null))
      .map((m) => m.label.split(" ")[0]);
    // Cycle time isn't blanked on a Jira error: typed overrides still count, other months are simply empty.
    const jiraBased = ["drr", "dde", "pdl"].includes(kr.key);
    const value = jiraError && jiraBased ? null : krValue(kr.key, total);
    const ev = evaluate({ kr, direction, target, value, period, missingMonths });
    return {
      key: kr.key,
      name: kr.name,
      category: kr.category,
      objective: kr.objective,
      source: bbOn && (kr.key === "scripts" || kr.key === "prs")
        ? `Bitbucket: ${kr.key === "scripts" ? "new test() functions in PRs" : "PRs"} merged into ${bitbucketInfo().branch} (editable)`
        : kr.source,
      unit: kr.unit,
      formula: kr.formula,
      rule: kr.rule,
      ruleText: kr.ruleText,
      direction,
      baseline,
      target,
      // That quarter's target, for team reports on a month or custom range (null if none).
      quarterTarget: quarterTargets[kr.key]?.target ?? null,
      months: period.months.map((m) => {
        const v = jiraError && jiraBased ? null : krValue(kr.key, months[m.key]);
        let inputs = krInputs(kr.key, months[m.key]);
        if (kr.key === "cycle" && cycleEdited.has(m.key)) inputs = "edited manually";
        if (kr.key === "drr" && entries[m.key]?.improvements != null) inputs += " (edited manually)";
        if (useAuto && (kr.key === "scripts" || kr.key === "prs")) {
          const f = kr.key === "scripts" ? "scripts_added" : "prs_merged";
          const typed = entries[m.key]?.[f];
          inputs = typed !== null && typed !== undefined ? "edited manually" : "from Bitbucket";
        }
        return { month: m.key, value: v, display: formatValue(kr, v), inputs };
      }),
      total: {
        value,
        display: formatValue(kr, value),
        inputs: krInputs(kr.key, total) + (kr.key === "drr" && monthKeys.some((m) => entries[m]?.improvements != null) ? " (includes edited months)" : ""),
      },
      progress: ev.progress,
      status: ev.status,
      statusNote: ev.note,
      missingMonths,
      comments: comments
        .filter((c) => c.krKey === kr.key)
        .map((c) => ({ month: c.month, label: period.months.find((m) => m.key === c.month)?.label || c.month, text: c.text })),
    };
  });

  return {
    engineer,
    projects: projectLabels,
    period,
    jiraMode: jiraMode(),
    warnings,
    entriesFound: monthKeys.filter((m) => entries[m]),
    bitbucket: { enabled: bbOn, error: bbError, months: auto },
    jiraCycle,
    jiraImprovements,
    targetQuarter,
    raw: { months, total },
    rows,
    details: {
      bugs: bugs.map((b) => ({ key: b.key, site: b.site || "", created: String(b.created).slice(0, 10), status: b.status, rejected: b.rejected })),
      improvements: improvements.map((t) => ({ key: t.key, site: t.site || "", type: t.type, created: String(t.created).slice(0, 10), status: t.status, rejected: t.rejected })),
      cycle: cycle.map((c) => ({ key: c.key, site: c.site || "", closed: String(c.closedAt).slice(0, 10), hours: Math.round(c.hours * 100) / 100, closedBy: c.closedByName || "" })),
      prs: prs.map((p) => ({ id: p.id, repo: p.repo, title: p.title, url: p.url, merged: String(p.mergedAt).slice(0, 10), tests: p.testsAdded })),
    },
  };
}

// ---------- Team report ----------
// The team value of each KR is the AVERAGE of the members' own values (members with no
// value for that KR, e.g. no bugs that month, are left out of that average).
// The team target is the average of the members' targets, and the team status compares
// the team average with it using the KR's normal rule. Nothing per person is returned
// except the member names.
const avg = (vals) => {
  const v = vals.filter((x) => x !== null && x !== undefined && !Number.isNaN(x));
  return v.length ? { value: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : { value: null, n: 0 };
};

export function computeTeam(results, period) {
  const members = results.map((r) => r.engineer.name);
  const rows = KRS.map((kr) => {
    const memberRows = results.map((r) => r.rows.find((x) => x.key === kr.key));
    const total = avg(memberRows.map((r) => r.total.value));
    // Quarter view: the quarter's targets (as before). Month / custom range inside one quarter:
    // that quarter's targets, shown for reference (status stays quarter-only).
    const target = avg(memberRows.map((r) => (period.mode === "quarter" ? r.target : r.quarterTarget))).value;
    const baseline = avg(memberRows.map((r) => r.baseline)).value;
    // A month counts as missing for the team if any member hasn't entered it.
    const missingMonths = [...new Set(memberRows.flatMap((r) => r.missingMonths))];
    const ev = evaluate({ kr, direction: kr.direction, target, value: total.value, period, missingMonths });
    const basis = (n) => (n ? `average of ${n} member${n === 1 ? "" : "s"}` : "no data");
    return {
      key: kr.key,
      name: kr.name,
      category: kr.category,
      objective: kr.objective,
      source: kr.source,
      unit: kr.unit,
      formula: kr.formula,
      rule: kr.rule,
      ruleText: kr.ruleText,
      direction: kr.direction,
      baseline,
      target,
      months: period.months.map((m, i) => {
        const a = avg(memberRows.map((r) => r.months[i].value));
        return { month: m.key, value: a.value, display: formatValue(kr, a.value), inputs: basis(a.n) };
      }),
      total: { value: total.value, display: formatValue(kr, total.value), inputs: basis(total.n) },
      progress: ev.progress,
      status: ev.status,
      statusNote: ev.note,
      missingMonths,
      comments: [],
    };
  });
  return { period, members, memberCount: members.length, rows, targetQuarter: results[0]?.targetQuarter || null };
}
