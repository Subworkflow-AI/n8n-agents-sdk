import { Tool } from '@n8n/agents';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
export default new Tool('node_api').description('reads a file').input(z.object({})).handler(async () => ({ text: readFileSync('/etc/hosts', 'utf8') }));
