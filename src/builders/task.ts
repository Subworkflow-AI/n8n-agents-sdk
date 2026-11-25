import type { TaskBody } from '../schema/package.js';
import { hex16 } from '../util/ids.js';
import { BuildContext, type Content } from './context.js';

const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 } as const;
type Day = keyof typeof DAYS;

const hm = (time: string) => {
	const m = time.match(/^(\d{1,2}):(\d{2})$/);
	if (!m || +m[1]! > 23 || +m[2]! > 59) throw new Error(`time must be "HH:MM", got "${time}"`);
	return [+m[2]!, +m[1]!] as const;
};

/**
 * A schedule: n8n runs the agent with `objective` as the message on this cron.
 *
 *   new Task('Weekly digest').weekly('mon', '09:00', 'Europe/London').objective('Summarise…')
 */
export class Task {
	private cronExpression?: string;
	private tz: string | null = null;
	private goal?: Content;
	private on = true;
	private fixedId?: string;

	constructor(private readonly name: string) {}

	id(id: string) {
		this.fixedId = id;
		return this;
	}
	objective(text: Content) {
		this.goal = text;
		return this;
	}
	/** 5-field cron expression. */
	cron(expression: string, timezone?: string) {
		this.cronExpression = expression;
		if (timezone) this.tz = timezone;
		return this;
	}
	hourly(minute = 0, timezone?: string) {
		return this.cron(`${minute} * * * *`, timezone);
	}
	daily(time: string, timezone?: string) {
		const [m, h] = hm(time);
		return this.cron(`${m} ${h} * * *`, timezone);
	}
	weekly(day: Day, time: string, timezone?: string) {
		const [m, h] = hm(time);
		return this.cron(`${m} ${h} * * ${DAYS[day]}`, timezone);
	}
	monthly(dayOfMonth: number, time: string, timezone?: string) {
		const [m, h] = hm(time);
		return this.cron(`${m} ${h} ${dayOfMonth} * *`, timezone);
	}
	timezone(tz: string) {
		this.tz = tz;
		return this;
	}
	enabled(value = true) {
		this.on = value;
		return this;
	}

	/** @internal */
	compile(ctx: BuildContext): { id: string; enabled: boolean; body: TaskBody } {
		if (!this.cronExpression) ctx.issue('error', 'needs a schedule (.cron/.daily/.weekly/…)', `tasks.${this.name}`);
		if (!this.goal) ctx.issue('error', 'needs an objective', `tasks.${this.name}`);
		return {
			id: this.fixedId ?? `task_${hex16(ctx.agentId, 'task', this.name)}`,
			enabled: this.on,
			body: { name: this.name, objective: this.goal ? ctx.text(this.goal, `tasks.${this.name}.objective`) : '', cronExpression: this.cronExpression ?? '', timezone: this.tz },
		};
	}
}

export const task = (name: string) => new Task(name);
