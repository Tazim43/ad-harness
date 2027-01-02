import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { main } from '../src/cli.js';
import { ClaudeModel } from '../src/models/claude.js';
import { createProvider } from '../src/models/index.js';
import { ProviderError, RequestRefusedError, type ModelProvider, type ModelRequest } from '../src/models/types.js';
import { SEARCH_SHARE, TOPICS } from '../src/research.js';
import type { PlanState } from '../src/state.js';
import { TerminalUi } from '../src/ui.js';
import { runFlow } from '../src/flow.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import {
  APPROVE, BUYERS, FACTS, factsWith, ID, planAt as newPlan, playbooks, replies, REVIEW, strategyReply,
} from './plan-fixtures.js';

let temp: string;
const plans: string[] = [];
const home = process.cwd();
// Nothing here may depend on the keys, the settings or the home folder of this computer.
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'cli-'));
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('ANTHROPIC_')) vi.stubEnv(name, undefined);
  }
  vi.stubEnv('HOME', join(temp, 'home'));
  vi.stubEnv('XDG_CONFIG_HOME', join(temp, 'config'));
  vi.stubEnv('ANTHROPIC_CONFIG_DIR', join(temp, 'anthropic'));
});
afterEach(async () => {
  process.chdir(home);
  vi.unstubAllEnvs();
  for (const folder of [temp, ...plans.splice(0)]) await rm(folder, { recursive: true, force: true });
});
const marker = () => join(temp, 'config', 'ad-expert', 'provider-notice-shown');

async function planAt(more: Partial<PlanState> = {}) {
  const plan = await newPlan(more);
  plans.push(plan.root);
  return plan;
}
const resume = `ad-expert resume ${ID}`;

describe('help', () => {
  test.each([[[], 0], [['help'], 0], [['--help'], 0], [['-h'], 0], [['dance'], 1], [['--dance'], 1]])(
    '%j prints the commands and returns %i', async (argv, code) => {
      const plan = await planAt();
      const { deps, ui } = plan.deps([]);
      expect(await main(argv, { ui: deps.ui })).toBe(code);
      for (const word of ['new', 'resume <plan>', 'fix-image <plan> <ad>', 'help']) expect(ui.text).toContain(`ad-expert ${word}`);
      if (argv[0]?.includes('dance')) expect(ui.text).toContain('dance');
    });
});

test('the command itself works from another folder', async () => {
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath,
    ['--import', import.meta.resolve('tsx'), join(home, 'src/cli.ts'), 'help'], { cwd: temp });
  expect(stdout).toContain('ad-expert resume <plan>');
  await expect(run(process.execPath,
    ['--import', import.meta.resolve('tsx'), join(home, 'src/cli.ts'), 'dance'], { cwd: temp }))
    .rejects.toMatchObject({ code: 1 });
});

describe('new', () => {
  const answers = ['Leather bag', 'all', APPROVE];
  const given = () => ({ ...replies(), idea: [{ facts: [] }], photo: [{ details: [] }],
    questions: [{ questions: [], done: true }] });

  test('says once per machine where the details go', async () => {
    const plan = await planAt();
    for (const shown of [true, false]) {
      const { deps, ui } = plan.deps(answers.slice(0, 1), given());
      expect(await main(['new'], deps)).toBe(130);
      expect(ui.text.includes('30 days')).toBe(shown);
      const id = (await readdir(plan.plans)).find((one) => one !== ID && ui.text.includes(one));
      expect(ui.text).toContain(`ad-expert resume ${id}`);
    }
    expect(existsSync(marker())).toBe(true);
  });

  test('continues when the notice cannot be remembered', async () => {
    const plan = await planAt();
    await writeFile(join(temp, 'config'), 'a file, not a folder');
    const { deps, ui } = plan.deps([], given());
    expect(await main(['new'], deps)).toBe(130);
    expect(ui.text).toContain('30 days');
    expect(ui.asked).toHaveLength(1);
  });

  test('explains a missing sign-in before any question, and starts no plan', async () => {
    const plan = await planAt();
    const { deps, ui } = plan.deps([]);
    const model = createProvider({ provider: 'claude', model: 'm', effort: 'medium' });
    expect(await main(['new'], { ...deps, model })).toBe(1);
    expect(ui.text).toMatch(/ant auth login.*ANTHROPIC_API_KEY/);
    expect(ui.asked).toEqual([]);
    expect(await readdir(plan.plans)).toEqual([ID]);
  });
});

