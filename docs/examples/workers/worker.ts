// worker.ts: a Cloudflare Worker that builds an agent package from a form. Only `/core`: no disk, no Node APIs.
import { Agent, AI_GATEWAY, createPackage, CustomTool, formatIssues, hasErrors, memoryFiles, Skill, validatePackage, type ToolDescriptor } from '@subworkflow/n8n-agents-sdk/core';
// Stored output of `n8n-agents describe-tool tools/order-total.ts`: the tool's code and descriptor
import orderTotal from './order-total.tool.json' with { type: 'json' };

type Form = { name: string; instructions: string; skillMd?: string };

export default {
	async fetch(request: Request): Promise<Response> {
		const form = (await request.json()) as Form;

		const agent = new Agent(form.name)
			.target('n8n@3.4.0')
			.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
			.instructions(form.instructions)
			.tool(CustomTool.fromSource(orderTotal as { code: string; descriptor: ToolDescriptor }));
		if (form.skillMd) agent.skill(Skill.fromFiles({ 'SKILL.md': form.skillMd }));

		const pkg = await agent.build({ files: memoryFiles({}) });
		const issues = validatePackage(pkg);
		if (hasErrors(issues)) return new Response(formatIssues(issues), { status: 422 });

		return new Response(createPackage(pkg), {
			headers: { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${pkg.agents[0]!.id}.n8np"` },
		});
	},
};
