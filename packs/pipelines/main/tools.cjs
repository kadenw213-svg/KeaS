// The AI's tools for pipelines, in an ordinary chat, a background job and a project's Claude Code session (never in
// a pipeline's own step; a project session's pipelines are saved in that project's folder): one
// family in the registry (docs/contracts/stage2.md), on every engine. A pipeline is designed by talking: the chat
// interviews the person (the core's interview mode), and saves the design with pipeline_save once they say to build.
// Nothing here approves a pipeline: that is the person's click on its card or its map.
'use strict';

const when = (scope) => !!scope?.project || (!!scope?.tab && !scope.none && !scope.only && !scope.outside && !scope.file && !/^(pipeline|grade|brain):/.test(String(scope.tab)));
const money = (n) => (n >= 0.995 ? `$${n.toFixed(2)}` : n > 0 ? `${(n * 100).toFixed(n < 0.01 ? 1 : 0)}¢` : '$0');
const ago = (ms, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};

/** A pipeline in a few lines, for the AI. */
function lineOf(p, W) {
  const state = p.problem ? `can’t be read: ${p.problem}` : !p.approved ? (p.everApproved ? 'changed since it was approved: waits for the person’s approval' : 'not approved yet') : p.on ? `on${p.nextRun ? `, next ${new Date(p.nextRun).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}` : p.triggers.length ? 'approved, switched off' : 'approved (runs when asked)';
  const last = p.last ? `last run ${p.last.state} ${ago(p.last.startedAt)}${p.last.cost ? ` (${money(p.last.cost)})` : ''}` : 'never run';
  return `- “${p.name}”${p.project ? ` in ${p.project}` : ''}: ${p.about || 'no description'}\n  Starts: ${p.starts}. ${state}; ${last}; ${p.runs} run${p.runs === 1 ? '' : 's'}, ${money(p.cost.month)} in the last 30 days.\n  Steps: ${p.steps.map((s) => `${s.title} [${W[s.engine] || s.engine}${s.model ? ` ${s.model}` : ''}]`).join(' → ') || 'none'}${p.web ? `\n  Websites: ${p.web}` : ''}\n  Folder: ${p.dir}`;
}

/**
 * o: { F, list, get, resolve, save, setOn, runner(), engines(), chosen(), builder() }: the pack's own functions
 * (index.cjs), handed in so this file has no state.
 */
function records(o) {
  const { F } = o;
  const W = F.ENGINE_WORDS;
  // (A project's Claude Code session reaches only the pipelines in that project's folder: the folder is its token's,
  // never one it names.)
  const within = (ctx, dir) => {
    const root = ctx?.scope?.project ? String(ctx.scope.project) : '';
    if (!root) return true;
    const rel = require('path').relative(root, String(dir || ''));
    return !!rel && !rel.startsWith('..') && !require('path').isAbsolute(rel);
  };
  const mine = (ctx, name) => {
    const dir = o.resolve(name);
    if (!within(ctx, dir)) throw new Error('That pipeline isn’t in this project’s folder.');
    return dir;
  };
  const stepSchema = {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'A short id (a-z, digits, dashes). Keep a step’s id when changing it.' },
      title: { type: 'string', description: 'A few plain words the person sees on the map ("Find this week’s ideas")' },
      about: { type: 'string', description: 'One line for the map: what this step does' },
      instructions: { type: 'string', description: 'This step’s own instructions, complete: exactly what to do, the named sources, files or accounts to use, how to judge the result, the form the next step needs, and what to do when a source fails' },
      engine: { type: 'string', enum: F.ENGINES.filter(Boolean), description: 'The AI that runs this step. Left out: the AI the person chose in Kea' },
      model: { type: 'string', description: 'That AI’s model for this step (left out: its usual one)' },
      effort: { type: 'string', enum: F.EFFORTS },
      size: { type: 'string', enum: F.SIZES, description: 'How big the step is: sets its budget (default medium)' },
      after: { type: 'array', items: { type: 'string' }, description: 'The ids of the steps whose results this one needs (left out: the step before it)' }
    },
    required: ['title', 'instructions']
  };
  return [
    {
      id: 'pipeline_save',
      title: 'Save a pipeline',
      effect: 'write-local',
      tags: ['pipeline', 'automation', 'schedule', 'trigger', 'workflow', 'automate'],
      description:
        'Save a pipeline: work Kea runs by itself, on a schedule or trigger or when asked. A pipeline is a folder in the project: its instructions (like a skill), what starts it, its steps and which AI runs each. Design it with the person first: ask what decides the result (what starts it, the sources, what good output is, where results go, what it must never do), and for a pipeline that reads websites how it reads them (`web`), push back on a weak idea, and call this only once they say to build. Each step runs as its own background job with only the pipeline’s instructions, its own, and what the step before handed on: write instructions that stand alone and are specific (named sources, criteria, the output’s form), never a generic “find trends”. Use few steps: a new step only where another AI or a clean hand-over helps. After saving, the person approves it once on the card in the chat; it can’t run before that. To change a saved pipeline give `pipeline` and only the parts that change (a changed pipeline needs approving again).',
      input_schema: {
        type: 'object',
        properties: {
          pipeline: { type: 'string', description: 'To change one: its name or folder. Left out: a new pipeline' },
          name: { type: 'string', description: 'A short name ("Weekly news digest")' },
          about: { type: 'string', description: 'One or two sentences: what it does and what it makes' },
          instructions: { type: 'string', description: 'The pipeline’s instructions, given to every step: what it is for, who it is for, what good work looks like, the rules it keeps, what it must never do' },
          triggers: {
            type: 'array',
            description: 'What starts it by itself. None: it runs when asked.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: Object.keys(F.TRIGGERS) },
                title: { type: 'string', description: 'In words: "Every Monday at 9"' },
                config: { type: 'object', description: 'schedule: { every: "minutes"|"hours"|"day"|"week"|"cron", n? (every n minutes or hours), at?: "09:00" (day and week), days?: "mon,wed" or "mon-fri" (week), cron? }. folder: { folder, pattern? }. email-new: { mailbox: "gmail"|"outlook", from?, subject? }. calendar: { minutes }. gform: { formId }. gsheet: { sheetId }.' }
              },
              required: ['type']
            }
          },
          steps: { type: 'array', items: stepSchema, description: 'The steps in the order they run' },
          web: {
            type: 'object',
            description:
              'For a pipeline that reads websites: how it reads them, from what the person said. Kea’s browser tools keep to it for every step, and the person sees it on the card they approve. Give it whenever the pipeline collects pages from sites (listings, articles, video pages, search results); leave it out for a pipeline that reads no websites. If the person hasn’t said and it reads many pages from a site, ask them once: follow the sites’ robots.txt or read the pages regardless, and how fast. Not part of this, for any pipeline: Kea never solves a “prove you’re human” check, never passes as another browser and never gets around a block; a block is said in the run.',
            properties: {
              robots: { type: 'boolean', description: 'true: skip a page the site’s robots.txt asks programs not to read, and say so in the run. false: read the pages the pipeline needs whatever robots.txt says' },
              pace: { type: 'number', description: 'Seconds to wait between two pages from one site (0 to 60). 0: no pause. A couple of seconds is easy on a site; 0 when the person wants it as fast as it goes' }
            }
          },
          tools: { type: 'array', items: { type: 'string' }, description: 'Saved tools (save_tool) this pipeline uses, by id: they travel with it to another PC' },
          build: { type: 'string', description: 'What still has to be built for it (scripts in its folder, a saved tool): a background job builds it on the builder AI while you keep talking' },
          project: { type: 'string', description: 'Another project by name (default: this chat’s project)' }
        }
      },
      run(input, ctx) {
        const chat = String(ctx?.chat || ctx?.scope?.tab || '');
        // (A project's session: its pipelines are kept in that project's folder, whatever it names.)
        if (ctx?.scope?.project && input?.pipeline) mine(ctx, input.pipeline);
        const r = o.save(ctx?.scope?.project ? { ...(input || {}), project: String(ctx.scope.project) } : input || {}, { chat });
        const p = r.pipeline;
        const row = o.get(p.dir);
        const lines = [
          `${r.created ? 'Saved' : r.same ? 'Nothing changed in' : 'Changed'} “${p.name}” in ${p.dir}.`,
          `Starts: ${F.triggerWords(p)}. Steps: ${F.order(p.steps).map((s) => `${s.title} [${W[s.engine] || s.engine}${s.model ? ` ${s.model}` : ''}]`).join(' → ')}.`
        ];
        if (F.webWords(p)) lines.push(`Websites: ${F.webWords(p)}.`);
        if (r.job) lines.push(`Building what it needs in the background (job ${r.job.id}, on ${W[r.job.engine] || r.job.engine}); it reports here.`);
        lines.push(row.approved ? 'It is approved as it is.' : 'It can’t run yet: the person approves it once, with the card that is now in the chat (or on its map). Tell them in a sentence what it will do and ask them to approve it there; you can’t approve it.');
        return lines.join('\n');
      }
    },
    {
      id: 'pipeline_list',
      title: 'List the pipelines',
      effect: 'read',
      tags: ['pipeline', 'automation', 'schedule', 'dashboard'],
      description: 'Every pipeline on this PC: what it does, what starts it, whether it is approved and on, its last run and what it cost; and which AIs a step can name.',
      input_schema: { type: 'object', properties: {} },
      run(_input, ctx) {
        const all = o.list().filter((p) => within(ctx, p.dir));
        const c = o.chosen();
        const b = o.builder();
        return [`${all.length} pipeline${all.length === 1 ? '' : 's'}.`, ...all.map((p) => lineOf(p, W)), '', `The AIs a step can name: ${o.engines().join(', ')}. The person’s chosen AI: ${c.engine}${c.model ? ` (${c.model})` : ''}. What a pipeline needs is built on: ${b.engine}${b.model ? ` (${b.model})` : ''}.`].join('\n');
      }
    },
    {
      id: 'pipeline_read',
      title: 'Read a pipeline',
      effect: 'read',
      tags: ['pipeline', 'automation'],
      description: 'One pipeline whole: its description, its instructions and each step’s, the files in its folder, and its last runs with what each step did and cost. With `run`, that run’s steps.',
      input_schema: { type: 'object', properties: { pipeline: { type: 'string', description: 'Its name or folder' }, run: { type: 'string', description: 'A run id, for its steps' } }, required: ['pipeline'] },
      run(input, ctx) {
        const p = o.get(mine(ctx, input.pipeline));
        if (p.problem) return `“${p.name}” can’t be read: ${p.problem}`;
        const runLine = (r) => `- ${r.id}: ${r.state}, started ${ago(r.startedAt)} by ${r.triggerTitle || 'the person'}${r.cost ? `, ${money(r.cost)}` : ''}${r.error ? `. ${r.error}` : ''}`;
        if (input.run) {
          const r = p.runList.find((x) => x.id === String(input.run));
          if (!r) return `“${p.name}” has no run ${input.run}. Its runs: ${p.runList.map((x) => x.id).join(', ') || 'none'}.`;
          return [runLine(r), ...r.steps.map((s) => `  ${s.title} [${W[s.engine] || s.engine}${s.model ? ` ${s.model}` : ''}]: ${s.state}${s.note ? ` (${s.note})` : ''}${s.cost ? `, ${money(s.cost)}` : ''}${s.error ? `. ${s.error}` : s.result ? `\n    ${String(s.result).replace(/\n/g, '\n    ')}` : ''}`)].join('\n').slice(0, 12000);
        }
        return [
          lineOf(p, W),
          '',
          '## Instructions (PIPELINE.md)',
          p.guide,
          ...p.steps.map((s) => `\n## Step “${s.title}” (id ${s.id}; ${W[s.engine] || s.engine}${s.model ? ` ${s.model}` : ''}${s.after?.length ? `; after ${s.after.join(', ')}` : ''})\n${p.stepText[s.id] || ''}`),
          '',
          p.triggers.length ? `## What starts it\n${p.triggers.map((t) => `- ${t.title} (${t.type})${t.note ? `: ${t.note}` : ''}${t.lastError ? `. Problem: ${t.lastError}` : ''}`).join('\n')}` : '',
          p.files.length ? `## Other files in its folder\n${p.files.slice(0, 60).join('\n')}` : '',
          p.runList.length ? `## Last runs\n${p.runList.slice(0, 8).map(runLine).join('\n')}` : ''
        ]
          .filter((l) => l !== '')
          .join('\n')
          .slice(0, 24000);
      }
    },
    {
      id: 'pipeline_run',
      title: 'Run a pipeline',
      effect: 'write-local',
      tags: ['pipeline', 'automation', 'run', 'start'],
      description: 'Run an approved pipeline now. Its steps are background jobs: they report in this chat, and the result arrives when the last one ends. A pipeline the person hasn’t approved as it is now can’t run. `input`: what this run should work on, when the pipeline expects something (a topic, a file’s path).',
      input_schema: { type: 'object', properties: { pipeline: { type: 'string', description: 'Its name or folder' }, input: { type: 'string' } }, required: ['pipeline'] },
      run(input, ctx) {
        const dir = mine(ctx, input.pipeline);
        const r = o.runner().start(dir, { chat: String(ctx?.chat || ctx?.scope?.tab || ''), items: input.input ? String(input.input) : null });
        return `Started “${r.name}” (run ${r.id}): ${r.steps.length} step${r.steps.length === 1 ? '' : 's'}. Each step reports in this chat as a background job; pipeline_read with this run shows how it went.`;
      }
    },
    {
      id: 'pipeline_stop',
      title: 'Stop a pipeline’s run',
      effect: 'write-local',
      tags: ['pipeline', 'stop'],
      description: 'Stop a run that is going (its id from pipeline_run or pipeline_read). The steps after the one that is running don’t start.',
      input_schema: { type: 'object', properties: { run: { type: 'string' } }, required: ['run'] },
      run(input, ctx) {
        const r = o.runner().get(String(input.run || ''));
        if (r && !within(ctx, r.dir)) throw new Error('That run isn’t of a pipeline in this project’s folder.');
        return o.runner().stop(String(input.run || '')) ? 'Stopped.' : 'That run isn’t going.';
      }
    },
    {
      id: 'pipeline_switch',
      title: 'Turn a pipeline on or off',
      effect: 'write-local',
      tags: ['pipeline', 'schedule', 'trigger', 'on', 'off', 'pause'],
      description: 'Turn a pipeline’s triggers on or off (on: it starts by itself on its schedule or trigger). Only an approved pipeline can be turned on.',
      input_schema: { type: 'object', properties: { pipeline: { type: 'string' }, on: { type: 'boolean' } }, required: ['pipeline', 'on'] },
      run(input, ctx) {
        const row = o.setOn(mine(ctx, input.pipeline), input.on === true);
        return row.on ? `“${row.name}” is on${row.nextRun ? `: next run ${new Date(row.nextRun).toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' })}` : ''}.` : `“${row.name}” is off.`;
      }
    }
  ];
}

module.exports = { records, when, lineOf, money };