describe('finding a sign-in without the network', () => {
  const problem = () => new ClaudeModel({ model: 'm', effort: 'medium' }).signInProblem();

  test('sees a key, a token and a profile, and nothing else', async () => {
    expect(await problem()).toContain('not signed in');
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']) {
      vi.stubEnv(name, 'made-up');
      expect(await problem()).toBeUndefined();
      vi.stubEnv(name, '');
      expect(await problem()).toContain('not signed in');
    }
    await mkdir(join(temp, 'anthropic', 'configs'), { recursive: true, mode: 0o700 });
    await writeFile(join(temp, 'anthropic', 'configs', 'default.json'),
      JSON.stringify({ authentication: { type: 'user_oauth' } }), { mode: 0o600 });
    expect(await problem()).toBeUndefined();
  });

  test('leaves it to the first request when it cannot tell', async () => {
    vi.stubEnv('ANTHROPIC_PROFILE', 'gone');
    expect(await problem()).toBeUndefined();
  });
});

describe('stopping and errors', () => {
  test('Ctrl-C shows the resume command', async () => {
    const plan = await planAt();
    const { deps, ui } = plan.deps([], replies());
    expect(await main(['resume', ID], deps)).toBe(130);
    expect(ui.text).toContain('Stopped.');
    expect(ui.text).toContain(resume);
  });

  test.each(['buyers', 'ads', 'claims'])('Ctrl-C during the request "%s" keeps what is saved', async (label) => {
    const plan = await planAt();
    const { deps, ui, model } = plan.deps([APPROVE], replies());
    const listeners = process.listenerCount('SIGINT');
    let signal: AbortSignal | undefined;
    const hanging: ModelProvider = { name: 'hanging', generate: (req: ModelRequest<never>) => {
      if (req.label !== label) return model.generate(req);
      signal = req.signal;
      setImmediate(() => process.emit('SIGINT'));
      return new Promise(() => {});
    } };
    expect(await main(['resume', ID], { ...deps, model: hanging })).toBe(130);
    expect(signal?.aborted).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(listeners);
    expect(ui.text).toContain(resume);
    const saved = await plan.saved();
    expect(saved.step).toBe({ buyers: 'review', ads: 'ads', claims: 'checks' }[label]);
    expect(saved.ads?.length).toBe(label === 'claims' ? 3 : undefined);
    expect((await readdir(plan.store.dir(ID))).sort()).toEqual(['photo.png', 'state.json']);

    const again = plan.deps([APPROVE], replies());
    expect(await main(['resume', ID], again.deps)).toBe(0);
    expect(existsSync(plan.store.planFile(ID))).toBe(true);
  });

  test('Ctrl-C during a web search keeps the count, and the plan goes on with the searches left', async () => {
    const plan = await planAt({ step: 'research' });
    const { deps, ui, model } = plan.deps([], replies());
    let signal: AbortSignal | undefined;
    const hanging: ModelProvider = { name: 'hanging', generate: (req) => model.generate(req), search: (req) => {
      signal = req.signal;
      setImmediate(() => process.emit('SIGINT'));
      return new Promise(() => {});
    } };
    expect(await main(['resume', ID], { ...deps, model: hanging })).toBe(130);
    expect(signal?.aborted).toBe(true);
    expect(ui.text).toContain('Looking at what similar shops offer.');
    expect(ui.text).toContain(resume);
    const saved = await plan.saved();
    expect(saved).toMatchObject({ step: 'research',
      research: { searchesUsed: 2, doneTopics: [], failedTopics: [], findings: [], problems: [] } });

    const again = plan.deps([APPROVE], { ...replies(), 'research-question': [{ question: 'Which size fits?' }] },
      Object.fromEntries(TOPICS.map((topic) => [`search-${topic}`, [{ searchesUsed: SEARCH_SHARE[topic] }]])));
    expect(await main(['resume', ID], again.deps)).toBe(0);
    expect(again.model.searches.map(({ maxSearches }) => maxSearches)).toEqual([2, 2, 1, 1]);
  });

  test('a refused search stops with the resume command, and resume searches again', async () => {
    const plan = await planAt({ step: 'research' });
    const first = plan.deps([], {}, { 'search-competitors': [new RequestRefusedError('No credit left.')] });
    expect(await main(['resume', ID], first.deps)).toBe(1);
    expect(first.ui.text).toContain('No credit left.');
    expect(first.ui.text).toContain(resume);
    expect(await plan.saved()).toMatchObject({ step: 'research', research: { searchesUsed: 0, doneTopics: [] } });
  });

  test('a provider error is shown without a stack trace', async () => {
    const plan = await planAt();
    const cause = new Error('raw-body sk-ant-secret');
    const { deps, ui } = plan.deps([], { buyers: [new ProviderError('No credit left.', { cause })] });
    expect(await main(['resume', ID], deps)).toBe(1);
    expect(ui.text).toContain('No credit left.');
    expect(ui.text).toContain(resume);
    expect(ui.text).not.toMatch(/raw-body|sk-ant|ProviderError|\bat .*:\d+/);
  });

  test('an unexpected error shows one plain sentence and nothing of the error', async () => {
    const plan = await planAt();
    const { deps, ui } = plan.deps([], { buyers: [new TypeError('boom sk-ant-secret')] });
    expect(await main(['resume', ID], deps)).toBe(1);
    expect(ui.text).not.toMatch(/boom|sk-ant|TypeError/);
    expect(ui.text).toContain(resume);
    expect(ui.text).toContain(plan.store.dir(ID));
  });

  test('closes the terminal on every way out', async () => {
    const plan = await planAt();
    for (const argv of [['help'], ['dance'], ['resume', '../x'], ['resume', ID]]) {
      const ui = new TerminalUi(new PassThrough(), new PassThrough());
      const close = vi.spyOn(ui, 'close');
      const { deps } = plan.deps([], { buyers: [new Error('boom')] });
      await main(argv, { ...deps, ui });
      expect(close).toHaveBeenCalled();
    }
  });
});

