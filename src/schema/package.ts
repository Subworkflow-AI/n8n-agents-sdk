/**
 * n8n package (.n8np) entries for agents, as observed in real exports and accepted by import (n8n 3.0.1 onwards).
 */
import { z } from 'zod/v3';

import { FORMAT_3_MESSAGE } from '../util/package-format.js';
import { AGENT_ID_REGEX, configSchemas, CUSTOM_TOOL_ID_REGEX, LATEST_FEATURES, REF_ID_REGEX, type Features } from './config.js';

const json = z.record(z.string(), z.unknown());

export const toolDescriptor = z
	.object({
		name: z.string().regex(CUSTOM_TOOL_ID_REGEX),
		description: z.string().min(1),
		systemInstruction: z.string().nullable(),
		inputSchema: json.nullable(),
		outputSchema: json.nullable(),
		hasSuspend: z.boolean(),
		hasResume: z.boolean(),
		hasToMessage: z.boolean(),
		requireApproval: z.boolean(),
		outputTrust: z.literal('untrusted').nullable().optional(),
		providerOptions: json.nullable(),
	})
	.strict();

export const customToolBody = z.object({ code: z.string().min(1), descriptor: toolDescriptor }).strict();

export const CRON_REGEX = /^\S+(\s+\S+){4}$/;

export const taskBody = z
	.object({
		name: z.string().min(1).max(128),
		objective: z.string().min(1).max(10000),
		cronExpression: z.string().max(128).regex(CRON_REGEX, 'must be a 5-field cron expression'),
		timezone: z.string().nullable(),
	})
	.strict();

export const skillReference = z
	.object({
		// A plain file under references/: no "..", backslashes or control characters (the path becomes a file name on pull).
		path: z
			.string()
			.max(512)
			.regex(/^references\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\\\u0000-\u001f]+\.(md|markdown)$/, 'must be references/<name>.md'),
		content: z.string().min(1).max(65536),
	})
	.strict();

/** 3.4.1+ limits: files per skill, characters per text file, bytes per binary file, characters in all. */
export const SKILL_FILE_LIMITS = { count: 500, text: 1024 * 1024, binaryBytes: 1024 * 1024, total: 2 * 1024 * 1024 } as const;

/** Any relative file inside the skill folder. The path becomes a file name on pull, so nothing may climb out of it. */
const skillFilePathOk = (p: string) => {
	const parts = p.split('/');
	return (
		!/[\\\u0000-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(p) &&
		!/^[A-Za-z]:/.test(p) &&
		parts[0]!.toLowerCase() !== 'skill.md' &&
		parts.every((s) => s !== '' && s !== '.' && s !== '..')
	);
};

/** 3.4.1+: any file. `isBinary` means `content` is base64. */
export const skillFile = z
	.object({
		path: z.string().min(1).max(512).refine(skillFilePathOk, 'must be a relative file path inside the skill folder (not SKILL.md)'),
		content: z.string(),
		isBinary: z.literal(true).optional(),
	})
	.strict()
	.superRefine((f, ctx) => {
		const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message });
		if (!f.isBinary) {
			if (f.content.length > SKILL_FILE_LIMITS.text) issue(`text files may be at most ${SKILL_FILE_LIMITS.text} characters`);
			else if (f.content.includes('\0')) issue('text files may not contain NUL: mark it isBinary and use base64');
		} else if (f.content.length > 4 * Math.ceil(SKILL_FILE_LIMITS.binaryBytes / 3)) issue(`binary files may be at most ${SKILL_FILE_LIMITS.binaryBytes} bytes`);
		else if (f.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.content)) issue('binary content must be base64');
	});

/** The package schemas for one n8n version. */
export function packageSchemas(f: Features) {
	const { agentConfig } = configSchemas(f);
	const maxFiles = f.skillFiles ? SKILL_FILE_LIMITS.count : 20;
	const maxTotal = f.skillFiles ? SKILL_FILE_LIMITS.total : 262144;
	const reference: z.ZodType<{ path: string; content: string; isBinary?: true }> = f.skillFiles ? skillFile : skillReference;
	const skillBody = z
		.object({
			name: z.string().min(1).max(128),
			description: z.string().min(1).max(f.skillDescriptionMax),
			instructions: z.string().max(65536).refine((s) => s.trim().length > 0, 'must not be blank'),
			references: z
				.array(reference)
				.max(maxFiles)
				.refine((r) => new Set(r.map((x) => x.path)).size === r.length, 'reference paths must be unique')
				.refine((r) => r.reduce((n, x) => n + x.content.length, 0) <= maxTotal, `references may total at most ${maxTotal} characters`)
				.optional(),
		})
		.strict();

	const packageAgent = z
		.object({
			id: z.string().regex(AGENT_ID_REGEX, 'must be 16 letters/digits'),
			name: z.string().min(1).max(128),
			config: agentConfig,
			availableInMCP: z.boolean(),
			...(f.skillsInPackage === 'agent-file' && { skills: z.record(z.string().regex(REF_ID_REGEX), skillBody) }),
			tools: z.record(z.string().regex(CUSTOM_TOOL_ID_REGEX), customToolBody),
			tasks: z.record(z.string().regex(REF_ID_REGEX), taskBody),
			isArchived: z.boolean().optional(),
		})
		.strict();

	/** 3.2+: `skills/<dir>/skill.json`. Skills belong to a project (or the instance), not to one agent. */
	const skillEntry = z
		.object({
			id: z.string().regex(REF_ID_REGEX),
			scope: z.enum(['project', 'instance']),
			skill: skillBody,
			frontmatter: z.record(z.string(), z.unknown()).nullable(),
		})
		.strict();
	return { skillBody, packageAgent, skillEntry };
}

