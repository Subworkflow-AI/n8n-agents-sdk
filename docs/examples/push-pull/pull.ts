// pull.ts: what `n8n-agents pull <agentId>` does, from code
import { exportPackage, instanceFromEnv, pullPackage, readPackage, writePulled } from '@subworkflow/n8n-agents-sdk';

const agentId = process.argv[2]!;
// include-in-package: packaged workflows come along, so they become source too
const bytes = await exportPackage(instanceFromEnv(), { agentIds: [agentId], dependencyPolicy: 'include-in-package' });
const result = pullPackage(readPackage(bytes), { rootAgentId: agentId });

writePulled('./pulled', result); // refuses a non-empty folder unless { force: true }
for (const f of result.files) console.log(f.path);
for (const note of result.notes) console.log(`note: ${note}`);