describe('one window for each plan', () => {
  const lockOf = (plan: Awaited<ReturnType<typeof planAt>>) => join(plan.store.dir(ID), 'session.lock');
  const openElsewhere = /already open in another window/;

  test('a plan that another running program has open is refused, without a call or a change', async () => {
    const plan = await planAt();
    await writeFile(lockOf(plan), `${process.ppid}\n`);
    for (const argv of [['resume', ID], ['fix-image', ID, 'single-1']]) {
      const { deps, ui, labels } = plan.deps([APPROVE], replies());
      expect(await main(argv, deps)).toBe(1);
      expect(ui.text).toMatch(openElsewhere);
      expect(ui.text).toContain(lockOf(plan));
      expect([labels(), ui.asked]).toEqual([[], []]);
    }
    expect(await plan.saved()).toEqual(plan.state);
    expect(await readFile(lockOf(plan), 'utf8')).toBe(`${process.ppid}\n`);
  });

  test('holds the process id while it is open, and a second session is refused', async () => {
    const plan = await planAt();
    const { deps, model } = plan.deps([], replies());
    const inside: unknown[] = [];
    const nested: ModelProvider = { name: 'nested', generate: async (req) => {
      if (req.label === 'buyers') {
        inside.push(await readFile(lockOf(plan), 'utf8'));
        const other = plan.deps([], replies());
        inside.push(await main(['resume', ID], other.deps), other.ui.text, other.labels());
      }
      return model.generate(req);
    } };
    expect(await main(['resume', ID], { ...deps, model: nested })).toBe(130);
    expect(inside).toEqual([`${process.pid}\n`, 1, expect.stringMatching(openElsewhere), []]);
    expect(existsSync(lockOf(plan))).toBe(false);
  });

  // The last is this process, which has not opened the plan: an old number that was given out again.
  test.each([['a number that no process has', 2 ** 30], ['its own number', process.pid]])(
    'a lock with %s is taken over', async (_name, pid) => {
      const plan = await planAt();
      await writeFile(lockOf(plan), `${pid}\n`);
      expect(await main(['resume', ID], plan.deps([APPROVE], replies()).deps)).toBe(0);
      expect(existsSync(lockOf(plan))).toBe(false);
      expect((await plan.saved()).step).toBe('done');
    });

  test('a lock that cannot be read is respected', async () => {
    const plan = await planAt();
    await writeFile(lockOf(plan), '');
    const { deps, ui } = plan.deps([]);
    expect(await main(['resume', ID], deps)).toBe(1);
    expect(ui.text).toMatch(openElsewhere);
  });

  test.each([['an error', new Error('boom'), 1], ['a provider error', new ProviderError('offline'), 1]])(
    'is closed again after %s', async (_name, error, code) => {
      const plan = await planAt();
      expect(await main(['resume', ID], plan.deps([], { buyers: [error] }).deps)).toBe(code);
      expect((await readdir(plan.store.dir(ID))).sort()).toEqual(['photo.png', 'state.json']);
    });

  test('a new plan is locked too', async () => {
    const plan = await planAt();
    const { deps, ui } = plan.deps([]);
    let locks: boolean[] = [];
    ui.ask = async () => {
      const ids = (await readdir(plan.plans)).filter((id) => id !== ID);
      locks = ids.map((id) => existsSync(join(plan.plans, id, 'session.lock')));
      throw new Error('enough');
    };
    await main(['new'], deps);
    expect(locks).toEqual([true]);
  });
});

