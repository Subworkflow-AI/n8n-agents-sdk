# Channels

Channels are where people talk to the agent: n8n's own chat, Slack, Microsoft Teams, Telegram, Discord, Linear,
WhatsApp, or a webhook.

<<< @/examples/channels/agent.ts

## Connecting a channel

**An import never connects a channel.** The package carries the channel's settings, but after the first import
you connect each channel once in the n8n UI (for example, authorising the Slack app). Later imports with
`--conflict new-version` keep the connection. `validate` reminds you:

```text
ℹ info [Office helper] integrations: channels are never connected by an import: connect them once in the n8n UI,
later new-version imports reuse them
```

Pass a credential with `.credential(credential(name, type))` when the channel uses one you already have, such as
a Telegram bot token (`telegramApi`).

## Settings

| Channel | Method | Settings |
|---|---|---|
| n8n chat | `Channel.n8nChat()` | none; at most one per agent |
| Slack | `Channel.slack({...})` | `messagingExperience` (`'assistant'` or `'agent'`), `onlyRespondWhenMentioned`, `sessionIdleTimeoutMinutes`, `chatAllowlist` (3.7.5: `{ kind: 'identity' \| 'conversation', id, name }` entries; an empty list allows no one) |
| Telegram | `Channel.telegram({...})` | `accessMode` (`'private'` or `'public'`), `allowedUsers`, `sessionIdleTimeoutMinutes` |
| Teams | `Channel.teams({...})` | `displayName` (30), `description` (80), `teamChannels`, `groupChats`, `readAllChannelMessages`, `readAllGroupMessages`, `sessionIdleTimeoutMinutes` |
| Discord | `Channel.discord({...})` | `sessionIdleTimeoutMinutes` |
| Linear | `Channel.linear({...})` | `sessionIdleTimeoutMinutes` |
| WhatsApp | `Channel.whatsapp({...})` | `typingIndicator`, `downloadMedia`, `mediaRetentionDays` (1–365), `sessionIdleTimeoutMinutes` |
| Webhook | `Channel.webhook({...})` | `authentication`: `'none'`, `'headerAuth'` or `'jwtAuth'`. **n8n 3.2 or later** |

`validate` also checks the combinations n8n rejects: a private Telegram channel needs at least one allowed user,
and Teams' `readAllChannelMessages` and `readAllGroupMessages` need `teamChannels` and `groupChats` turned on.

On n8n 3.0.1 WhatsApp is accepted and kept on import but doesn't show in the builder.

## Approval per channel

```ts
Channel.slack().approval('all')                 // ask before every tool call from Slack
Channel.slack().approval(['send_email'])         // only these tools
```

This is separate from a tool's own `requireApproval`, which applies on every channel.
