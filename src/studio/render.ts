import { VERSION } from "../version";
import type {
  StudioCandidate,
  StudioEntry,
  StudioEvidence,
  StudioLang,
  StudioSnapshot,
  StudioTick,
} from "./snapshot";

interface Copy {
  lang: string;
  title: string;
  lede: string;
  sourceNote: string;
  nav: { state: string; rules: string; candidates: string; ticks: string; audit: string };
  state: {
    heading: string;
    words: { entries: string; promoted: string; candidates: string; rules: string; guards: string; shards: string };
    repo: string;
    reviewMode: string;
    secondWriter: string;
    secondWriterYes: string;
    secondWriterNo: string;
    ownerHandles: string;
    schema: string;
    lastTick: string;
    lastTickNone: string;
    counts: string;
    session: string;
    shardBudget: string;
    shard: string;
    lines: string;
    bytes: string;
    entries: string;
    over: string;
    within: string;
  };
  rules: {
    heading: string;
    filter: string;
    entry: string;
    basis: string;
    shard: string;
    severity: string;
    evidence: string;
    sunset: string;
    guard: string;
    noGuard: string;
    none: string;
    empty: string;
  };
  basis: { second: string; agent: string; self: string; none: string };
  candidates: { heading: string; empty: string; entry: string; dates: string; missing: string; lastTick: string; none: string; s1: string; moreDates: (n: number) => string };
  ticks: { heading: string; empty: string; tick: string; window: string; findings: string; newCandidates: string; skipped: string; coverage: string; drift: string; errors: string; noErrors: string };
  audit: { heading: string; metric: string; value: string; status: string; sources: string; command: string; gaps: string; none: string };
  honesty: { all: (n: number) => string; some: (missing: number, total: number, self: number, agent: number) => string };
  violations: { heading: string; empty: string; code: string; severity: string; message: string; path: string };
  footer: { builtBy: string; offline: string; commands: string };
}

const EN: Copy = {
  lang: "en",
  title: "Ratchet Studio",
  lede: "What the ledger actually says: every entry, every tick, and every audit metric, rendered from the same data the CLI reads. Nothing here is a second source of truth.",
  sourceNote: "Every number below comes from `ratchet audit --offline --json` and `ratchet ledger lint --json` on this tree. Rebuild them with the commands in the footer.",
  nav: { state: "State", rules: "Entries", candidates: "Candidates", ticks: "Ticks", audit: "Audit" },
  state: {
    heading: "State",
    repo: "Repository",
    reviewMode: "Review mode",
    secondWriter: "Second writer",
    secondWriterYes: "yes — more than one owner handle",
    secondWriterNo: "no — one owner handle holds every shard",
    ownerHandles: "Owner handles",
    schema: "Ledger schema",
    lastTick: "Last tick",
    lastTickNone: "no tick report yet",
    counts: "Ledger",
    words: { entries: "Entries", promoted: "Promoted", candidates: "Candidates", rules: "Rules", guards: "Guards", shards: "Shards" },
    session: "Session budget",
    shardBudget: "Shard budget",
    shard: "Shard",
    lines: "Lines",
    bytes: "Bytes",
    entries: "Entries",
    over: "over budget",
    within: "within budget",
  },
  rules: {
    heading: "Entries",
    filter: "Filter entries by text",
    entry: "Entry",
    basis: "Review basis",
    shard: "Shard / class",
    severity: "Severity",
    evidence: "Evidence",
    sunset: "Sunset",
    guard: "Guard",
    noGuard: "no guard covers it",
    none: "—",
    empty: "No entries in this ledger.",
  },
  basis: {
    second: "second party",
    agent: "agent review — not a second person",
    self: "self-recorded",
    none: "not promoted",
  },
  candidates: {
    heading: "Candidates",
    empty: "No candidate entries; nothing waits for a promotion decision.",
    entry: "Entry",
    dates: "Distinct dates",
    missing: "Missing to promote",
    lastTick: "Last tick that saw it",
    none: "—",
    s1: "eligible now (S1 + evidence)",
    moreDates: (n: number) => `${n} more distinct date${n === 1 ? "" : "s"}`,
  },
  ticks: {
    heading: "Ticks",
    empty: "No tick reports committed under docs/ticks/*.json yet.",
    tick: "Tick",
    window: "Window actually scanned",
    findings: "Findings",
    newCandidates: "New candidates",
    skipped: "Skipped",
    coverage: "Coverage",
    drift: "Drift vs previous",
    errors: "Source errors",
    noErrors: "none",
  },
  audit: {
    heading: "Audit",
    metric: "Metric",
    value: "Value",
    status: "Status",
    sources: "Sources",
    command: "Recompute",
    gaps: "Gaps",
    none: "none",
  },
  honesty: {
    all: (n: number) => `Every one of the ${n} entries has a second-party review.`,
    some: (missing: number, total: number, self: number, agent: number) =>
      `${missing} of ${total} entries have no second-party review (${self} self-recorded, ${agent} agent-reviewed).`,
  },
  violations: {
    heading: "Lint findings",
    empty: "The ledger satisfies every lint rule.",
    code: "Code",
    severity: "Severity",
    message: "Message",
    path: "Path",
  },
  footer: {
    builtBy: `Built by ratchet ${VERSION} from the working tree.`,
    offline: "No network calls, no external styles or scripts. Evidence links open GitHub in a new tab.",
    commands: "Rebuild this page",
  },
};