describe('plans and ads that do not exist', () => {
  test.each([[['resume']], [['resume', '2027-01-02-zzzz']], [['resume', '../x']], [['resume', `../plans/${ID}`]],
    [['fix-image']], [['fix-image', '..', 'single-1']]])('%j lists the valid plans', async (argv) => {
    const plan = await planAt();
    // A plan just outside the folder, which must stay out of reach.
    await mkdir(join(plan.root, 'x'));
    await writeFile(join(plan.root, 'x', 'state.json'), JSON.stringify({ ...plan.state, id: 'x' }));
    const { deps, ui, labels } = plan.deps([]);
    expect(await main(argv, deps)).toBe(1);
    expect(ui.text).toMatch(new RegExp(`${ID}.*Leather bag`));
    expect([labels(), ui.asked]).toEqual([[], []]);
  });

  test('says so when there are no plans', async () => {
    const plan = await planAt();
    await rm(plan.plans, { recursive: true });
    const { deps, ui } = plan.deps([]);
    expect(await main(['resume', ID], deps)).toBe(1);
    expect(ui.text).toContain('ad-expert new');
  });

  test('an unknown or missing ad lists the valid ones', async () => {
    const plan = await planAt();
    await main(['resume', ID], plan.deps([APPROVE], replies()).deps);
    for (const argv of [['fix-image', ID], ['fix-image', ID, 'test-9']]) {
      const { deps, ui } = plan.deps([]);
      expect(await main(argv, deps)).toBe(1);
      for (const ad of ['single-1', 'single-2', 'single-3']) expect(ui.text).toContain(ad);
    }
    const early = await planAt();
    const { deps, ui } = early.deps([]);
    expect(await main(['fix-image', ID, 'single-1'], deps)).toBe(1);
    expect(ui.text).toContain('no ads yet');
  });
});

describe('fix-image', () => {
  const picture = { 'fix-image': [{ scene: 'A bright kitchen.' }], claims: [{ issues: [] }] };

  test('asks what is wrong, unless the command says it', async () => {
    const plan = await planAt();
    await main(['resume', ID], plan.deps([APPROVE], replies()).deps);
    const asking = plan.deps([' ', 'Too dark'], picture);
    expect(await main(['fix-image', ID, 'single-1'], asking.deps)).toBe(0);
    expect(asking.ui.asked).toHaveLength(2);
    expect(asking.model.calls[0]!.prompt).toContain('Too dark');
    const told = plan.deps([], picture);
    expect(await main(['fix-image', ID, 'single-1', 'The', 'strap is missing'], told.deps)).toBe(0);
    expect(told.model.calls[0]!.prompt).toContain('The strap is missing');
  });
});

