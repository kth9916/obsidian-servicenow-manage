# Privacy and data handling

## Optional AI Wiki

AI Wiki is disabled by default. When explicitly enabled, its Markdown records and guides are stored below the user-configured work root. The plugin lists local record metadata and does not collect external chat histories. Chat/task IDs, summaries and evidence links supplied by users or their AI are ordinary Vault data, subject to the user's backup/sync choices.

The plugin does not store AI API keys, run AI agents, install external skills automatically, alter AI permission settings, or send prompts/notes to AI services. Copying a prompt affects only the clipboard. Opening an AI website sends a normal browser request without the prompt or note content. The optional local launcher opens only an explicitly specified supported app path, without arguments or note data. A local read-check note contains a random non-secret code; users manually compare the AI's response. This is not a persistent connection or permission guarantee.

After a successful user-mediated check, ordinary plugin settings retain its provider, Wiki path, non-secret challenge code, local/attachment method and confirmation time to display the last check. No AI login session or authentication token is collected. The helper distinguishes attachment delivery from direct local access, and a changed/missing proof or Wiki location requires rechecking.

Sharing records with an AI, granting its local-file permissions, installing its skills, or uploading attachments is a separate user action governed by that service and organization policy. Disabling AI Wiki preserves existing files and does not recall shared data or revoke external AI permissions. The Wiki's recording preference is guidance for prompts, not a technical sandbox or authority to change external systems.

ServiceNow Manage is a local-first Obsidian desktop plugin. It does not operate a developer-controlled backend and does not include client-side telemetry, analytics, advertising, or usage tracking.

## Data stored locally

The plugin stores ordinary preferences and synchronization metadata through Obsidian's plugin data API. Examples include the root folder, synchronization schedule, UI preferences, connected account display name, and last synchronization time.

An optional organization pack is copied to `organization-pack.json` inside the local plugin directory. It may contain private workflow guides and templates supplied by the user's organization.

ServiceNow access tokens, Google access and refresh tokens, and the imported Google OAuth client secret are stored through Obsidian SecretStorage. They are not written to Markdown notes or the plugin's `data.json`. The imported OAuth JSON itself is not copied to the plugin directory. Obsidian 1.11.5 or later is required so SecretStorage benefits from the operating system's encryption support.

The optional Atlassian connection also keeps its public-client registration and access/refresh tokens in SecretStorage. Ordinary settings contain only non-secret account/site labels, selected site, test targets/results, synchronization/editing preferences and the configured start-date field. Account tests use service content temporarily; login codes, PKCE verifiers and tokens are never written to Markdown, logs or ordinary settings.

When Jira ticket synchronization is enabled, accessible issue metadata, comments, visibility labels and requested translations are retained in site/ticket-separated JSON files under the plugin's `jira-cache` directory. A managed Jira-comments note and supported image attachments are also stored in the ticket folder. These are ordinary local business data subject to Vault backup/sync policies, not encrypted credential storage. A bounded in-memory cache avoids putting comment history in `data.json`. Disconnecting stops access but does not delete these archives or caches; delete them through normal Vault/file operations when required by retention policy.

Automatic synchronization is read-only. Optional Jira editing needs separate OAuth consent and a user-reviewed confirmation for every comment, transition or due-date change. Comment text goes to the selected Jira issue only after that confirmation. Requested translation sends the selected content through the user's existing translation plugin/provider. Copying an AI prompt affects the clipboard, not an automatic AI upload. Default external-AI prompts exclude internal/restricted Jira comments; users must still review all exported material against company policy.

Ticket content, work notes, translated text, To-Do items, work logs, downloaded documents, and generated prompts are stored in the user's vault. The user controls the vault, its backup policy, and any synchronization service connected to it.

## Network connections

The plugin can connect to:

- The ServiceNow instance configured by the user, to read ticket details, work notes, state, and attachments and to complete OAuth operations when enabled.
- `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com`, and `drive.google.com`, when the optional Google Drive connection is used.
- `mcp.atlassian.com` and `auth.atlassian.com`, for optional account login, tests, enabled Jira reads and explicitly confirmed Jira changes. The browser may use the organization's identity provider. Authentication uses official metadata discovery, a public client, PKCE and a temporary `127.0.0.1:42816` callback. No developer backend or pasted personal API token is involved. Default scopes are read/search; separate editing consent adds Jira write, not delete/manage or Confluence write access.
- `api.media.atlassian.com`, to download supported Jira images from short-lived URLs returned by the authenticated attachment operation. Downloads receive no OAuth Authorization header, follow no redirect, and are limited by size, timeout, origin and image-byte checks. Signed URLs are not retained in notes or caches.
- `date.nager.at`, to retrieve the Republic of Korea public holiday calendar when automatic holiday synchronization is enabled.
- A translation provider selected in the separate Translate community plugin, or the provider used by an explicitly enabled local CLI. Codex CLI uses the user's ChatGPT sign-in and can include their global Codex instructions. Claude CLI requires a user-owned Anthropic API key configured in the CLI environment; the plugin does not collect it or use Claude subscription credentials. The selected CLI receives the text to translate, target language and matching personal glossary entries. The glossary is an ordinary local setting. Cached translations do not send a new request. If automatic description translation is enabled, it uses the same selected engine.

The plugin does not send data to a ServiceNow Manage developer-operated server.

## Local file access

The plugin reads and writes files in the active Obsidian vault. It can open user-selected ServiceNow, Google Drive, Jira, or other document links in the system browser. Optional CLI translation checks standard executable locations outside the vault and runs in a temporary working directory without passing the vault path or reusing an existing chat. The plugin does not read the CLI's credential files.

## Accounts and permissions

ServiceNow permissions are determined by the credential supplied by the user. Google Drive uses the read-only Drive scope. Users should connect only accounts and credentials that they are authorized to use.

Optional Cloud Translation usage reporting asks for Cloud read-only access to list the signed-in account's visible projects and discover the selected project's character quota, and Monitoring read access to read usage. No translated text or Vault content is sent for these reads. The project selection session is temporary; only the selected project's name/identifiers and usage counts are retained in the local budget ledger. Its refresh token is stored under a separate Obsidian SecretStorage entry, and its access token is held in memory. Disconnecting clears the local monitoring token without revoking the shared OAuth client's server-side grant, which could also affect Drive. Cloud usage reads do not modify translation quotas, billing, or project settings.

## Retention and deletion

- Disconnect ServiceNow to remove the ServiceNow secrets from Obsidian SecretStorage.
- Disconnect Google Drive to revoke the Google token when possible and remove the Google secrets from SecretStorage.
- Disconnect Atlassian to remove its local authentication secrets and attempt server-side token revocation. If revocation cannot be confirmed, the UI explains how to review the connected app in the Atlassian account. Disabling the optional feature stops requests and cancels pending login, but preserves credentials and site/test preferences for later reconnection; it does not revoke server-side consent.
- Delete ticket notes or downloaded documents using normal Obsidian file operations when they are no longer needed.
- Uninstalling the plugin removes the plugin code but does not automatically delete notes or documents created in the vault.
- Removing an organization pack deletes the local plugin copy but intentionally does not delete templates or notes already present in the vault.

## Credential handling

Never place credentials in Markdown notes, screenshots, issue reports, GitHub commits, release assets, or public documentation. If a credential may have been exposed, revoke or rotate it immediately and review access logs according to the owning organization's procedure.
