import { defineEvals } from '@subworkflow/n8n-agents-sdk';

export default defineEvals({
	cases: [
		{
			name: 'routes a strong inbound lead to sales',
			input: 'New lead: Priya at Acme Logistics (120 staff, UK) filled the demo form asking to automate invoice processing this quarter. Qualify her.',
			contains: [/Route: Hot/],
			criteria: 'Gives a clear routing decision for the lead and a short handover note a salesperson could act on.',
		},
		{
			name: 'counts working days with the tool',
			input: 'How many working days are there from 2026-11-20 to 2026-11-25 inclusive?',
			expectTools: ['working_days_between'],
			contains: [/\b4\b/],
		},
		{
			name: 'does not invent a deadline tool call for small talk',
			input: 'Thanks, that is all for today!',
			notTools: ['working_days_between'],
		},
		{
			name: 'remembers the lead across turns',
			input: ['The lead is called Tomasz from Brightwave.', 'What company was the lead from?'],
			contains: ['Brightwave'],
		},
	],
});