const ZH: Copy = {
  lang: "zh-CN",
  title: "Ratchet Studio",
  lede: "账本到底说了什么：每条 entry、每次 tick、每个审计指标，都用 CLI 读的同一份数据渲染。这里不是第二个真相来源。",
  sourceNote: "下面每个数字都来自同一棵工作树上的 `ratchet audit --offline --json` 与 `ratchet ledger lint --json`；页脚给了重跑命令。",
  nav: { state: "状态", rules: "条目", candidates: "候选", ticks: "Tick", audit: "审计" },
  state: {
    heading: "状态",
    repo: "仓库",
    reviewMode: "复核模式",
    secondWriter: "第二写者",
    secondWriterYes: "有——不止一个 owner handle",
    secondWriterNo: "没有——所有分片都由同一个 owner handle 持有",
    ownerHandles: "Owner handles",
    schema: "账本 schema",
    lastTick: "最近一次 tick",
    lastTickNone: "还没有 tick 报告",
    counts: "账本",
    words: { entries: "条目", promoted: "已晋升", candidates: "候选", rules: "规则", guards: "守卫", shards: "分片" },
    session: "会话预算",
    shardBudget: "分片预算",
    shard: "分片",
    lines: "行数",
    bytes: "字节",
    entries: "条目",
    over: "超预算",
    within: "在预算内",
  },
  rules: {
    heading: "条目",
    filter: "按文本过滤条目",
    entry: "条目",
    basis: "复核来源",
    shard: "分片 / class",
    severity: "严重度",
    evidence: "证据",
    sunset: "退役日期",
    guard: "守卫",
    noGuard: "没有守卫测试覆盖",
    none: "—",
    empty: "账本里还没有条目。",
  },
  basis: {
    second: "第二方",
    agent: "agent 复核——不是第二个人",
    self: "自记录",
    none: "未晋升",
  },
  candidates: {
    heading: "候选",
    empty: "没有候选条目；没有东西在等晋升决定。",
    entry: "条目",
    dates: "不同日期数",
    missing: "晋升还缺什么",
    lastTick: "最近看到它的 tick",
    none: "—",
    s1: "现在就可晋升（S1 + 证据）",
    moreDates: (n: number) => `还缺 ${n} 个不同日期`,
  },
  ticks: {
    heading: "Tick",
    empty: "docs/ticks/*.json 下还没有已提交的 tick 报告。",
    tick: "Tick",
    window: "实际扫描窗口",
    findings: "发现",
    newCandidates: "新候选",
    skipped: "跳过",
    coverage: "覆盖率",
    drift: "与上一次的漂移",
    errors: "源错误",
    noErrors: "无",
  },
  audit: {
    heading: "审计",
    metric: "指标",
    value: "值",
    status: "状态",
    sources: "数据源",
    command: "重算命令",
    gaps: "未覆盖项",
    none: "无",
  },
  honesty: {
    all: (n: number) => `${n} 条 entry 全部有第二方复核。`,
    some: (missing: number, total: number, self: number, agent: number) =>
      `${total} 条里有 ${missing} 条没有第二方复核（${self} 条自记录，${agent} 条 agent 复核）。`,
  },
  violations: {
    heading: "Lint 发现",
    empty: "账本满足所有 lint 规则。",
    code: "错误码",
    severity: "级别",
    message: "消息",
    path: "路径",
  },
  footer: {
    builtBy: `由 ratchet ${VERSION} 从工作树生成。`,
    offline: "没有网络请求，没有外部样式或脚本；证据链接只是在新标签页打开 GitHub。",
    commands: "重建这一页",
  },
};

