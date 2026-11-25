import { Tool } from '@n8n/agents';
import { z } from 'zod';
export default new Tool('globals').description('probes globals').input(z.object({ what: z.enum(['process', 'timer', 'console', 'hang']) })).handler(async ({ what }) => {
	if (what === 'process') return { env: process.env.HOME };
	if (what === 'timer') {
		const started = Date.now();
		await new Promise((r) => setTimeout(r, 10_000)); // calls back at once in n8n
		return { waitedMs: Date.now() - started };
	}
	if (what === 'console') {
		console.log('hello from the tool', { n: 1 });
		return { logged: true };
	}
	await new Promise(() => {}); // never settles
	return {};
});
