// Warrantline dashboard export. Read-only snapshot derived from the local ledger.
// No network, JavaScript, external assets, or state-changing controls.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { computeGrowth } from './growth.js';
import { taskList } from './task.js';
import { next } from './next.js';
import { readLedger } from '../services/ledger.js';
import { replay } from '../core/ledger-replay.js';

function esc(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function statusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// Wrap ISO-looking timestamps in <time>; malformed ledger values remain escaped text.
function timeTag(ts: string): string {
  const iso = /^20\d{2}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(ts);
  return iso ? `<time datetime="${esc(ts)}">${esc(ts)}</time>` : esc(ts);
}

function taskRows(tasks: { id: string; title: string; status: string }[]): string {
  if (!tasks.length) return '<tr><td colspan="3" class="empty">No tasks recorded yet.</td></tr>';
  return tasks.map(t => `<tr><td class="mono">${esc(t.id)}</td><td>${esc(t.title || '(untitled)')}</td><td><span class="pill ${esc(t.status)}">${esc(statusLabel(t.status))}</span></td></tr>`).join('');
}

function eventRows(events: { id: string; ts: string; type: string; task?: string; verdict?: string }[]): string {
  if (!events.length) return '<p class="muted">No ledger activity yet.</p>';
  return events.slice(-12).reverse().map(e => `<div class="event"><span class="event-dot" aria-hidden="true"></span><div><strong>${esc(statusLabel(e.type))}</strong><p>${esc(e.task ?? 'Project event')}${e.verdict ? ` · ${esc(e.verdict)}` : ''}</p><small>${timeTag(e.ts)} · ${esc(e.id)}</small></div></div>`).join('');
}

function workerRows(workers: { worker: string; accepted: number; rejected: number; failed_runs: number }[]): string {
  if (!workers.length) return '<p class="muted">Worker attribution appears after lease activity is recorded.</p>';
  return workers.map(w => `<div class="worker-row"><div><strong>${esc(w.worker)}</strong><small>${w.accepted} accepted · ${w.rejected} rejected · ${w.failed_runs} failed checks</small></div><span class="score">${w.accepted * 10 - w.rejected * 5 - w.failed_runs}</span></div>`).join('');
}

const CSS = `
:root{color-scheme:light;--ink:#20212a;--muted:#666876;--line:#e7e7ed;--paper:#f5f5f8;--panel:#fff;--violet:#7657d6;--violet-deep:#6a4fc7;--violet-soft:#f0ebff;--blue:#eaf2ff;--teal:#e6f6f1;--amber:#fff4df;--red:#fff0ef}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:inherit;text-decoration:none}.skip{position:absolute;left:-9999px}.skip:focus{position:fixed;top:10px;left:10px;z-index:10;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px;color:var(--violet-deep);font-weight:650}a:focus-visible{outline:2px solid var(--violet);outline-offset:2px}
.shell{max-width:1600px;margin:auto;padding:22px;display:grid;grid-template-columns:205px minmax(0,1fr) 270px;gap:18px;min-height:100vh}
.sidebar,.panel,.metric,.topbar{background:var(--panel);border:1px solid var(--line);border-radius:13px}
.sidebar{padding:20px 14px;display:flex;flex-direction:column;gap:24px}.brand{font-weight:750;font-size:18px;letter-spacing:-.04em}.brand span{color:var(--violet)}.eyebrow{font-size:10px;text-transform:uppercase;letter-spacing:.12em;color:var(--muted);font-weight:700;margin:0 8px 8px}
.nav{display:grid;gap:4px}.nav a{padding:9px 10px;border-radius:8px;color:#626472}.nav a.active,.nav a:hover{background:var(--violet-soft);color:var(--violet-deep);font-weight:650}.sidebar-foot{margin-top:auto;padding:12px;border-radius:9px;background:#f7f5fc;color:#6d6487;font-size:12px}
main{min-width:0}.topbar{padding:16px 20px;display:flex;align-items:center;justify-content:space-between;margin-bottom:16px}.topbar h1{font-size:19px;letter-spacing:-.03em;margin:0}.sub{color:var(--muted);font-size:12px;margin-top:3px}.live{display:flex;align-items:center;gap:7px;font-size:11px;color:#27836d}.dot{width:7px;height:7px;border-radius:50%;background:#36b58b}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:16px}.metric{padding:14px 15px;min-width:0}.metric .label{font-size:11px;color:var(--muted)}.metric .value{font-size:25px;font-weight:720;letter-spacing:-.05em;margin-top:5px;font-variant-numeric:tabular-nums}.metric .hint{font-size:10px;color:var(--muted);margin-top:3px}
.panel{padding:17px 18px;margin-bottom:14px}.panel-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}.panel h2{font-size:13px;margin:0;letter-spacing:-.01em}.panel-head small{font-size:10px;color:var(--muted)}
table{border-collapse:collapse;width:100%;font-size:12px}th{text-align:left;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.06em;font-weight:650;padding:8px;border-bottom:1px solid var(--line)}td{padding:10px 8px;border-bottom:1px solid #f0f0f3;overflow-wrap:anywhere}tr:last-child td{border-bottom:0}.mono{font-family:ui-monospace,SFMono-Regular,monospace;font-size:11px;color:#676579}
.pill{display:inline-block;padding:3px 7px;border-radius:5px;font-size:10px;font-weight:650;background:#f0f0f3;color:#666}.pill.done,.pill.accepted{background:var(--teal);color:#287b65}.pill.ready,.pill.in_review{background:var(--blue);color:#426db1}.pill.blocked,.pill.needs_work,.pill.rejected{background:var(--red);color:#b44f49}.pill.assigned{background:var(--violet-soft);color:var(--violet-deep)}
.right{display:flex;flex-direction:column;gap:14px}.right .panel{margin:0}.next-card{background:linear-gradient(145deg,#f3efff,#fff);border:1px solid #e6ddff;border-radius:10px;padding:13px}.next-card strong{display:block;font-size:14px;margin:6px 0}.next-card p{font-size:11px;color:var(--muted);margin:0}.tag{font-size:9px;text-transform:uppercase;letter-spacing:.1em;color:var(--violet-deep);font-weight:750}
.event{display:flex;gap:10px;padding:9px 0;border-bottom:1px solid #f0f0f3}.event:last-child{border:0}.event-dot{width:7px;height:7px;border-radius:50%;background:#9b82e7;margin:6px 2px 0}.event strong{font-size:11px}.event p{font-size:11px;margin:2px 0;color:#555}.event small,.worker-row small{font-size:9px;color:var(--muted)}
.worker-row{display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid #f0f0f3}.worker-row:last-child{border:0}.worker-row strong{display:block;font-size:11px}.worker-row small{display:block;margin-top:2px}.score{font-size:12px;font-weight:700;color:var(--violet);font-variant-numeric:tabular-nums}
.muted,.empty{color:var(--muted);font-size:11px}.attention{background:var(--amber);border-color:#f1e4c5}.attention p{margin:4px 0;font-size:11px}.footnote{color:var(--muted);font-size:10px;text-align:center;padding:8px}
@media(max-width:1100px){.shell{grid-template-columns:175px minmax(0,1fr)}.right{grid-column:2;display:grid;grid-template-columns:1fr 1fr}.metrics{grid-template-columns:repeat(2,1fr)}}
@media(max-width:700px){.shell{display:flex;flex-direction:column;padding:12px}.sidebar{padding:12px;gap:12px}.nav{display:flex;flex-wrap:wrap}.nav a{padding:7px}.sidebar-foot{display:none}.right{display:flex}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.topbar{padding:13px}.topbar h1{font-size:16px}}
@media print{body{background:#fff}.shell{display:block;max-width:none;padding:0}.sidebar,.skip{display:none}.topbar{margin-bottom:12px}.right{display:grid;grid-template-columns:1fr 1fr;gap:12px}.right .panel{margin:0}.panel,.metric,.next-card{break-inside:avoid}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;

export async function dashboardHtml(repoRoot: string, opts: { out?: string } = {}): Promise<{ outputPath: string; sizeBytes: number }> {
  const [growth, tasks, scheduler, ledger] = await Promise.all([
    computeGrowth(repoRoot), taskList(repoRoot), next(repoRoot), readLedger(repoRoot),
  ]);
  const state = replay(ledger.events);
  const stale = [...state.claims.values()].filter(c => c.status === 'stale').length;
  const blocked = tasks.filter(t => t.status === 'blocked' || t.status === 'needs_work');
  const active = tasks.filter(t => ['assigned', 'in_review'].includes(t.status)).length;
  const open = tasks.filter(t => !['done', 'rejected'].includes(t.status)).length;
  const attention = blocked.length + stale + ledger.malformed.length;
  const head = growth.head_event_id || 'No ledger events';
  const nextCard = scheduler.pick
    ? `<span class="tag">Next eligible task</span><strong>${esc(scheduler.pick.id)} · ${esc(scheduler.pick.title)}</strong><p>Ready for dispatch. Warrantline still requires worker isolation and independent verification.</p>`
    : '<span class="tag">Scheduler</span><strong>No eligible task right now</strong><p>Review the queue and resolve dependencies or area conflicts.</p>';
  const attentionHtml = attention
    ? `<section class="panel attention" aria-labelledby="attention-h"><div class="panel-head"><h2 id="attention-h">Needs attention</h2><small>${attention} item(s)</small></div>${blocked.map(t => `<p><strong>${esc(t.id)}</strong> · ${esc(t.title)} — ${esc(statusLabel(t.status))}</p>`).join('')}${stale ? `<p>${stale} stale claim(s) need re-verification.</p>` : ''}${ledger.malformed.length ? `<p>${ledger.malformed.length} malformed ledger line(s) — inspect with wrrntline doctor.</p>` : ''}</section>`
    : '<section class="panel" aria-labelledby="attention-h"><div class="panel-head"><h2 id="attention-h">Needs attention</h2><small>Clear</small></div><p class="muted">No blocked tasks, stale claims or malformed ledger lines were found in this snapshot.</p></section>';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="description" content="Read-only control-centre snapshot derived from the local ledger. No JavaScript, no network."><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><meta name="generator" content="wrrntline dashboard"><meta name="theme-color" content="#f5f5f8"><title>Warrantline · Control Centre</title><style>${CSS}</style></head><body>
<a class="skip" href="#overview">Skip to main content</a>
<div class="shell">
<aside class="sidebar"><div class="brand">warrant<span>line</span></div><div><p class="eyebrow">Workspace</p><nav class="nav" aria-label="Workspace"><a class="active" href="#overview">Overview</a><a href="#queue">Task queue</a><a href="#activity">Activity</a><a href="#workers">Workers</a></nav></div><div><p class="eyebrow">System</p><nav class="nav" aria-label="System"><a href="#verification">Verification</a><a href="#attention">Needs attention</a></nav></div><div class="sidebar-foot">Local-first control centre<br>Read-only · Ledger-derived</div></aside>
<main id="overview" tabindex="-1"><header class="topbar"><div><h1>Control centre</h1><p class="sub">Verified work, execution state and operator attention</p></div><div class="live"><span class="dot" aria-hidden="true"></span>Snapshot generated</div></header>
<section class="metrics" aria-label="Key metrics"><article class="metric"><div class="label">Open tasks</div><div class="value">${open}</div><div class="hint">Not yet closed</div></article><article class="metric"><div class="label">In execution</div><div class="value">${active}</div><div class="hint">Assigned or in review</div></article><article class="metric"><div class="label">First-pass verification</div><div class="value">${Math.round(growth.first_pass_rate * 100)}%</div><div class="hint">${growth.verify.runs} verification runs</div></article><article class="metric"><div class="label">Accepted work</div><div class="value">${growth.totals.accepted}</div><div class="hint">Recorded in the ledger</div></article></section>
<div id="attention">${attentionHtml}</div>
<section class="panel" id="queue" aria-labelledby="queue-h"><div class="panel-head"><h2 id="queue-h">Task queue</h2><small>${tasks.length} recorded tasks</small></div><table><thead><tr><th scope="col">Task</th><th scope="col">Objective</th><th scope="col">State</th></tr></thead><tbody>${taskRows(tasks)}</tbody></table></section>
<section class="panel" id="activity" aria-labelledby="activity-h"><div class="panel-head"><h2 id="activity-h">Execution activity</h2><small>Latest ledger events</small></div>${eventRows(ledger.events as { id: string; ts: string; type: string; task?: string; verdict?: string }[])}</section>
<footer class="footnote">Ledger head: ${esc(head)} · Generated locally by wrrntline dashboard · Read-only snapshot</footer></main>
<aside class="right"><section class="panel" id="dispatch" aria-labelledby="dispatch-h"><div class="panel-head"><h2 id="dispatch-h">Dispatch</h2><small>Deterministic scheduler</small></div><div class="next-card">${nextCard}</div></section>
<section class="panel" id="verification" aria-labelledby="verification-h"><div class="panel-head"><h2 id="verification-h">Verification integrity</h2><small>Ledger-derived</small></div><div class="worker-row"><div><strong>Verified claims</strong><small>Claims recorded as verified</small></div><span class="score">${growth.claims.verified}</span></div><div class="worker-row"><div><strong>Stale claims</strong><small>Anchor files changed</small></div><span class="score">${growth.claims.stale}</span></div><div class="worker-row"><div><strong>Failed verification runs</strong><small>Not accepted as success</small></div><span class="score">${growth.verify.has_failures}</span></div><div class="worker-row"><div><strong>Malformed ledger lines</strong><small>Require doctor inspection</small></div><span class="score">${ledger.malformed.length}</span></div></section>
<section class="panel" id="workers" aria-labelledby="workers-h"><div class="panel-head"><h2 id="workers-h">Workers</h2><small>Lease-attributed outcomes</small></div>${workerRows(growth.workers)}</section>
<section class="panel" id="commands" aria-labelledby="commands-h"><div class="panel-head"><h2 id="commands-h">Operator commands</h2></div><p class="muted">This dashboard is intentionally read-only. Use the CLI for actions that change task, lease or verification state.</p><p class="mono">wrrntline next<br>wrrntline verify T-0001<br>wrrntline doctor</p></section></aside>
</div></body></html>`;
  const outPath = opts.out ? path.resolve(repoRoot, opts.out) : path.join(repoRoot, '.baton', 'dashboard.html');
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, html, 'utf8');
  return { outputPath: outPath, sizeBytes: Buffer.byteLength(html, 'utf8') };
}
