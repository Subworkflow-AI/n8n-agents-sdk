import { contentToText, file, FileRef, type Content } from '../core/content.js';
import type { SourceFiles } from '../core/files.js';
import { DEFAULT_TARGET, type Target } from '../targets.js';
import type { CredentialRef } from './credential.js';

export type IssueLevel = 'error' | 'warning' | 'info';
export type Issue = { level: IssueLevel; agent?: string; path?: string; message: string };

const NO_FILES =
	'reads files (file(), Skill.fromDir, customTool(path)) but this build has no file source: pass build({ files: memoryFiles({...}) }), give the content directly, or build with the Node entry';

/** Passed to every builder's internal `compile()`. */
export class BuildContext {
	readonly issues: Issue[] = [];
	/** Credentials used by the agent being compiled, by ID. */
	readonly credentials = new Map<string, CredentialRef>();

	constructor(
		private readonly source: SourceFiles | undefined,
		readonly agentId: string,
		readonly agentName: string,
		/** The package's n8n version. */
		readonly target: Target = DEFAULT_TARGET,
	) {}

	/** The build's file source (throws if there is none). */
	get files(): SourceFiles {
		if (!this.source) throw new Error(`${this.agentName}: ${NO_FILES}`);
		return this.source;
	}

	get hasFiles() {
		return this.source !== undefined;
	}

	issue(level: IssueLevel, message: string, at?: string) {
		this.issues.push({ level, agent: this.agentName, path: at, message });
	}

	useCredential(ref: CredentialRef) {
		this.credentials.set(ref.id, ref);
		return ref.id;
	}

	/** Bytes of a file in the source; a clear error if it's missing. */
	readFile(p: string | URL): Uint8Array {
		const bytes = this.files.read(String(p));
		if (!bytes) throw new Error(`file not found: ${String(p)}`);
		return bytes;
	}

	/** Content as text (strings as is, bytes/base64 decoded as UTF-8, files read from the source). */
	text(c: Content, where: string) {
		return contentToText(c, (ref) => this.readFile(ref.path), where);
	}
}

export { file, FileRef };
/** @deprecated Use `Content`. */
export type Text = Content;
export type { Content };
/** @deprecated Use `ctx.text(content, where)`. */
export const readText = (t: Content, ctx: BuildContext, where = 'content') => ctx.text(t, where);
