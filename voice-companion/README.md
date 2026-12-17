# Route a typed message to VS Code

Use Windows 11, Node.js 24 or newer, and Edge or Chrome. The kit installer does not install this app.
This version uses text only. It never opens your microphone or captures a window.

## Send to a local session

Open the VS Code Agents window. Make sure `code-tunnel.exe` is on `PATH`.
From the repository root, run:

```powershell
.\voice-companion\start.cmd --live
```

The first live launch installs pinned npm packages. It uses the editor's local Agent Host without opening a tunnel.

1. Select **Load VS Code sessions**. Check that the badge says **Live sessions**.
2. Choose **Default TPM**. An exact, unique `TPM` title is selected automatically. Set `VOICE_TPM` before launch to use another title.
3. Type a message. Check the recipient, host, chat and text in the preview.
4. Within two minutes, select **Confirm send** or **Confirm queue**. This can start a paid turn in the destination.

Only named, non-archived sessions exposed over AHP appear. The companion uses the existing default chat or a sole chat.
If the destination changes or becomes read-only, prepare a new preview.

For a busy chat, confirmation queues a separate follow-up behind existing work. It never steers a turn or answers a pending request.
Host acceptance confirms a turn or queue entry, not a reply.

If the companion loses a response, select **Check status**. This reads the current state without sending another request to the chat.
If delivery remains uncertain, check the chat and copy the retained draft before dismissing it. The companion never retries automatically.

Select **Stop companion** or press **Ctrl+C** in the launcher. Closing the window alone does not stop the local service.
Use a trusted machine. The controls run on loopback without a separate login.

## Try routing without sending

Double-click `start.cmd` or run `.\voice-companion\start.cmd` without flags. This opens examples with no host, account or npm install.
**Simulate delivery** never sends a message, even if an example has the same name as a real session.

1. Type `Tell Design: review the layout`. Simulate delivery. TPM stays selected.
2. Type `Switch to Build Web`. Ordinary messages now preview for Build Web.
3. Type `Tell Build: review only, don't push`. Choose a number to resolve the name.
4. Discard the preview and type `Back to TPM`.

To run the local fixtures, run `npm.cmd ci --ignore-scripts` and `npm.cmd test` from `voice-companion`.
