import type { ApprovalRoute, McpServer } from '../schema/config.js';
import { BuildContext } from './context.js';
import { CredentialRef } from './credential.js';

export type McpPermission = 'always_allow' | 'require_approval' | 'blocked';
export type McpAuth = 'none' | 'bearerAuth' | 'headerAuth' | 'multipleHeadersAuth' | 'mcpOAuth2Api' | `${string}OAuth2Api` | `${string}OAuth2`;

/**
 * An MCP server the agent can call.
 *
 *   new Mcp('docs').url('https://mcp.example.com/mcp').auth('bearerAuth', credential('Docs MCP', 'httpBearerAuth'))
 *     .permissions({ read: 'always_allow', write: 'require_approval' }).block('delete_page')
 */
export class Mcp {
	private cfg: Omit<McpServer, 'credential'> & { credential?: CredentialRef | string };

	constructor(name: string) {
		this.cfg = { name, url: '' };
	}

	url(url: string) {
		this.cfg.url = url;
		return this;
	}
	description(text: string) {
		this.cfg.description = text;
		return this;
	}
	transport(t: 'streamableHttp' | 'sse') {
		this.cfg.transport = t;
		return this;
	}
	auth(type: McpAuth, cred?: CredentialRef | string) {
		this.cfg.authentication = type;
		if (cred !== undefined) this.cfg.credential = cred;
		return this;
	}
	/** Default permission for read and write tools. */
	permissions(categories: { read: McpPermission; write: McpPermission }) {
		this.cfg.toolPermissions = { ...this.cfg.toolPermissions, categories };
		return this;
	}
	private tool(name: string, p: McpPermission) {
		const tp = this.cfg.toolPermissions ?? { categories: { read: 'always_allow', write: 'always_allow' } };
		this.cfg.toolPermissions = { ...tp, tools: { ...tp.tools, [name]: p } };
		return this;
	}
	allow(tool: string) {
		return this.tool(tool, 'always_allow');
	}
	requireApproval(tool: string) {
		return this.tool(tool, 'require_approval');
	}
	block(tool: string) {
		return this.tool(tool, 'blocked');
	}
	/** n8n 3.4.1+: who approves the tools that need approval, beyond the person in the conversation. */
	approvalRoute(route: ApprovalRoute) {
		this.cfg.approvalRoute = route;
		return this;
	}
	/** e.g. "@n8n/mcp-registry.github" for servers from n8n's registry. */
	registry(nodeTypeName: string) {
		this.cfg.metadata = { nodeTypeName };
		return this;
	}
	timeout(ms: number) {
		this.cfg.connectionTimeoutMs = ms;
		return this;
	}

	/** @internal */
	compile(ctx: BuildContext): McpServer {
		const { credential, ...rest } = this.cfg;
		const out: McpServer = { ...rest, transport: rest.transport ?? 'streamableHttp' };
		if (credential !== undefined) out.credential = credential instanceof CredentialRef ? ctx.useCredential(credential) : credential;
		if (!out.url) ctx.issue('error', 'needs a url', `mcpServers.${out.name}`);
		if (out.authentication && out.authentication !== 'none' && !out.credential)
			ctx.issue('warning', `uses ${out.authentication} but has no credential; n8n skips it until one is set`, `mcpServers.${out.name}`);
		return out;
	}
}

export const mcp = (name: string) => new Mcp(name);
