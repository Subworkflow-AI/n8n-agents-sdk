import { defineMocks } from '@subworkflow/n8n-agents-sdk';

// Stand-ins for tools that need n8n to run: here the Shout workflow.
export default defineMocks({
	shout: async ({ text }) => ({ shouted: String(text).toUpperCase() }),
});