export const agentMetadata = z.object({ versionId: z.string().nullable(), publishedVersionId: z.string().nullable() }).strict();

/** Every leaf must be an n8n expression: packages never carry literal secrets. */
const expressionData: z.ZodType<unknown> = z.lazy(() =>
	z.union([z.string().regex(/^=.*\{\{.*\}\}/s, 'credential values must be n8n expressions like "={{ $secrets.x }}"'), z.array(expressionData), z.record(z.string(), expressionData)]),
);

export const credentialFile = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1),
		type: z.string().min(1),
		data: z.record(z.string(), expressionData).optional(),
		dataIsComplete: z.boolean().optional(),
	})
	.strict();

const usedBy = z.array(z.object({ kind: z.enum(['agent', 'workflow']), id: z.string() }).strict()).min(1);

/** `workflows/<dir>/workflow.json` (observed on 3.2.2). */
export const workflowFile = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1),
		nodes: z.array(
			z
				.object({
					id: z.string().min(1),
					name: z.string().min(1),
					type: z.string().min(1),
					typeVersion: z.number(),
					position: z.tuple([z.number(), z.number()]),
					parameters: z.record(z.string(), z.unknown()),
					credentials: z.record(z.string(), z.object({ id: z.string().nullable(), name: z.string().optional(), __aiGatewayManaged: z.boolean().optional() }).strict()).optional(),
				})
				.passthrough(),
		),
		connections: z.record(z.string(), z.unknown()),
		nodeGroups: z.array(z.unknown()).optional(),
		settings: z.record(z.string(), z.unknown()).optional(),
		parentFolderId: z.string().nullable(),
		isArchived: z.boolean(),
		tagIds: z.array(z.string()).optional(),
	})
	.strict();

export const workflowMetadata = z.object({ versionId: z.string(), publishedVersionId: z.string().min(1).nullable() }).strict();

export const manifest = z
	.object({
		// '2' (3.5+) adds preferences and separately selected skills. '3' (3.7+) has another skill layout, not supported yet.
		packageFormatVersion: z.enum(['1', '2'], {
			errorMap: (_, c) => ({ message: c.data === '3' ? FORMAT_3_MESSAGE : 'must be "1" or "2"' }),
		}),
		sourceN8nVersion: z.string().optional(),
		sourceId: z.string().optional(),
		agents: z.array(z.object({ id: z.string(), name: z.string(), target: z.string() }).strict()).optional(),
		workflows: z.array(z.object({ id: z.string(), name: z.string(), target: z.string(), isArchived: z.boolean().optional() }).strict()).optional(),
		credentials: z.array(z.object({ id: z.string(), name: z.string(), target: z.string() }).strict()).optional(),
		skills: z.array(z.object({ id: z.string(), name: z.string(), target: z.string() }).strict()).optional(),
		requirements: z
			.object({
				credentials: z.array(z.object({ id: z.string(), name: z.string(), type: z.string(), usedBy }).strict()).optional(),
				workflows: z.array(z.object({ id: z.string(), name: z.string().optional(), usedBy }).strict()).optional(),
				agents: z.array(z.object({ id: z.string(), usedBy }).passthrough()).optional(),
				nodeTypes: z.array(z.object({ type: z.string(), typeVersion: z.number(), usedBy }).passthrough()).optional(),
			})
			.strict()
			.optional(),
	})
	.passthrough();

export type ToolDescriptor = z.infer<typeof toolDescriptor>;
export type CustomToolBody = z.infer<typeof customToolBody>;
export type TaskBody = z.infer<typeof taskBody>;
const latest = packageSchemas(LATEST_FEATURES);
export type SkillBody = z.infer<typeof latest.skillBody>;
export type SkillEntry = z.infer<typeof latest.skillEntry>;
export type CredentialFile = z.infer<typeof credentialFile>;
export type Manifest = z.infer<typeof manifest>;
