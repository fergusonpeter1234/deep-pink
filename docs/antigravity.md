# Antigravity provider

Deep Pink can use Gemini through the locally installed Antigravity CLI and its cached Google sign-in. This is an experimental provider, disabled by default. It does not require an OpenRouter API key.

1. Install Antigravity CLI and sign in by running `agy` in a terminal.
2. Show experimental features in Deep Pink, then open Settings → Connections → Antigravity.
3. Enable the provider and refresh the model picker. Select a model labeled Antigravity.

The current integration accepts CLI 1.5.8 and later patches in the 1.5 series. Unknown series are rejected because the tool restrictions have not been verified for them. A newer series needs validation and an integration update before it is accepted. Deep Pink discovers Gemini models and thinking levels from ACP session options; unsupported third-party models are not advertised.

## Request behavior

The Electron main process launches `agy acp` and communicates over standard input/output using ACP JSON-RPC version 1. A fresh, private temporary directory contains the workspace, CLI configuration, logs, and restricted custom agent. Antigravity reuses its cached credentials without Deep Pink copying credentials into this directory.

Each request supplies the Deep Pink conversation as a transcript, passes system instructions through Antigravity's custom system-instruction support, and sends image attachments as ACP image content. Transcript wrapping prevents a user message beginning with a slash command from becoming a CLI command. Model choice and reasoning effort use ACP session options. Responses, reasoning, context-window information and reported token counts are translated into Deep Pink events.

Antigravity clips sufficiently large user-input text before generation, independently of the model's context window. Splitting text into ACP blocks or embedded resources still reaches that clipping step. Deep Pink therefore sends transcripts larger than 64 KiB of UTF-8 text through the existing `session/new` → `_meta.antigravity.systemPrompt.append` channel. The complete transcript is JSON-quoted as conversation data ahead of the actual system instructions, with original role labels and tool-call associations preserved. The latest user request stays in the user prompt when it fits; oversized pasted requests remain complete in the quoted transcript and receive a short pointer in the user prompt. Images still use ACP image blocks. This changes the transport of large conversations without summarizing or discarding their contents, removing custom instructions, or lowering reasoning effort. The model's overall context limit still applies.

The transcript distinguishes the current user request from historical messages and associates earlier tool results with their calls. The restricted custom agent includes chat-oriented guidance: use research proportional to the question, finish when the evidence is sufficient, and state uncertainty instead of repeatedly searching to prove a negative. Detailed research requests can still use the configured web budget.

The provider does not offer temperature or maximum-output-token controls. Antigravity manages them. It does not report a monetary cost, so Deep Pink omits the per-reply cost chip for this provider. A zero in stored usage is not a claim that the subscription is free.

## Restrictions

The generated agent declares `tools: []`, disables subagent selection, and opts out of default components. File, command and browser-interaction permissions are explicitly denied. The ACP client advertises no file or terminal capabilities. Personal MCP servers, hooks, plugins, instructions and repository customizations are not imported into the temporary workspace/profile.

The app validates the exact generated agent and restriction settings before starting a session. This is necessary because Antigravity can accept a missing custom-agent name without returning an error. Unknown ACP client capabilities and permission requests are rejected. Unexpected model tool calls stop the session. Antigravity can retain internal task-management declarations; Deep Pink does not permit these calls.

These controls remove model capabilities. They are distinct from Codex's operating-system read-only/no-network sandbox policy: the Antigravity runtime still needs to read its configuration and credentials, contact its model service, open localhost sockets, and write its own temporary runtime files.

## Optional web access

When Web access is off, the profile contains no MCP servers and no web tools. Disabling the web or tool prompt segment also removes web access.

Settings → Antigravity offers an optional **Use Antigravity’s native web search** toggle (disabled by default). When enabled alongside Web access, Deep Pink uses a restricted agent declaring `tools: [search_web]` with no MCP server and keeps `toolPermission: 'strict'` plus all file, command, URL-execution and MCP deny rules intact. Native `search_web` uses Google-grounded search directly inside `agy`, avoiding per-call MCP safety evaluations (`sir_flash_lite`) and multi-page scraping round-trips. Native search calls are surfaced in the transcript just like Codex’s native web search.

When native web search is off and Web access is on, Deep Pink creates a private stdio MCP helper with only `web_search` and `web_fetch`, using its own Node runtime. Definitions are loaded eagerly, so the model does not need a file-reading tool to inspect their schemas. The helper forwards calls to a temporary loopback endpoint authenticated with a random per-request token. The app checks tool names and arguments, rejects browser origins, caps request sizes and tool calls, and executes only the chat engine's guarded web functions. Page fetches retain Deep Pink's public-URL restrictions and domain blocklist.

Only matching web-tool permission requests can receive an `allow_once` response. No general command, file, browser or personal MCP permission is granted.

Each reply using the MCP web bridge defaults to four combined searches/page reads. Settings → Antigravity → Web research budget offers four, eight or twelve calls; twelve is the chat engine's hard ceiling. The selected budget is sent before generation, each result reports the remaining calls, and the last allowed result tells the agent to finish. Increase the budget when a question needs more sources; reaching the limit may leave an answer less thoroughly researched, which the agent is instructed to disclose. This setting does not reduce reasoning effort. Search-provider outages, empty results, page HTTP errors, and exhausted tool budgets are different failure cases; a failed search does not mean earlier searches failed or that no matching pages exist.

## Cleanup and validation

Cancellation stops the ACP process and its helpers. When the CLI advertises `sessionCapabilities.close` and no per-request MCP web bridge is used, Deep Pink closes the completed session via `session/close` and keeps at most one idle ACP process warm per non-MCP mode for up to five minutes so follow-up turns avoid cold-boot latency (~1.6–2.8s). Idle processes and their temporary profiles are removed automatically after five minutes of inactivity, on error or cancellation, and on app shutdown (`shutdown()`). Background completions (`complete()`, e.g., thread title generation) default to the model’s lowest reasoning effort. As with other temporary files, an operating-system crash or forced kill can leave a directory under the system temporary folder.

Regression checks in `test/antigravity.test.js` cover model namespaces, profile validation, version checks, prompt boundaries, web-tool approval, forbidden tool calls, cancellation and cleanup. The repository's Electron suites are intended to run in the cloud.

Long-input regressions also cover UTF-8 byte thresholds, exact preservation of source dumps and large pasted requests, trailing system instructions, image attachments, and delivery through the actual session-context request. Isolated live CLI checks reproduced a lost final question with a roughly 447 KB flat transcript. The updated provider recovered markers from the beginning, middle and end and answered the final question, both with a long synthetic tool history and with an oversized pasted user request. These transport checks used a Gemini model with low reasoning; they did not change saved user preferences.

References: [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/), [custom-agent tool restrictions](https://github.com/google-antigravity/antigravity-cli/issues/1080), [eager MCP tools](https://antigravity.google/docs/mcp/).
