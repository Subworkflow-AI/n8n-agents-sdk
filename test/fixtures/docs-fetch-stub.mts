// Preloaded (`tsx --import`) by test/docs.test.ts so the push/pull examples run against a fake n8n.
// STUB_EXPORT: a .n8np file served by POST …/n8n-packages/export.
// STUB_LOG: where to append each request (method, URL, form fields or JSON body) as a JSON line.
import { appendFileSync, readFileSync } from 'node:fs';

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
	const url = String(input instanceof Request ? input.url : input);
	const log = (entry: unknown) => process.env.STUB_LOG && appendFileSync(process.env.STUB_LOG, `${JSON.stringify(entry)}\n`);

	if (url.endsWith('/n8n-packages/export')) {
		log({ method: init?.method, url, body: JSON.parse(String(init?.body)) });
		return new Response(readFileSync(process.env.STUB_EXPORT!), { headers: { 'content-type': 'application/gzip' } });
	}
	if (url.endsWith('/n8n-packages/import')) {
		const form = init?.body as FormData;
		const fields = Object.fromEntries([...form.entries()].filter(([k]) => k !== 'package'));
		const pkg = form.get('package') as Blob;
		log({ method: init?.method, url, fields, packageBytes: pkg.size, apiKey: (init?.headers as Record<string, string>)['X-N8N-API-KEY'] });
		return Response.json({
			agents: [
				{ sourceAgentId: 'Vw4KMF3eUUrbhBxx', localId: 'Vw4KMF3eUUrbhBxx', name: 'Shop assistant', projectId: 'p1', status: 'created' },
				{ sourceAgentId: 'FfZR1FkFoAui1xBV', localId: 'FfZR1FkFoAui1xBV', name: 'Stock checker', projectId: 'p1', status: 'created' },
			],
		});
	}
	throw new Error(`unexpected request in docs test: ${url}`);
}) as typeof fetch;
