/**
 * A Cloudflare Worker that uses only @subworkflow/n8n-agents-sdk/core (bundled by test/workerd.test.ts and run
 * in workerd via miniflare). POST /build: build an agent from posted content. POST /edit: load a package, change it.
 */
import { Agent, AI_GATEWAY, base64, CustomTool, createPackage, file, memoryFiles, readPackage, Skill, Task, validatePackage, type ToolDescriptor } from '../../../src/core.js';

type BuildRequest = {
	instructions: string;
	skillFiles: Record<string, string>; // path → base64
	tool: { code: string; descriptor: ToolDescriptor };
};

const toBase64 = (bytes: Uint8Array) => {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
};

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		try {
			if (url.pathname === '/build') {
				const body = (await request.json()) as BuildRequest;
				const files = memoryFiles({ 'instructions.md': body.instructions });
				const pkg = await new Agent('Lead qualifier')
					.id('LeadQualifier001')
					.target('n8n@3.4.0')
					.model('openai/gpt-5.6-terra', AI_GATEWAY)
					.instructions(file('instructions.md'))
					.tool(CustomTool.fromSource(body.tool))
					.skill(Skill.fromFiles(Object.fromEntries(Object.entries(body.skillFiles).map(([p, b]) => [p, base64(b)]))))
					.task(new Task('Weekly pipeline summary').weekly('mon', '08:00', 'Europe/London').objective("Summarise this week's qualified leads by route.").enabled(false))
					.build({ files });
				const issues = validatePackage(pkg).filter((i) => i.level === 'error');
				return Response.json({ issues, package: toBase64(createPackage(pkg)) });
			}
			if (url.pathname === '/edit') {
				const bytes = new Uint8Array(await request.arrayBuffer());
				const pkg = await Agent.fromPackage(bytes)
					.rename('Lead qualifier (customised)')
					.instructions('Customised in a Worker.')
					.removeTask('Weekly pipeline summary')
					.build();
				const out = createPackage(pkg);
				const files = readPackage(out);
				return Response.json({ issues: validatePackage(pkg).filter((i) => i.level === 'error'), files: Object.keys(files), package: toBase64(out) });
			}
			return new Response('not found', { status: 404 });
		} catch (err) {
			return Response.json({ error: err instanceof Error ? `${err.name}: ${err.message}\n${err.stack}` : String(err) }, { status: 500 });
		}
	},
};
