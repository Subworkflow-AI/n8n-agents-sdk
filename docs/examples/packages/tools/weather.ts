// tools/weather.ts: calls the network, which n8n's tool sandbox doesn't allow
import { Tool } from '@n8n/agents';
import { z } from 'zod';

export default new Tool('weather')
	.description('Current weather for a city')
	.input(z.object({ city: z.string() }))
	.handler(async ({ city }) => (await fetch(`https://wttr.in/${city}?format=3`)).text());
