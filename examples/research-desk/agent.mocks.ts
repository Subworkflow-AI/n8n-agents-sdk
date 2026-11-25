import { defineMocks } from '@subworkflow/n8n-agents-sdk';

export default defineMocks({
	send_email: async ({ to, subject }) => ({ sent: true, to, subject, id: 'mock-message-1' }),
});
