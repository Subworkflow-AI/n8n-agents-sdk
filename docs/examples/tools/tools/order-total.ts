// tools/order-total.ts: a custom tool. It runs in n8n's sandbox: no network, no Node APIs.
import { Tool } from '@n8n/agents';
import { z } from 'zod';

export default new Tool('order_total')
	.description('Add up order lines and apply VAT. Use whenever the user asks what an order costs.')
	.input(
		z.object({
			lines: z.array(z.object({ price: z.number().describe('Unit price'), quantity: z.number().int().min(1) })),
			vatPercent: z.number().default(20).describe('VAT rate in percent'),
		}),
	)
	.output(z.object({ net: z.number(), vat: z.number(), total: z.number() }))
	.handler(async ({ lines, vatPercent }) => {
		const net = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
		const vat = Math.round(net * vatPercent) / 100;
		return { net, vat, total: net + vat };
	});
