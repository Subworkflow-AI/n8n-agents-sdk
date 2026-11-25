import type { Integration } from '../schema/config.js';
import { BuildContext } from './context.js';
import { CredentialRef } from './credential.js';

export type ChannelType = Exclude<Integration['type'], 'n8n_chat'>;
type SettingsOf<T extends ChannelType> = NonNullable<Extract<Integration, { type: T }>['settings']>;

/**
 * A channel (Slack, Telegram, Teams…).
 *
 * Note: n8n never connects a channel from a package. After the first import you connect it once in the UI;
 * later `new-version` imports reuse the connected channel.
 */
export class Channel<T extends ChannelType = ChannelType> {
	private cred?: CredentialRef | string;
	private approvalCfg?: { mode: 'global' } | { mode: 'selected'; tools: string[] };

	private constructor(
		private readonly type: T,
		private readonly settings?: SettingsOf<T>,
	) {}

	static slack(settings?: SettingsOf<'slack'>) {
		return new Channel('slack', settings);
	}
	static telegram(settings?: SettingsOf<'telegram'>) {
		return new Channel('telegram', settings);
	}
	static teams(settings?: SettingsOf<'teams'>) {
		return new Channel('teams', settings);
	}
	static linear(settings?: SettingsOf<'linear'>) {
		return new Channel('linear', settings);
	}
	static discord(settings?: SettingsOf<'discord'>) {
		return new Channel('discord', settings);
	}
	/** Not shown in the 3.0.1 builder UI, but accepted and kept on import. */
	static whatsapp(settings?: SettingsOf<'whatsapp'>) {
		return new Channel('whatsapp', settings);
	}
	static webhook(settings?: SettingsOf<'webhook'>) {
		return new Channel('webhook', settings);
	}
	/** n8n's built-in chat. */
	static n8nChat() {
		return N8N_CHAT;
	}

	credential(cred: CredentialRef | string) {
		this.cred = cred;
		return this;
	}
	/** Ask for approval before tool calls from this channel: all tools, or the named ones. */
	approval(tools: 'all' | string[]) {
		this.approvalCfg = tools === 'all' ? { mode: 'global' } : { mode: 'selected', tools };
		return this;
	}

	/** @internal */
	compile(ctx: BuildContext): Integration {
		const credentialId = this.cred instanceof CredentialRef ? ctx.useCredential(this.cred) : (this.cred ?? '');
		return {
			type: this.type,
			credentialId,
			...(this.settings && { settings: this.settings }),
			...(this.approvalCfg && { approval: this.approvalCfg }),
		} as Integration;
	}
}

const N8N_CHAT = { compile: (): Integration => ({ type: 'n8n_chat', credentialId: '' }) };
export type ChannelBuilder = { compile(ctx: BuildContext): Integration };
