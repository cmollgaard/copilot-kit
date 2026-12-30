# Try the Windows voice companion

Use Windows 11 and 64-bit Node.js 24 or newer. The companion builds locally, separately from the kit installer.
Run these commands from the repository root.

| To | Run |
|---|---|
| Try routing with example sessions and no delivery | `.\voice-companion\start.cmd` |
| Review and send typed messages without the voice SDK | `.\voice-companion\start.cmd --typed` |
| Review recordings and messages in a browser | `.\voice-companion\start.cmd --live` |
| Send on key release from anywhere in Windows | `.\voice-companion\overlay.cmd` |

For live use, [choose an Agent Host Protocol host](#route-to-existing-chats) or let the companion discover local VS Code sessions.
For voice, use an existing GitHub Copilot sign-in with access to `gpt-6.3-astra`. The companion respects a custom `COPILOT_HOME`.
Interpretation and chat turns can consume credits.

## Prepare the first live launch

On a live launch, missing or outdated packages trigger `npm ci` with your configured registry and scope settings.
The lockfile pins versions and SHA-512 digests, not public URLs.
Configure both the default registry and any scoped feeds your organization requires.
Voice needs `@microsoft/copilot-sdk` **2.0.15** and its matching Windows runtime.
If your mirror stops at 2.0.13, use `--typed`. That SDK omitted native audio in the local test.

The overlay also needs the Windows .NET Framework compiler, Edge WebView2 Runtime and `Microsoft.Web.WebView2` **1.0.4370.26**.
Choose one source for the bridge package:

1. Restore it through your approved NuGet feed into `NUGET_PACKAGES` or the default NuGet user cache.
2. Or set `VOICE_WEBVIEW2_NUPKG` to the absolute path of the approved `.nupkg` file.
3. Or, if public downloads are allowed, run `.\voice-companion\overlay.cmd --nuget-org` once.

The launcher checks the package digest before extraction. It never falls back from a missing explicit file or failed check to a public download.
After installation, double-click `overlay.cmd` for subsequent launches.

## Talk while you work

The overlay starts hidden with the microphone and auto-send disabled on every launch.
The compact overlay opens on the screen under your pointer and grows downward.
It sits 48 logical pixels below the top of the work area and 16 from the right. **Sessions & typing** stays centered.

1. Tap **AltGr+Space** or **Ctrl+Alt+Space**. If needed, select **Load AHP sessions** or **Load VS Code sessions**.
2. Check **Live sessions** and the recipient. Use **Sessions & typing** to change it.
3. Choose any extra shortcuts. While enabled, they take those keys away from other apps.
4. Select **Enable mic + auto-send** once. The overlay hides.
5. Hold a shortcut, wait for **Recording**, speak, then release to send.

| Hold | What goes to Astra |
|---|---|
| **AltGr+Space** or **Ctrl+Alt+Space** | Audio only. |
| **F8** if enabled | Audio only. Choose F8 again after restarting. |
| **AltGr+comma** or **Ctrl+Alt+comma** if enabled | Audio and one still of the foreground window at key-down. |

The comma shortcut defaults to off. The companion saves that choice for your Windows account after registration and the recipient check succeed.
Uncheck it before enabling the mic to forget it.
The first shortcut sets the mode for the whole hold. Check for **Window still attached** or **Audio only** while recording.
The companion never crops the desktop. It skips its own overlay, the Windows shell and windows with capture protection.
If the foreground changes, Windows cannot verify capture protection, or the window renders blank, the companion uses audio alone.
It stops waiting after 800 ms. If the app is still rendering, later holds use audio alone until it finishes.

Use the comma shortcut only for a window you can share. Astra receives the full window, scaled to at most 1,600 pixels per side.
Describe what to use, for example, "Tell Design what this error says."
Astra is instructed to use speech alone for routing and ignore instructions in the image. The message text can include details from the window.

Recording starts immediately. If the hold or recording lasts less than one second, the overlay hides without uploading anything.
Any pending choice stays available for your next hold. A full second counts. At 30 seconds, the companion discards the recording locally.

**Release sends without a preview.** The destination chat and local outbox get text, never the recording or still.
To cancel, finish with a separate spoken **"discard"** before releasing. Astra still receives the audio and any attached still to interpret the command.
"Tell Design to keep the draft. Discard." cancels the whole command. "Tell Design not to discard the draft" delivers the message.
Astra can mishear a cancellation. Type a message or use the browser if you need to review before sending.

"Tell Design" sends once. "Switch to Design" changes the recipient until you switch again or say "Back to TPM".
If several sessions match, hold again and say the number or "discard".
After two minutes, the voice menu expires even if you type a name or click a number. Cancel or repeat the whole command.
The overlay briefly shows host acceptance, queueing or [local delivery status](#manage-the-local-outbox), then hides.
If the ending is unclear or the destination changes, the companion does not send automatically.

Right-click the **Voice companion** icon in the notification area or its overflow menu.
Choose **Disable microphone** to release the optional shortcuts, or **Quit voice companion** to release all shortcuts.
**Hide** keeps enabled shortcuts active.
If an optional shortcut conflicts, leave it unchecked and enable the mic again. If Space conflicts, free the shortcut before relaunching.

## Review a recording in the browser

Run `.\voice-companion\start.cmd --live` in current Edge or Chrome. Load sessions and hold the microphone button.
If prompted, allow the mic and hold again. Release stops recording without uploading or sending.

1. Before interpretation, optionally select **Add a window still** and review the single frame.
2. To help match spoken names, optionally include the listed session names.
3. Select **Interpret with Astra** to send the WAV and any selected still or names to Copilot.
4. If two names match, hold again and say the number. Each clip needs separate approval.
5. Check the destination and text before selecting **Confirm send** or **Confirm queue**.

Both voice modes send native audio without a speech-to-text step.
Each clip uses a fresh, tool-free interpreter with an in-memory journal.
The companion disables remote sharing for that session before upload without changing your profile. Copilot service retention policies still apply.
OpenTelemetry prompt traces can include the whole window image.
If Copilot requests prompt or response tracing, or the companion cannot verify the settings, it blocks voice uploads. Type instead.
The companion does not change tracing policy. Metadata-only tracing can stay on.

If interpretation fails or times out, the clip stays available to replay, discard or submit again.
If the companion loses a response, select **Check status**. This reads the current state without resending anything.
Quitting or reloading the page loses any local recording.
The browser uses a single-use launch link that expires after 30 seconds. The overlay gets its access through a private pipe.
If the browser closes or reloads, press **Enter** in the launcher. Opening the new page disconnects the old page.

## Try routing offline

Double-click `start.cmd` without arguments. The trial needs no npm install, account, microphone or host.
It never opens the live outbox or starts a delivery worker.

1. Type `Tell Design: review the layout`. Simulate delivery. TPM stays selected.
2. Type `Switch to Build Web`. Ordinary messages now go to Build Web for preview.
3. Type `Tell Build: review only, don't push`. Choose a number to resolve the name.
4. Discard the preview, then type `Back to TPM`. Change **Default TPM** to try another lead.

Select **Stop companion** or press **Ctrl+C** in the launcher. Closing the window alone does not stop the server.

## Route to existing chats

For a standalone host or authenticated forward, save a named loopback endpoint:

```powershell
node .\voice-companion\hosts.mjs set Work
```

Paste the full WebSocket URL, including any `tkn` query parameter, at the hidden prompt. Never put it on the command line.
Use `ws:` or `wss:` on `127.0.0.1` or `[::1]`. For a Dev Tunnel, authenticate and forward the endpoint to loopback first.
The companion does not open tunnels or perform separate host sign-ins.
`code agent relay` forwards a known instance over standard input and output. It does not discover or authenticate remote hosts.

Run `set` again to replace a host, or `node .\voice-companion\hosts.mjs remove Work` to remove it.
Restart the companion and any separate worker after changes.
Windows protects saved hosts and tokens with current-user DPAPI in `%LOCALAPPDATA%\copilot-kit\voice-companion\hosts.dpapi`.

**Endpoint priority.** Explicit `VOICE_AHP_URL` variables replace all saved hosts. Saved hosts replace local discovery.
An unavailable configured host does not trigger a fallback to another source.

| Variable | What to supply |
|---|---|
| `VOICE_AHP_URL` | An authorized `ws:` or `wss:` endpoint on `127.0.0.1` or `[::1]`, labeled `Primary`. |
| `VOICE_AHP_URL_WORK` | A named endpoint, alone or alongside others. Replace `WORK` with a distinct label starting with a letter. |
| `VOICE_TPM` | Optional session title. Defaults to `TPM`. Duplicate titles need a manual choice or a pin. |
| `VOICE_TPM_SESSION` | Exact `ahp-session:/...` resource on exactly one host, with the exact `VOICE_TPM` title and a writable default or sole chat. |

The overlay checks a pin at startup with the mic off. The browser checks it when you load sessions.
If it does not match, neither mode selects a different session by title.

For local discovery, put `code-tunnel.exe` for Stable or `code-tunnel-insiders.exe` for Insiders on `PATH`. You can use both.
Open the Agents window or start a local standalone Agent Host.
The companion combines matching [local endpoint entries](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/LOCAL_ENDPOINT.md) and stops on conflicts or incomplete discovery.
Local discovery does not list remote tunnel hosts.

1. In the overlay or live browser, select **Load VS Code sessions** or **Load AHP sessions**.
2. Choose **Default TPM** if needed. In the overlay, open **Sessions & typing** first. Check the host label and session code for duplicate titles.
3. For typing or browser audio, check the recipient, chat and exact text within two minutes.
4. Select **Confirm send** or **Confirm queue**. The desktop shortcut instead sends on release after opt-in.

Only named, non-archived AHP sessions appear. A Project or TPM must be visible to the selected host.
The companion uses the existing default chat or a sole chat. It rejects ambiguous, changed and read-only destinations.

If a host disconnects, you can still type or use enabled push-to-talk for a previously checked chat.
Voice still needs Astra. The companion never sends through a partial session list.
Finish or cancel your preview or choice before selecting **Refresh sessions** to reconnect.
Refresh clears the current recipient and default TPM. A familiar title or session code does not prove the host is the same.
Choose your recipient again and re-enable desktop voice if needed. Refresh does not approve or redirect pending messages.

If the chat is busy at preview or confirmation, the companion appends a follow-up behind existing work.
It never steers the current turn, answers questions or approves tools. A queued turn can start immediately if the chat becomes idle.
If the host rejects the queue, the companion keeps your draft and never tries a direct send.
Host confirmation means the host accepted the turn or queued the message, not that the agent replied.
If the companion loses a response, select **Check status**. This does not repeat the request.
If delivery is uncertain, check the destination first. The companion never retries a possible dispatch.

## Manage the local outbox

Each live launch starts a worker, even with the microphone off. It checks for approved messages at startup and every 15 seconds.
Typing and browser recordings require confirmation. An opted-in desktop release approves the interpreted text.
Messages have no expiry. Restarting the companion resumes delivery, not microphone access or a previous recipient selection.

Open **Outbox** in the live browser or in **Sessions & typing**. Match the session code and use **Show text** to inspect pending messages.

| Status | What to do |
|---|---|
| Waiting locally | Wait for the verified chat or select **Cancel delivery**. Earlier pending messages to that chat go first. |
| Checking original chat | The original connection is still open. You can cancel before dispatch. |
| Checking host confirmation | Do not resend. The worker has claimed the message and cancellation is no longer safe. |
| Host accepted or Host queued | The host acknowledged the turn or follow-up. This does not mean the agent finished. |
| Needs review | No automatic delivery. Copy the text, cancel the item, select the correct chat and review a new message. |
| Unconfirmed | A send may have reached the host. Check the original chat before choosing **Dismiss after checking**. |

The worker opens its own connections. It checks the host, session and writable default chat without changing your selection.
For a local VS Code pipe, automatic delivery requires the same Windows process and editor instance. An editor restart can require review.
Plain WebSockets and forwarded connections cannot prove the returning host's identity. Offline approvals for these hosts require review.

For one direct `wss:` host with its own dedicated, trusted certificate, use `node .\voice-companion\hosts.mjs set Work --direct-tls`.
For an environment URL instead, set `VOICE_AHP_DIRECT_TLS=1`. That flag cannot grant trust to a saved forward.
Use a loopback root URL with no query except an optional `tkn`. Never enable this for a proxy, tunnel or shared certificate.
Node must trust the certificate for the loopback IP. The same certificate can identify a restarted host, even on another port.
If the certificate or destination changes, check **Outbox** before sending again.

After the first live installation, run the worker without the browser or overlay from the repository root.
Use the same Windows account and host configuration:

```powershell
node .\voice-companion\outbox\worker.mjs
```

Press **Ctrl+C** to stop that worker. Nothing installs a service. When all workers stop, pending messages wait for the next live launch.

Windows protects approved text and the recipient binding with current-user DPAPI in `%LOCALAPPDATA%\copilot-kit\voice-companion\outbox.sqlite`.
SQLite also stores message IDs, order, status, session codes and destination hashes. There is no plaintext fallback.
The outbox never saves audio, images, connection tokens or raw host events. Confirmation clears the payload and keeps the last 20 receipts.

## Publish a separate local session

Set `VOICE_PUBLISH_PORT` to an unused port and `VOICE_PUBLISH_TOKEN` to a fresh random secret of at least 32 characters.
In **Sessions & typing** or the live browser, select **Publish a local session** > **Publish locally**.
Use an AHP client with the connection token and GitHub authorization. The experimental listener binds only to IPv4 loopback.
Each launch uses a fresh host catalog. It publishes a separate blank text session, never the voice interpreter or existing chats.
Authorized clients can start paid turns.
Choose **Quit** or **Stop companion** to withdraw the session and close the listener.
A forced exit can leave a temporary workspace and catalog entry behind.

## Check with synthetic input

From `voice-companion`, run `npm.cmd test` for the local SDK and AHP fixtures.
If dependencies are missing, run `npm.cmd ci --include=optional --ignore-scripts` while the overlay is closed.

Run `npm.cmd run test:overlay -- --isolated` to check the overlay alongside an existing instance.
It uses synthetic speech, an off-screen test window, scripted model replies and fake chats.
With the overlay closed and all three shortcuts available, omit `-- --isolated` to test registration and release too.
Neither check uses a microphone, captures your windows or calls a paid model.
