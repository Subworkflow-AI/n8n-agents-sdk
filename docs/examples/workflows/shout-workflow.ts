import { expr, node, trigger, workflow } from '@n8n/workflow-sdk';

const start = trigger({
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	version: 1.1,
	config: {
		name: 'When Executed by Another Workflow',
		parameters: { workflowInputs: { values: [{ name: 'text', type: 'string' }] } },
	},
});

const shout = node({
	type: 'n8n-nodes-base.set',
	version: 3.4,
	config: {
		name: 'Shout',
		parameters: {
			mode: 'manual',
			assignments: { assignments: [{ id: 'a1', name: 'shouted', value: expr('{{ $json.text.toUpperCase() }}'), type: 'string' }] },
		},
	},
});

/** The workflow-sdk id is turned into a 16-character n8n workflow ID, the same on every build. */
export default workflow('shouter-shout', 'Shout').add(start).to(shout);
