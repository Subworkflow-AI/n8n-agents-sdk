// push.ts: what `n8n-agents push` does, from code
import { createPackage, formatIssues, hasErrors, importPackage, instanceFromEnv, validatePackage } from '@subworkflow/n8n-agents-sdk';
import agent from '../tools/agent.ts';

const pkg = await agent.build({ baseDir: new URL('../tools/', import.meta.url).pathname });
const issues = validatePackage(pkg);
if (hasErrors(issues)) throw new Error(formatIssues(issues));

const result = await importPackage(instanceFromEnv(), createPackage(pkg), {
	conflictPolicy: 'new-version', // update the agent if it exists
	credentialMatchingMode: 'name-and-type', // bind credential('Shop bot', 'telegramApi') to the one with that name
	credentialMissingMode: 'create-stub', // or create an empty one to fill in
});

for (const a of result.agents ?? []) console.log(`${a.name} → ${a.localId}: ${a.status}`);
