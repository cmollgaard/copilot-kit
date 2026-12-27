# Try the Windows voice companion

Use Windows 11 and 64-bit Node.js 24 or newer. The kit installer does not install this app.
For live use, [choose an Agent Host Protocol (AHP) host](#route-to-existing-chats) before launch.
You can use a standalone host without VS Code or a tunnel. With no configured endpoints, the companion looks for local VS Code sessions.

## Talk while you work

Double-click `overlay.cmd` or run this from the repository root:

```powershell
.\voice-companion\overlay.cmd
```

The first launch downloads pinned packages from npm and NuGet. It uses the Windows .NET Framework compiler and Edge WebView2 Runtime.
The companion starts hidden with the microphone disabled.
The compact overlay opens on the screen under your pointer and grows downward.
It sits 48 logical pixels below the top of the work area and 16 from the right. **Sessions & typing** stays centered.
Use an existing GitHub Copilot sign-in with access to `gpt-6.3-astra`. Interpretation and chat turns can consume credits.

1. Tap **Ctrl+Alt+Space**. If needed, select **Load AHP sessions** or **Load VS Code sessions**.
2. Check **Live sessions** and the recipient. Use **Sessions & typing** to change it.
3. Optionally check **Also use F8**. While enabled, the companion reserves F8 even in other apps.
4. Select **Enable mic + auto-send** once. The overlay hides.
5. Hold **Ctrl+Alt+Space** or your enabled **F8** key. Wait for **Recording**, speak, then release to send.

Recording starts immediately. If the hold or recording lasts less than one second, the overlay hides without uploading anything.
Any pending choice stays available for your next hold. A full second counts. At 30 seconds, the companion discards the recording locally.

**Release sends without a preview.** Astra interprets the audio directly. The chat gets text, not audio, session names or a screenshot.
To cancel, finish with a separate spoken **"discard"** before releasing. Astra still receives the audio to detect cancellation.
"Tell Design to keep the draft. Discard." cancels the whole command. "Tell Design not to discard the draft" delivers the message.
Astra can mishear a cancellation. Type a message or use the browser if you need to review before sending.

"Tell Design" sends once. "Switch to Design" changes the recipient until you switch again or say "Back to TPM".
If several sessions match, hold again and say the number or "discard".
After two minutes, the voice menu expires even if you type a name or click a number. Cancel or repeat the whole command.
The overlay briefly shows host acceptance or queueing, then hides.
If the ending is unclear or the destination changes, the companion does not send automatically.

Right-click the **Voice companion** icon in the notification area or its overflow menu.
Choose **Disable microphone** to disarm and release F8, or **Quit voice companion** to release both shortcuts.
**Hide** keeps enabled shortcuts active.
If Windows reports a shortcut conflict, quit the other instance or free the shortcut before relaunching.

## Review a recording in the browser

Run `.\voice-companion\start.cmd --live` in current Edge or Chrome. Load sessions and hold the microphone button.
If prompted, allow the mic and hold again. Release stops recording without uploading or sending.

1. Before interpretation, optionally select **Add a window still** and review the single frame.
2. To help match spoken names, optionally include the listed session names.
3. Select **Interpret with Astra** to send the WAV and any selected still or names to Copilot.
4. If two names match, hold again and say the number. Each clip needs separate approval.
5. Check the destination and text before selecting **Confirm send** or **Confirm queue**.

The companion sends native audio without a speech-to-text step. It removes the temporary, tool-free SDK session after each interpretation.
Quit normally to remove the temporary profile. Copilot service retention policies still apply.

If interpretation fails or times out, the clip stays available to replay, discard or submit again.
If the companion loses a response, select **Check status**. This reads the current state without resending anything.
Quitting or reloading the page loses any local recording.

## Try routing offline

From the repository root, run:

```powershell
.\voice-companion\start.cmd
```

You can also double-click `start.cmd`. The trial needs no npm install, account, microphone or host.

1. Type `Tell Design: review the layout`. Simulate delivery. TPM stays selected.
2. Type `Switch to Build Web`. Ordinary messages now go to Build Web for preview.
3. Type `Tell Build: review only, don't push`. Choose a number to resolve the name.
4. Discard the preview, then type `Back to TPM`. Change **Default TPM** to try another lead.

Select **Stop companion** or press **Ctrl+C** in the launcher. Closing the window alone does not stop the server.

## Route to existing chats

For a standalone AHP host, set a loopback endpoint in the launcher's environment. This skips editor discovery, even if the host is unavailable.
Keep connection details out of this repository and shell history.

| Variable | What to supply |
|---|---|
| `VOICE_AHP_URL` | An authorized `ws:` or `wss:` endpoint on `127.0.0.1` or `[::1]`, labeled `Primary`. |
| `VOICE_AHP_URL_WORK` | A named endpoint, alone or alongside others. Replace `WORK` with a distinct label starting with a letter. |
| `VOICE_TPM` | Optional exact session title for either connection mode. Defaults to `TPM`. Duplicate titles require a manual choice. |

For a Dev Tunnel, authenticate and forward the endpoint to loopback first. The companion does not open tunnels or negotiate separate host sign-ins.
Use a trusted machine and trusted endpoints. The app serves its controls on loopback, not behind a separate login.

For local VS Code instead, leave all `VOICE_AHP_URL` variables unset, open the Agents window and put `code-tunnel.exe` on `PATH`.
The companion uses the CLI to find local pipes, not to open a tunnel.
Only in this mode can the overlay preload `VOICE_TPM_SESSION`, an exact `ahp-session:/...` resource.
It checks the title and chat before selecting that session with the mic off.

For typed messages, run `.\voice-companion\start.cmd --live`. You can preview and confirm text without enabling the microphone.

1. In the overlay or live browser, select **Load VS Code sessions** or **Load AHP sessions**.
2. Choose **Default TPM** if needed. In the overlay, open **Sessions & typing** first. Check the host label and session code for duplicate titles.
3. For typing or browser audio, check the recipient, chat and exact text within two minutes.
4. Select **Confirm send** or **Confirm queue**. The desktop shortcut instead sends on release after opt-in.

Only named, non-archived AHP sessions appear. A Project or TPM must be visible to the selected host.
The companion uses the existing default chat or a sole chat. It rejects ambiguous, changed and read-only destinations.

If any host disconnects or returns an incomplete list, the companion stops routing to all hosts.
Copy any draft and dismiss it, or cancel a pending choice. Select **Refresh sessions** to reconnect.
Refresh clears the current recipient and default TPM. A familiar title or session code does not prove the host is the same.
Choose your recipient again and re-enable desktop voice if needed. Refresh never sends a message.

If the chat is busy at preview or confirmation, the companion appends a follow-up behind existing work.
It never steers the current turn, answers questions or approves tools. A queued turn can start immediately if the chat becomes idle.
If the host rejects the queue, the companion keeps your draft and never tries a direct send.
Host confirmation means the host accepted the turn or queued the message, not that the agent replied.
If the companion loses a response, select **Check status**. This does not repeat the request.
If delivery is uncertain, check the destination first. Copy the retained draft before dismissing it. Nothing retries automatically.

## Publish a separate local session

Set `VOICE_PUBLISH_PORT` to an unused port and `VOICE_PUBLISH_TOKEN` to a fresh random secret of at least 32 characters.
In **Sessions & typing** or the live browser, select **Publish a local session** > **Publish locally**.
Use an AHP client with the connection token and GitHub authorization. The experimental listener binds only to IPv4 loopback.
It publishes a separate blank text session, never the voice interpreter or existing chats. Authorized clients can start paid turns.
Choose **Quit** or **Stop companion** to withdraw the session and close the listener.
A forced exit can leave a temporary profile and catalog entry behind.

## Check with synthetic input

From `voice-companion`, run `npm.cmd test` for the local SDK and AHP fixtures.
If dependencies are missing, run `npm.cmd ci --ignore-scripts` while the overlay is closed.

Run `npm.cmd run test:overlay -- --isolated` to check the overlay alongside an existing instance.
It uses locally synthesized speech, scripted model replies and fake chats to check release, discard, clarification and recovery.
With the overlay closed and F8 available, omit `-- --isolated` to test shortcut registration and release too.
Neither check uses a microphone, captures a window or calls a paid model.