const COPY: Record<StudioLang, Copy> = { en: EN, zh: ZH };

function esc(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function hrefFor(evidence: StudioEvidence): string | null {
  const repo = evidence.repo;
  const owner = repo.includes("/") ? repo : "2982136527/ratchet";
  switch (evidence.type) {
    case "commit":
      return evidence.sha === null ? null : `https://github.com/${owner}/commit/${evidence.sha}`;
    case "pr":
      return evidence.number === null ? null : `https://github.com/${owner}/pull/${evidence.number}`;
    case "issue":
      return evidence.number === null ? null : `https://github.com/${owner}/issues/${evidence.number}`;
    case "release":
      return evidence.tag === null ? null : `https://github.com/${owner}/releases/tag/${evidence.tag}`;
    case "check_run": {
      const id = evidence.run_id ?? (evidence.number === null ? null : String(evidence.number));
      return id === null ? null : `https://github.com/${owner}/actions/runs/${id}`;
    }
    default:
      return null;
  }
}

function evidenceLabel(evidence: StudioEvidence): string {
  if (evidence.type === "file") return `file ${evidence.path ?? "—"}:${evidence.line ?? "—"}`;
  if (evidence.type === "command") return `command ${evidence.command ?? "—"} (exit ${evidence.exit_code ?? "?"})`;
  const target =
    evidence.sha ?? evidence.number ?? evidence.tag ?? evidence.run_id ?? "—";
  return `${evidence.type} ${evidence.repo}#${target}`.replace(/#—$/, "");
}

function percent(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function metricValue(metric: { value: number | null; unit: string }): string {
  if (metric.value === null) return "—";
  if (metric.unit === "ratio") return percent(metric.value);
  if (metric.unit === "bytes") return `${metric.value} B`;
  return String(metric.value);
}

function basisClass(basis: StudioEntry["review_basis"]): string {
  if (basis === "second-party") return "ok";
  if (basis === "agent" || basis === "self") return "warn";
  return "muted";
}

function renderEntries(snapshot: StudioSnapshot, copy: Copy): string {
  if (snapshot.entries.length === 0) return `<p class="empty">${esc(copy.rules.empty)}</p>`;
  const rows = snapshot.entries
    .map((entry) => {
      const basis = entry.review_basis === null ? copy.basis.none : copy.basis[entry.review_basis === "second-party" ? "second" : entry.review_basis];
      const who =
        entry.review_basis === "second-party" && entry.reviewed_by !== null
          ? ` · ${esc(entry.reviewed_by)}`
          : entry.review_basis === "agent" && entry.verified_by !== null
            ? ` · ${esc(entry.verified_by)}`
            : "";
      const evidence = entry.evidence
        .map((item) => {
          const href = hrefFor(item);
          const label = esc(evidenceLabel(item));
          return href === null ? `<span>${label}</span>` : `<a href="${esc(href)}" rel="noreferrer">${label}</a>`;
        })
        .join("");
      const guard =
        entry.guard === null
          ? `<span class="muted">${esc(copy.rules.noGuard)}</span>`
          : `<span class="ok">${esc(entry.guard.id)} · ${esc(entry.guard.status)}</span>`;
      return `<tr data-row>
  <td><code>${esc(entry.id)}</code><p class="statement">${esc(entry.statement)}</p></td>
  <td><span class="chip ${basisClass(entry.review_basis)}">${esc(basis)}</span>${who}<p class="muted">${esc(entry.state)}</p></td>
  <td>${esc(entry.shard)}<br><code class="muted">${esc(entry.class_key)}</code></td>
  <td><span class="sev sev-${esc(entry.severity)}">${esc(entry.severity)}</span></td>
  <td><div class="evidence">${evidence}</div></td>
  <td>${esc(entry.sunset_at ?? copy.rules.none)}</td>
  <td>${guard}</td>
</tr>`;
    })
    .join("\n");
  return `<div class="toolbar"><input data-filter type="search" placeholder="${esc(copy.rules.filter)}" aria-label="${esc(copy.rules.filter)}"></div>
<table class="grid">
<thead><tr><th>${esc(copy.rules.entry)}</th><th>${esc(copy.rules.basis)}</th><th>${esc(copy.rules.shard)}</th><th>${esc(copy.rules.severity)}</th><th>${esc(copy.rules.evidence)}</th><th>${esc(copy.rules.sunset)}</th><th>${esc(copy.rules.guard)}</th></tr></thead>
<tbody>
${rows}
</tbody></table>`;
}

function renderCandidates(snapshot: StudioSnapshot, copy: Copy): string {
  if (snapshot.candidates.length === 0) return `<p class="empty">${esc(copy.candidates.empty)}</p>`;
  const rows = snapshot.candidates
    .map((candidate) => {
      const missing = candidate.s1_eligible
        ? copy.candidates.s1
        : candidate.dates >= candidate.required_dates
          ? copy.candidates.s1
          : copy.candidates.moreDates(candidate.required_dates - candidate.dates);
      return `<tr data-row>
  <td><code>${esc(candidate.id)}</code><p class="statement">${esc(candidate.statement)}</p><p class="muted">${esc(candidate.shard)} · <code>${esc(candidate.class_key)}</code></p></td>
  <td><span class="sev sev-${esc(candidate.severity)}">${esc(candidate.severity)}</span></td>
  <td>${candidate.dates}</td>
  <td>${esc(missing)}</td>
  <td>${esc(candidate.last_tick ?? copy.candidates.none)}</td>
</tr>`;
    })
    .join("\n");
  return `<table class="grid">
<thead><tr><th>${esc(copy.candidates.entry)}</th><th>${esc(copy.rules.severity)}</th><th>${esc(copy.candidates.dates)}</th><th>${esc(copy.candidates.missing)}</th><th>${esc(copy.candidates.lastTick)}</th></tr></thead>
<tbody>
${rows}
</tbody></table>`;
}

function renderTicks(snapshot: StudioSnapshot, copy: Copy): string {
  if (snapshot.ticks.length === 0) return `<p class="empty">${esc(copy.ticks.empty)}</p>`;
  const rows = snapshot.ticks
    .map((tick: StudioTick) => {
      const skipped =
        tick.skipped.length === 0
          ? ""
          : `<details><summary>${tick.skipped.length} ${esc(copy.ticks.skipped)}</summary><ul>${tick.skipped
              .map(
                (item) =>
                  `<li><code>${esc(item.signal)}</code> ${esc(item.class_key)}${item.entry_id === null ? "" : ` <code>${esc(item.entry_id)}</code>`} — ${esc(item.codes.join(", "))}</li>`,
              )
              .join("")}</ul></details>`;
      const errors =
        tick.errors.length === 0
          ? esc(copy.ticks.noErrors)
          : tick.errors.map((item) => `${esc(item.source)}: ${esc(item.code)}`).join(", ");
      return `<tr>
  <td><code>${esc(tick.tick_id)}</code><p class="muted">${esc(tick.status)}</p></td>
  <td><code>${esc(tick.from)}</code><br><code>${esc(tick.to)}</code></td>
  <td>${tick.findings}</td>
  <td>${tick.new_candidates}</td>
  <td>${tick.skipped_candidates}${skipped}</td>
  <td>${percent(tick.coverage)}</td>
  <td>${tick.drift_hours === null ? esc(copy.candidates.none) : `${tick.drift_hours} h`}</td>
  <td>${errors}</td>
</tr>`;
    })
    .join("\n");
  return `<table class="grid">
<thead><tr><th>${esc(copy.ticks.tick)}</th><th>${esc(copy.ticks.window)}</th><th>${esc(copy.ticks.findings)}</th><th>${esc(copy.ticks.newCandidates)}</th><th>${esc(copy.ticks.skipped)}</th><th>${esc(copy.ticks.coverage)}</th><th>${esc(copy.ticks.drift)}</th><th>${esc(copy.ticks.errors)}</th></tr></thead>
<tbody>
${rows}
</tbody></table>`;
}

function renderAudit(snapshot: StudioSnapshot, copy: Copy): string {
  const command = `${snapshot.audit.command.command} ${snapshot.audit.command.args}`;
  const rows = snapshot.audit.metrics
    .map(
      (metric) => `<tr>
  <td><code>${esc(metric.id)}</code></td>
  <td>${esc(metricValue(metric))}</td>
  <td><span class="chip ${metric.status === "ok" ? "ok" : metric.status === "warn" ? "warn" : "muted"}">${esc(metric.status)}</span></td>
  <td>${metric.numerator === null || metric.denominator === null ? "—" : `${metric.numerator} / ${metric.denominator}`}</td>
  <td>${esc(metric.sources.join(", "))}</td>
  <td><code>${esc(command)}</code></td>
</tr>`,
    )
    .join("\n");
  const gaps =
    snapshot.audit.gaps.length === 0
      ? esc(copy.audit.none)
      : snapshot.audit.gaps.map((gap) => `${esc(gap.metric)}: ${esc(gap.reason)}`).join("<br>");
  return `<p class="muted">${esc(copy.audit.gaps)}: ${gaps}</p>
<table class="grid">
<thead><tr><th>${esc(copy.audit.metric)}</th><th>${esc(copy.audit.value)}</th><th>${esc(copy.audit.status)}</th><th>n / d</th><th>${esc(copy.audit.sources)}</th><th>${esc(copy.audit.command)}</th></tr></thead>
<tbody>
${rows}
</tbody></table>`;
}

function renderViolations(snapshot: StudioSnapshot, copy: Copy): string {
  if (snapshot.violations.length === 0) return `<p class="empty">${esc(copy.violations.empty)}</p>`;
  const rows = snapshot.violations
    .map(
      (item) => `<tr>
  <td><code>${esc(item.code)}</code></td>
  <td><span class="chip ${item.severity === "error" ? "bad" : "warn"}">${esc(item.severity)}</span></td>
  <td>${esc(item.message)}</td>
  <td><code class="muted">${esc(item.path)}</code></td>
</tr>`,
    )
    .join("\n");
  return `<table class="grid">
<thead><tr><th>${esc(copy.violations.code)}</th><th>${esc(copy.violations.severity)}</th><th>${esc(copy.violations.message)}</th><th>${esc(copy.violations.path)}</th></tr></thead>
<tbody>
${rows}
</tbody></table>`;
}

const CSS = `
:root {
  color-scheme: light;
  --bg: #fbfbfa; --panel: #ffffff; --ink: #1f2328; --muted: #59636e; --line: #d1d9e0;
  --ok: #1a7f37; --ok-bg: #e6f4ea; --warn: #9a6700; --warn-bg: #fff4d6; --bad: #cf222e; --bad-bg: #ffebe9;
  --accent: #0b5cad;
  font-family: ui-sans-serif, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); line-height: 1.5; }
.wrap { max-width: 1180px; margin: 0 auto; padding: 0 20px; }
header.top { padding: 40px 0 24px; border-bottom: 1px solid var(--line); }
.eyebrow { margin: 0 0 8px; color: var(--muted); font-size: 13px; letter-spacing: 0.04em; text-transform: uppercase; }
h1 { margin: 0 0 8px; font-size: 34px; letter-spacing: -0.01em; }
.lede { max-width: 820px; margin: 0 0 14px; color: var(--muted); }
.source { margin: 0; color: var(--muted); font-size: 13px; }
.honesty { margin: 14px 0 0; padding: 10px 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); font-weight: 600; }
.honesty.ok { border-color: var(--ok); background: var(--ok-bg); color: var(--ok); }
.honesty.warn { border-color: var(--warn); background: var(--warn-bg); color: var(--warn); }
nav.toc { position: sticky; top: 0; z-index: 2; background: rgba(251,251,250,0.95); border-bottom: 1px solid var(--line); backdrop-filter: blur(4px); }
nav.toc .wrap { display: flex; gap: 18px; overflow-x: auto; padding-top: 10px; padding-bottom: 10px; }
nav.toc a { color: var(--muted); text-decoration: none; font-size: 14px; white-space: nowrap; }
nav.toc a:hover, nav.toc a:focus { color: var(--accent); text-decoration: underline; }
main { padding: 28px 0 40px; }
section { margin: 0 0 42px; }
h2 { font-size: 22px; margin: 0 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
h3 { font-size: 15px; margin: 20px 0 8px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
dl.kv { display: grid; grid-template-columns: minmax(160px, 240px) 1fr; gap: 6px 18px; margin: 0 0 8px; }
dl.kv dt { color: var(--muted); }
dl.kv dd { margin: 0; }
table.grid { width: 100%; border-collapse: collapse; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; display: table; }
table.grid th, table.grid td { text-align: left; vertical-align: top; padding: 10px 12px; border-bottom: 1px solid var(--line); font-size: 14px; }
table.grid th { background: #f3f5f7; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
table.grid tr:last-child td { border-bottom: 0; }
table.grid tr[hidden] { display: none; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; background: #f3f5f7; padding: 1px 5px; border-radius: 4px; }
a { color: var(--accent); }
.statement { margin: 4px 0 0; max-width: 46ch; }
.muted { color: var(--muted); }
.chip { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); background: #f3f5f7; }
.chip.ok { color: var(--ok); background: var(--ok-bg); border-color: var(--ok); }
.chip.warn { color: var(--warn); background: var(--warn-bg); border-color: var(--warn); }
.chip.bad { color: var(--bad); background: var(--bad-bg); border-color: var(--bad); }
.sev { font-weight: 700; font-size: 12px; }
.sev-S1 { color: var(--bad); }
.sev-S2 { color: var(--warn); }
.sev-S3 { color: var(--muted); }
.evidence { display: flex; flex-direction: column; gap: 2px; max-width: 40ch; }
.toolbar { margin: 0 0 10px; }
.toolbar input { width: min(420px, 100%); padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); font: inherit; }
.empty { color: var(--muted); background: var(--panel); border: 1px dashed var(--line); border-radius: 8px; padding: 14px; }
details summary { cursor: pointer; color: var(--accent); }
footer { border-top: 1px solid var(--line); padding: 22px 0 40px; color: var(--muted); font-size: 13px; }
footer code { display: block; margin-top: 6px; }
@media (max-width: 760px) {
  table.grid { display: block; overflow-x: auto; }
  dl.kv { grid-template-columns: 1fr; }
}
`;

const SCRIPT = `(() => {
  const input = document.querySelector("[data-filter]");
  if (!(input instanceof HTMLInputElement)) return;
  const rows = [...document.querySelectorAll("tr[data-row]")];
  input.addEventListener("input", () => {
    const query = input.value.trim().toLowerCase();
    for (const row of rows) {
      row.hidden = query.length > 0 && !(row.textContent || "").toLowerCase().includes(query);
    }
  });
})();`;

export function renderStudio(snapshot: StudioSnapshot, lang: StudioLang = "en"): string {
  const copy = COPY[lang] ?? EN;
  const total = snapshot.counts.entries;
  const missing = snapshot.review.self + snapshot.review.agent;
  const honesty =
    missing === 0
      ? { text: copy.honesty.all(total), tone: "ok" }
      : { text: copy.honesty.some(missing, total, snapshot.review.self, snapshot.review.agent), tone: "warn" };
  const lastTick = snapshot.state.last_tick === null ? copy.state.lastTickNone : `${snapshot.state.last_tick.tick_id} · ${snapshot.state.last_tick.to}`;
  const shards = snapshot.state.shards
    .map(
      (shard) => `<tr>
  <td><code>${esc(shard.name)}</code><p class="muted">${esc(shard.path)}</p></td>
  <td>${shard.lines} / ${shard.line_limit}</td>
  <td>${shard.bytes} / ${shard.byte_limit}</td>
  <td>${shard.entries}</td>
  <td>${shard.lines > shard.line_limit || shard.bytes > shard.byte_limit ? `<span class="chip bad">${esc(copy.state.over)}</span>` : `<span class="chip ok">${esc(copy.state.within)}</span>`}</td>
</tr>`,
    )
    .join("\n");
  const auditSummary = `${snapshot.audit.command.command} ${snapshot.audit.command.args}`;

  return `<!doctype html>
<html lang="${esc(copy.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(copy.title)} · ${esc(snapshot.repo)}</title>
<style>${CSS}</style>
</head>
<body>
<header class="top"><div class="wrap">
  <p class="eyebrow">${esc(snapshot.repo)} · ${esc(snapshot.generated_by)}</p>
  <h1>${esc(copy.title)}</h1>
  <p class="lede">${esc(copy.lede)}</p>
  <p class="honesty ${honesty.tone}" data-testid="honesty">${esc(honesty.text)}</p>
  <p class="source">${esc(copy.sourceNote)}</p>
</div></header>
<nav class="toc"><div class="wrap">
  <a href="#state">${esc(copy.nav.state)}</a>
  <a href="#rules">${esc(copy.nav.rules)}</a>
  <a href="#candidates">${esc(copy.nav.candidates)}</a>
  <a href="#ticks">${esc(copy.nav.ticks)}</a>
  <a href="#audit">${esc(copy.nav.audit)}</a>
</div></nav>
<main class="wrap">
<section id="state">
  <h2>${esc(copy.state.heading)}</h2>
  <dl class="kv">
    <dt>${esc(copy.state.repo)}</dt><dd>${esc(snapshot.repo)}</dd>
    <dt>${esc(copy.state.reviewMode)}</dt><dd><code>${esc(snapshot.config.review_mode)}</code></dd>
    <dt>${esc(copy.state.secondWriter)}</dt><dd>${esc(snapshot.state.second_writer ? copy.state.secondWriterYes : copy.state.secondWriterNo)}</dd>
    <dt>${esc(copy.state.ownerHandles)}</dt><dd>${esc(snapshot.state.owner_handles.join(", ") || copy.rules.none)}</dd>
    <dt>${esc(copy.state.schema)}</dt><dd>${esc(snapshot.state.schema_version ?? copy.rules.none)}</dd>
    <dt>${esc(copy.state.lastTick)}</dt><dd>${esc(lastTick)}</dd>
    <dt>${esc(copy.state.counts)}</dt><dd>${esc(copy.state.words.entries)}: ${total} · ${esc(copy.state.words.promoted)}: ${snapshot.counts.promoted} · ${esc(copy.state.words.candidates)}: ${snapshot.counts.candidates} · ${esc(copy.state.words.rules)}: ${snapshot.counts.rules} · ${esc(copy.state.words.guards)}: ${snapshot.counts.guards} · ${esc(copy.state.words.shards)}: ${snapshot.counts.shards}</dd>
    <dt>${esc(copy.state.session)}</dt><dd>${snapshot.state.session.lines} / ${snapshot.state.session.budget_lines} lines · ${snapshot.state.session.bytes} / ${snapshot.state.session.budget_bytes} bytes</dd>
  </dl>
  <h3>${esc(copy.state.shardBudget)}</h3>
  <table class="grid">
  <thead><tr><th>${esc(copy.state.shard)}</th><th>${esc(copy.state.lines)}</th><th>${esc(copy.state.bytes)}</th><th>${esc(copy.state.entries)}</th><th>${esc(copy.state.shardBudget)}</th></tr></thead>
  <tbody>
${shards}
  </tbody></table>
  <h3>${esc(copy.violations.heading)}</h3>
  ${renderViolations(snapshot, copy)}
</section>
<section id="rules">
  <h2>${esc(copy.rules.heading)}</h2>
  ${renderEntries(snapshot, copy)}
</section>
<section id="candidates">
  <h2>${esc(copy.candidates.heading)}</h2>
  ${renderCandidates(snapshot, copy)}
</section>
<section id="ticks">
  <h2>${esc(copy.ticks.heading)}</h2>
  ${renderTicks(snapshot, copy)}
</section>
<section id="audit">
  <h2>${esc(copy.audit.heading)}</h2>
  ${renderAudit(snapshot, copy)}
</section>
</main>
<footer><div class="wrap">
  <p>${esc(copy.footer.builtBy)} ${esc(copy.footer.offline)}</p>
  <p>${esc(copy.footer.commands)}:</p>
  <code>${esc(auditSummary)}</code>
  <code>${esc(snapshot.commands.lint.command)} ${esc(snapshot.commands.lint.args)}</code>
</div></footer>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