describe('the folder', () => {
  test('a finished plan opens from another folder, without a sign-in', async () => {
    const plan = await planAt();
    await main(['resume', ID], plan.deps([APPROVE], replies()).deps);
    process.chdir(plan.root);
    const { ui } = plan.deps([]);
    expect(await main(['resume', ID], { ui })).toBe(0);
    expect(ui.text).toContain('plan.md');
  });

  test('a finished plan opens when the settings and playbooks are broken', async () => {
    const plan = await planAt();
    await main(['resume', ID], plan.deps([APPROVE], replies()).deps);
    process.chdir(plan.root);
    await mkdir('playbooks');
    await writeFile('ad-expert.config.json', 'broken');
    const { ui } = plan.deps([]);
    expect(await main(['resume', ID], { ui })).toBe(0);
    expect(ui.text).toContain('plan.md');
  });

  test('uses the playbooks and settings of the current folder when they are there', async () => {
    const plan = await planAt({ facts: FACTS });
    process.chdir(plan.root);
    await mkdir('playbooks');
    const first = plan.deps([]);
    expect(await main(['resume', ID], { ui: first.ui, model: first.model })).toBe(1);
    expect(first.ui.text).toContain('questions.md is missing');
    await rm('playbooks', { recursive: true });
    for (const settings of ['{"provider": "sk-ant-secret', '{"provider": "claude", "key": "sk-ant-secret"}',
      '{"provider": "sk-ant-secret", "model": "m", "effort": "low"}',
      '{"provider": "claude", "model": "m", "effort": "sk-ant-secret"}']) {
      await writeFile('ad-expert.config.json', settings);
      const second = plan.deps([]);
      expect(await main(['resume', ID], { ui: second.ui })).toBe(1);
      expect(second.ui.text).toContain('ad-expert.config.json');
      expect(second.ui.text).not.toContain('sk-ant');
    }
  });

  test('the package names the files that the command needs', async () => {
    const { bin, files } = JSON.parse(await readFile(join(home, 'package.json'), 'utf8'));
    expect(bin).toEqual({ 'ad-expert': 'dist/cli.js' });
    expect(files).toEqual(['dist', 'playbooks', 'ad-expert.config.json']);
    expect(await readFile(join(home, 'src/cli.ts'), 'utf8')).toMatch(/^#!\/usr\/bin\/env node\n/);
  });
});

describe('a start date that has passed', () => {
  const late = { now: () => new Date(2027, 0, 15, 13) };
  const PASSED = /The planned start, Sunday, 3 January 2027, has passed\. Start when you are ready, and move the dates of the campaigns by as many days\./;
  const POSTS = 'Publish the posts in the same order, from today.';
  const approved = () => planAt({ step: 'ads', approvedAt: '2027-01-02T13:00:00.000Z',
    review: { ...BUYERS, ...REVIEW, warnings: [] },
    strategy: { numbers: calculateNumbers(FACTS, playbooks) as Numbers, structureWhy: '', winnerRule: null,
      campaigns: [{ ...strategyReply().campaigns[0]!, stage: 'single', choice: playbooks.objectives.orders.whatsapp }] } });
  const count = (text: string) => text.split('The planned start,').length - 1;

  test('is said when a plan is finished late, and not before or on that day', async () => {
    const plan = await approved();
    const { deps, ui } = plan.deps([], replies());
    expect(await main(['resume', ID], { ...deps, ...late })).toBe(0);
    expect(ui.said.at(-1)).toMatch(PASSED);
    expect(ui.said.at(-1)).toContain(POSTS);
    // Opening the finished plan again repeats nothing.
    const again = plan.deps([]);
    expect(await main(['resume', ID], { ...again.deps, ...late })).toBe(0);
    expect(count(again.ui.text)).toBe(0);
    for (const day of [2, 3]) {
      const other = await approved();
      const given = other.deps([], replies());
      expect(await main(['resume', ID], { ...given.deps, now: () => new Date(2027, 0, day, 13) })).toBe(0);
      expect(count(given.ui.text)).toBe(0);
    }
  });

  test('does not speak of posts when none are planned', async () => {
    const plan = await approved();
    const facts = factsWith({ postsPerWeek: { text: '0', value: 0 } });
    await plan.store.save({ ...plan.state, facts });
    const { deps, ui } = plan.deps([], replies());
    expect(await main(['resume', ID], { ...deps, ...late })).toBe(0);
    expect(ui.text).toMatch(PASSED);
    expect(ui.text).not.toContain(POSTS);
  });

  test('is said once before missing posts are offered', async () => {
    const plan = await approved();
    await runFlow(plan.state, plan.deps([], replies()).deps);
    const done = await plan.saved();
    const facts = factsWith({ postsPerWeek: { text: '7', value: 7 } });
    await plan.store.save({ ...done, facts, posts: [] });
    for (const [now, times] of [[late.now, 1], [() => new Date(2027, 0, 2, 13), 0]] as const) {
      const { deps, ui } = plan.deps(['no']);
      const seen: number[] = [];
      const ask = ui.ask.bind(ui);
      ui.ask = (question) => { seen.push(count(ui.text)); return ask(question); };
      expect(await main(['resume', ID], { ...deps, now })).toBe(0);
      expect([seen, count(ui.text)]).toEqual([[times], times]);
    }
  });
});
