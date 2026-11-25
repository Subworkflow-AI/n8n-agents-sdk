import { alnum16 } from '../util/ids.js';

export type CredentialOptions = {
	/** Use this exact ID (e.g. an existing credential on the target). Default: derived from type + name. */
	id?: string;
	/**
	 * Values to create the credential with on import (`credentialMissingMode=create-with-values`).
	 * Every value must be an n8n expression such as `={{ $secrets.telegramToken }}`: packages never carry secrets.
	 */
	data?: Record<string, unknown>;
	/** Mark `data` as everything the credential needs; without it n8n creates it but blocks publishing. */
	dataIsComplete?: boolean;
};

/**
 * A credential the agent uses, by name and n8n credential type.
 *
 * The ID is derived from type + name, so source never needs instance IDs. Import with
 * `credentialMatchingMode=name-and-type` to bind it to the credential of that name on the target.
 */
export class CredentialRef {
	readonly id: string;
	constructor(
		readonly name: string,
		readonly type: string,
		readonly options: CredentialOptions = {},
	) {
		this.id = options.id ?? alnum16('credential', type, name);
	}
}

export const credential = (name: string, type: string, options?: CredentialOptions) => new CredentialRef(name, type, options);

/** n8n Cloud's AI Gateway: no credential needed for the model. */
export const AI_GATEWAY = '__AI_GATEWAY_MANAGED__' as const;
/** Managed credential token used by episodic memory on Cloud. */
export const MANAGED = 'managed' as const;

/** `''`: not set yet (a draft). n8n stores it as is; the agent can't be published until it's set. */
export type CredentialInput = CredentialRef | typeof AI_GATEWAY | typeof MANAGED | '';

/** Resolve a credential input to the ID string n8n stores, recording its use. */
export function credentialId(input: CredentialInput | undefined, ctx: { useCredential(ref: CredentialRef): string }) {
	if (input === undefined) return undefined;
	if (input instanceof CredentialRef) return ctx.useCredential(input);
	return input;
}
