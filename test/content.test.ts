import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Agent, AI_GATEWAY, base64, CustomTool, customTool, file, memoryFiles, readPackage, createPackage, referencePath, skill, Skill, Task, validatePackage } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
const example = path.join(root, 'examples/lead-qualifier');
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const errors = (issues: ReturnType<typeof validatePackage>) => issues.filter((i) => i.level === 'error');
const toolDescriptor = {
	name: 'add',
	description: 'Add two numbers',
	systemInstruction: null,
	inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
	outputSchema: null,
	hasSuspend: false,
	hasResume: false,
	hasToMessage: false,
	requireApproval: false,
	outputTrust: null,
	providerOptions: null,
};
const toolCode = "import { Tool } from '@n8n/agents';\nimport { z } from 'zod';\nexport default new Tool('add').description('Add two numbers').input(z.object({ a: z.number(), b: z.number() })).handler(async ({ a, b }) => ({ sum: a + b }));\n";

describe('in-memory content', () => {
	it('builds a whole agent from memory: files, skill folder, base64, bytes, tool from source', async () => {
		const files = memoryFiles({
			'instructions.md': new TextEncoder().encode('You add numbers.'),
			'skills/maths/SKILL.md': '---\nname: maths\ndescription: "Arithmetic: sums"\n---\n\nUse the add tool.',
			'skills/maths/references/table.txt': base64(b64('1+1=2')),
			'tools/add.ts': toolCode,
		});
		const pkg = await new Agent('Memory agent')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions(file('./instructions.md'))
			.skill(skill('skills/maths'))
			.tool(CustomTool.fromSource({ code: file('tools/add.ts'), descriptor: toolDescriptor }))
			.task(new Task('Daily').daily('09:00').objective(base64(b64('Add 2 and 3.'))))
			.build({ files });
		assert.deepEqual(errors(validatePackage(pkg)), []);
		const a = pkg.agents[0]!;
		assert.equal(a.config.instructions, 'You add numbers.');
		const s = Object.values(a.skills)[0]!;
		assert.deepEqual(s, { name: 'maths', description: 'Arithmetic: sums', instructions: 'Use the add tool.', references: [{ path: 'references/table.txt', content: '1+1=2' }] });
		assert.equal(a.tools.add!.code, toolCode);
		assert.equal(Object.values(a.tasks)[0]!.objective, 'Add 2 and 3.');
		assert.equal(Object.keys(readPackage(createPackage(pkg))).length > 0, true);
	});

	it('same package from memory as from disk (the lead-qualifier example)', async () => {
		const disk = await new Agent('Q').id('Same0000Agent001').model('openai/gpt-5.6-terra', AI_GATEWAY).instructions(file('./instructions.md')).skill(skill('./skills/lead-qualification')).build({ baseDir: example });
		const read = (p: string) => readFileSync(path.join(example, p));
		const mem = await new Agent('Q')
			.id('Same0000Agent001')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions(read('instructions.md'))
			.skill(Skill.fromFiles({ 'SKILL.md': read('skills/lead-qualification/SKILL.md'), 'references/scoring-rubric.md': base64(read('skills/lead-qualification/references/scoring-rubric.md').toString('base64')) }))
			.build({ files: memoryFiles({}) });
		assert.deepEqual(mem.agents[0]!.config, disk.agents[0]!.config);
		assert.deepEqual(mem.agents[0]!.skills, disk.agents[0]!.skills);
	});

	it('accepts strings, Uint8Array, ArrayBuffer and base64 alike', async () => {
		const text = 'Héllo ✓';
		const bytes = new TextEncoder().encode(text);
		for (const input of [text, bytes, bytes.buffer.slice(0), base64(b64(text)), base64(b64(text).replace(/\+/g, '-').replace(/\//g, '_'))]) {
			const cfg = await new Agent('C').model('openai/gpt-5.6-terra', AI_GATEWAY).instructions(input).toConfig({ files: memoryFiles({}) });
			assert.equal(cfg.instructions, text);
		}
	});

	it('names references as n8n wants them', () => {
		assert.equal(referencePath('rubric'), 'references/rubric.md');
		assert.equal(referencePath('rubric.txt'), 'references/rubric.md');
		assert.equal(referencePath('references/notes.markdown'), 'references/notes.markdown');
		assert.equal(referencePath('data.csv'), 'references/data.csv'); // kept; validation reports it
	});

	it('explains bad input clearly', async () => {
		const build = (c: Parameters<Agent['instructions']>[0]) => new Agent('E').model('openai/gpt-5.6-terra', AI_GATEWAY).instructions(c).toConfig({ files: memoryFiles({}) });
		await assert.rejects(build(new Uint8Array([0xff, 0xfe, 0x00])), /instructions: not valid UTF-8 text/);
		await assert.rejects(build(base64('not base64!')), /instructions: not valid base64/);
		await assert.rejects(build(file('missing.md')), /instructions: file not found: missing.md/);
	});

	it('reports file use without a file source, and tools from files without a descriptor', async () => {
		const { BuildContext } = await import('../src/builders/context.js');
		// As in /core, where nothing registers the disk: file() can't be read.
		assert.throws(() => new BuildContext(undefined, 'a', 'A').text(file('x.md'), 'instructions'), /no file source: pass build\(\{ files: memoryFiles/);
		// A memory file source can't run a tool file: it needs a descriptor.
		const pkg = await new Agent('T').model('openai/gpt-5.6-terra', AI_GATEWAY).tool(customTool('tools/add.ts')).build({ files: memoryFiles({ 'tools/add.ts': toolCode }) });
		assert.match(errors(validatePackage(pkg)).map((i) => i.message).join('\n'), /needs the file on disk: use CustomTool\.fromSource/);
	});
});
