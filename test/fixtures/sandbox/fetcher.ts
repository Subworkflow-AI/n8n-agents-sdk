import { Tool } from '@n8n/agents';
import { z } from 'zod';
export default new Tool('fetcher').description('fetches').input(z.object({ url: z.string() })).handler(async ({ url }) => {
	const res = await fetch(url);
	return { status: res.status };
});
