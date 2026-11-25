import { Tool } from '@n8n/agents';
import { z } from 'zod';

const DAY = 24 * 60 * 60 * 1000;

export default new Tool('working_days_between')
	.description('Count working days (Monday to Friday) between two dates, excluding listed holidays. Use for deadlines and SLAs.')
	.input(
		z.object({
			start: z.string().describe('Start date, YYYY-MM-DD (counted)'),
			end: z.string().describe('End date, YYYY-MM-DD (counted)'),
			holidays: z.array(z.string()).default([]).describe('Holiday dates to skip, YYYY-MM-DD'),
		}),
	)
	.output(z.object({ workingDays: z.number(), calendarDays: z.number() }))
	.handler(async ({ start, end, holidays }) => {
		const from = Date.parse(`${start}T00:00:00Z`);
		const to = Date.parse(`${end}T00:00:00Z`);
		if (Number.isNaN(from) || Number.isNaN(to) || to < from) throw new Error('Use YYYY-MM-DD dates with end on or after start');
		const skip = new Set(holidays);
		let workingDays = 0;
		for (let t = from; t <= to; t += DAY) {
			const d = new Date(t);
			const weekday = d.getUTCDay();
			if (weekday !== 0 && weekday !== 6 && !skip.has(d.toISOString().slice(0, 10))) workingDays++;
		}
		return { workingDays, calendarDays: Math.round((to - from) / DAY) + 1 };
	});
