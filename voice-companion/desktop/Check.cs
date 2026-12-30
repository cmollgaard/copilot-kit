using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;
using System.Threading.Tasks;
using System.Windows.Forms;
using CancellationToken = System.Threading.CancellationToken;

// Separate entry point: no physical keystrokes, microphone, or work accounts.
internal sealed class Check : IRecording
{
    const int Rate = 24000, BytesPerSecond = Rate * sizeof(short);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, int key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();
    static int started, stopped, snapshots;
    static bool held, isolated, activated, overlapping, conflict, f8Bound, commaBound;
    static Keys pressed;
    static string frame;
    static TaskCompletionSource<string> delayed;
    static byte[] pcm;

    public void Start() { started++; }
    public byte[] Finish() { return pcm; }
    public void Dispose() { stopped++; }

    static byte[] Speak(string phrase)
    {
        using (var stream = new MemoryStream())
        using (var synth = new SpeechSynthesizer())
        {
            synth.SetOutputToAudioStream(stream, new SpeechAudioFormatInfo(Rate, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
            synth.Speak(phrase);
            synth.SetOutputToNull();
            return stream.ToArray();
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        isolated = Array.IndexOf(args, "--isolated") >= 0;
        int code = Overlay.Run(args, () => new Check(), key => held && (key == pressed || overlapping),
            Capture, Run, isolated ? new Func<Keys, bool, bool>(Bind) : null);
        if (code != 0) return code;
        if (started == 0 || stopped != started || f8Bound || commaBound ||
            (!isolated && (!ShortcutFree() || !ShortcutFree(Keys.F8) || !ShortcutFree(Keys.Oemcomma)))) return 1;
        Console.WriteLine(isolated ? "Quit stopped the fixture without registering a shortcut."
            : "Quit stopped the active fixture and released all three shortcuts.");
        return 0;
    }

    static bool Bind(Keys key, bool enabled)
    {
        if (key == Keys.Oemcomma && enabled && conflict) return false;
        if (key == Keys.Oemcomma) commaBound = enabled;
        else f8Bound = enabled;
        return true;
    }

    static Task<string> Capture(CancellationToken stop)
    {
        snapshots++;
        return delayed == null ? Task.FromResult(frame) : delayed.Task;
    }

    sealed class PatternWindow : Form
    {
        protected override bool ShowWithoutActivation { get { return true; } }
    }

    static async Task<string> Pattern()
    {
        // Only this synthetic HWND is ever passed to PrintWindow. Never select the desktop or foreground.
        using (var form = new PatternWindow { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false,
            StartPosition = FormStartPosition.Manual, Location = new Point(SystemInformation.VirtualScreen.Right + 50, 0),
            BackColor = Color.DarkSlateBlue })
        {
            form.Paint += (sender, e) => e.Graphics.FillRectangle(Brushes.Gold, 0, 0, form.Width / 2, form.Height);
            form.Show();
            await Task.Yield();
            // Resize after Show so DWM backs the new, entirely off-screen window before the first read.
            form.Size = new Size(2000, 1000);
            var handle = form.Handle;
            // The first off-screen surface can still be blank while DWM creates it.
            string jpeg = null;
            for (int i = 0; jpeg == null && i < 10; i++)
            {
                if (i > 0) await Task.Delay(50);
                form.Refresh();
                DwmFlush();
                jpeg = await Task.Run(() => WindowStill.Render(handle, CancellationToken.None));
            }
            if (jpeg == null) throw new Exception("Synthetic window did not render.");
            using (var stream = new MemoryStream(Convert.FromBase64String(jpeg)))
            using (var image = new Bitmap(stream))
            {
                if (image.Width != Math.Min(form.Width, 1600) || image.Height > 1600 ||
                    image.GetPixel(image.Width / 4, 50) == image.GetPixel(3 * image.Width / 4, 50))
                    throw new Exception("Invalid JPEG size or content.");
            }
            if (!SetWindowDisplayAffinity(form.Handle, 0x11) || WindowStill.Render(form.Handle, CancellationToken.None) != null)
                throw new Exception("A protected window must not be captured.");
            if (!WindowStill.Excluded("VoiceCompanion-fixture") || !WindowStill.Excluded("explorer") ||
                !WindowStill.Excluded("ShellExperienceHost")) throw new Exception("Excluded an incorrect process.");
            return jpeg;
        }
    }

    static bool ShortcutFree(Keys key = Keys.Space)
    {
        if (!RegisterHotKey(IntPtr.Zero, 2, key == Keys.F8 ? 0x4000u : 0x4003u, (int)key)) return false;
        return UnregisterHotKey(IntPtr.Zero, 2);
    }

    static bool AtTopRight(Rectangle area, Rectangle bounds, uint dpi)
    {
        return area.Contains(bounds) && bounds.Width > 0 && bounds.Height > 0 &&
            Math.Abs(area.Right - bounds.Right - 16 * dpi / 96.0) <= 0.5 &&
            Math.Abs(bounds.Top - area.Top - 48 * dpi / 96.0) <= 0.5;
    }

    static bool IsTopMost(Overlay window)
    {
        const int GwlExStyle = -20, WsExTopMost = 0x00000008;
        return (GetWindowLong(window.Handle, GwlExStyle) & WsExTopMost) != 0;
    }

    static void CheckPlacement()
    {
        foreach (var area in new[] { new Rectangle(-1920, -240, 1880, 1040), new Rectangle(1920, 40, 480, 360) })
        foreach (uint dpi in new uint[] { 96, 120, 144, 192 })
        {
            var compact = Overlay.Placement(area, 100, dpi);
            var tall = Overlay.Placement(area, 1200, dpi);
            if (!AtTopRight(area, compact, dpi) || !AtTopRight(area, tall, dpi) ||
                tall.Top != compact.Top || tall.Right != compact.Right || tall.Bottom <= compact.Bottom)
                throw new Exception("Compact overlay did not grow down from the scaled top-right anchor.");
        }
    }

    static async Task Wait(Overlay window, string label, Func<bool> native, string expression)
    {
        for (int i = 0; i < 100; i++)
        {
            if (native() && await window.Browser.ExecuteScriptAsync(expression) == "true")
            {
                if (activated) throw new Exception("Overlay activated during: " + label);
                Console.WriteLine(label);
                return;
            }
            await Task.Delay(40);
        }
        throw new Exception(String.Format("Not observed: {0} visible={1}, top={2}, foreground={3}, started={4}, stopped={5}, UI matched={6}",
            label, window.Visible, IsTopMost(window), GetForegroundWindow() == window.Handle,
            started, stopped, await window.Browser.ExecuteScriptAsync(expression)));
    }

    static async Task Hold(Overlay window, Keys key)
    {
        int before = started, beforeSnapshots = snapshots;
        pressed = key;
        held = true;
        var foreground = GetForegroundWindow();
        window.Press(key);
        overlapping = true;
        window.Press(Keys.Oemcomma);
        window.Press(Keys.F8);
        window.Press();
        overlapping = false;
        var area = Screen.FromControl(window).WorkingArea;
        string status = key != Keys.Oemcomma ? "Audio only" : delayed != null ? "Checking active window..." :
            frame == null ? "Window unavailable. Audio only." : "Window still attached";
        await Wait(window, key + " hold / " + status, () =>
            window.Visible && IsTopMost(window) && started == before + 1 && AtTopRight(area, window.Bounds, GetDpiForWindow(window.Handle)),
            "byId('micState').textContent === 'Recording' && byId('attachment').textContent === '" + status + "'");
        if (snapshots != beforeSnapshots + (key == Keys.Oemcomma ? 1 : 0)) throw new Exception("Shortcut mode changed.");
        if (GetForegroundWindow() != foreground) throw new Exception("Hold changed foreground focus.");
    }

    static async Task Say(Overlay window, string phrase, string result, Keys key = Keys.Space)
    {
        pcm = Speak(phrase);
        if (pcm.Length < BytesPerSecond) Array.Resize(ref pcm, BytesPerSecond);
        await Hold(window, key);
        await Task.Delay(1050);
        held = false;
        await Wait(window, phrase, () => stopped == started, result);
    }

    static async Task Tap(Overlay window, Keys key, int holdMs, int clipMs)
    {
        pcm = new byte[BytesPerSecond * clipMs / 1000];
        pcm[0] = 1;
        var uploads = await window.Browser.ExecuteScriptAsync("window.uploads");
        await Hold(window, key);
        held = false;
        window.Poll(holdMs);
        await Wait(window, String.Format("Ignored {0} ms hold / {1} ms clip.", holdMs, clipMs),
            () => !window.Visible && window.CanRecord && stopped == started,
            "byId('notice').hidden && byId('review').hidden && byId('recover').hidden");
        if (await window.Browser.ExecuteScriptAsync("window.uploads") != uploads)
            throw new Exception("A tap reached the server.");
    }

    static async void Run(Overlay window)
    {
        try
        {
            CheckPlacement();
            frame = await Pattern();
            if (window.Visible || window.CanRecord || (!isolated && (ShortcutFree() || !ShortcutFree(Keys.F8) || !ShortcutFree(Keys.Oemcomma))))
                throw new Exception("Invalid initial shortcut state or optional shortcut unavailable.");
            window.Activated += (sender, e) => activated = true;
            await window.Browser.ExecuteScriptAsync(@"
                window.byId = id => document.getElementById(id);
                const request = window.fetch;
                window.uploads = window.prepares = 0;
                window.fetch = (...args) => {
                    const { action } = JSON.parse(args[1].body);
                    if (action === 'release') window.uploads++;
                    if (action === 'prepare') window.prepares++;
                    return request(...args);
                };
                window.loseReply = action => {
                    const original = window.fetch;
                    window.fetch = async (...args) => {
                        if (JSON.parse(args[1].body).action !== action) return original(...args);
                        window.fetch = original;
                        await original(...args);
                        throw new TypeError('Fixture dropped a reply');
                    };
                };");
            held = false;
            window.Press(Keys.Oemcomma);
            if (window.Visible || snapshots != 0) throw new Exception("Window shortcut available without consent.");
            window.Press();
            await Wait(window, "First shortcut shows consent, mic disabled.", () => window.Visible && started == 0,
                "byId('arm').disabled && !byId('f8').checked && !byId('windowShortcut').checked && byId('connect').offsetWidth > 0 && " +
                "byId('connect').textContent === 'Load fixture sessions' && byId('source').textContent === 'Fixture hosts'");
            var area = Screen.FromControl(window).WorkingArea;
            await window.Browser.ExecuteScriptAsync("byId('viewMode').click()");
            await Wait(window, "Sessions & typing is centered.", () => area.Contains(window.Bounds) &&
                Math.Abs((window.Left - area.Left) - (area.Right - window.Right)) <= 1, "!document.documentElement.classList.contains('compact')");
            await window.Browser.ExecuteScriptAsync("byId('viewMode').click()");
            await Wait(window, "Compact view returns to the top right.",
                () => AtTopRight(area, window.Bounds, GetDpiForWindow(window.Handle)), "document.documentElement.classList.contains('compact')");
            await window.Browser.ExecuteScriptAsync("loseReply('connect'); byId('connect').click()");
            await Wait(window, "Lost load reply.", () => !window.CanRecord, "!byId('recover').hidden && !byId('recover').disabled");
            await window.Browser.ExecuteScriptAsync("byId('recover').click()");
            await Wait(window, "Recovered TPM without enabling the mic.", () => !window.CanRecord,
                "byId('recipient').textContent === 'TPM' && !byId('arm').disabled && byId('arm').textContent.includes('auto-send')");
            await window.Browser.ExecuteScriptAsync("byId('f8').click()");
            if (isolated)
            {
                conflict = true;
                await window.Browser.ExecuteScriptAsync("byId('windowShortcut').click(); byId('arm').click()");
                await Wait(window, "Conflict left mic off, preference unchanged and F8 free.", () => !window.CanRecord && !f8Bound && !commaBound,
                    "window.prepares === 0 && byId('notice').textContent.includes('in use') && !byId('windowShortcut').checked");
                conflict = false;
                await window.Browser.ExecuteScriptAsync("loseReply('prepare'); byId('arm').click()");
                await Wait(window, "Lost recipient check left capture blocked.", () => !window.CanRecord && !f8Bound && !commaBound,
                    "!byId('recover').hidden && !byId('recover').disabled");
                await window.Browser.ExecuteScriptAsync("byId('recover').click()");
                await Wait(window, "Recovered without arming.", () => !window.CanRecord, "!byId('arm').disabled");
            }
            await window.Browser.ExecuteScriptAsync("byId('windowShortcut').click(); byId('arm').click()");
            await Wait(window, "Armed and hidden.", () => !window.Visible && window.CanRecord, "byId('f8').checked && byId('windowShortcut').checked");
            if (!isolated && (ShortcutFree(Keys.F8) || ShortcutFree(Keys.Oemcomma))) throw new Exception("Shortcut not registered.");

            window.Press(Keys.F8);
            if (window.Visible || started != 0) throw new Exception("An already released shortcut opened the overlay.");
            await Tap(window, Keys.Space, 999, 1000);
            delayed = new TaskCompletionSource<string>();
            await Tap(window, Keys.Oemcomma, 999, 1000);
            pcm = Speak("Check.");
            Array.Resize(ref pcm, BytesPerSecond);
            await Hold(window, Keys.F8);
            delayed.SetResult(frame);
            delayed = null;
            held = false;
            window.Poll(1000);
            await Wait(window, "Exactly one second accepted.", () => window.CanRecord && stopped == started,
                "window.uploads === 1 && byId('notice').textContent.includes('accepted the turn for TPM')");
            await Hold(window, Keys.Oemcomma);
            window.Poll(30000);
            held = false;
            await Wait(window, "Timeout discarded.", () => window.CanRecord, "byId('notice').textContent.includes('limit')");

            await Say(window, "Tell Design, review the plan.",
                "byId('notice').textContent.includes('accepted the turn for Design') && byId('recipient').textContent === 'TPM' && byId('review').hidden", Keys.F8);
            await Wait(window, "Receipt hides automatically.", () => !window.Visible && window.CanRecord, "true");
            await Say(window, "Review this window.", "byId('notice').textContent.includes('accepted the turn for TPM')", Keys.Oemcomma);
            await Say(window, "Switch to Design. Discard.",
                "byId('notice').textContent.includes('Cancelled') && byId('recipient').textContent === 'TPM'", Keys.Oemcomma);
            var saved = frame;
            frame = null;
            await Say(window, "Audio only.", "byId('notice').textContent.includes('accepted the turn for TPM')", Keys.Oemcomma);
            frame = saved;
            delayed = new TaskCompletionSource<string>();
            await Say(window, "Slow window.", "byId('notice').textContent.includes('accepted the turn for TPM') && " +
                "byId('attachment').textContent === 'Window unavailable. Audio only.'", Keys.Oemcomma);
            delayed.SetResult(frame);
            delayed = null;
            await Hold(window, Keys.Oemcomma);
            held = false;
            SendMessage(window.Handle, 0x02B1, new IntPtr(7), IntPtr.Zero);
            await Wait(window, "Lock cancelled the window hold and disarmed.", () => !window.CanRecord && !commaBound && !f8Bound,
                "byId('notice').textContent.includes('discarded') && byId('arm').textContent.includes('Enable')");
            await window.Browser.ExecuteScriptAsync("byId('arm').click()");
            await Wait(window, "Rearmed after explicit consent.", () => window.CanRecord && !window.Visible, "true");
            await Say(window, "Tell Build, check the release.", "byId('choices').children.length === 2");
            await Say(window, "Number two. Discard.", "byId('notice').textContent.includes('Cancelled') && byId('clarify').hidden");
            await Say(window, "Tell Build, do not discard the patch.", "byId('choices').children.length === 2", Keys.F8);
            await Tap(window, Keys.Oemcomma, 1000, 999);
            await Say(window, "Number two.", "byId('notice').textContent.includes('queued follow-up for Build Web')");
            await Say(window, "An unclear ending.", "byId('notice').textContent.includes('Unclear') && byId('review').hidden");
            await window.Browser.ExecuteScriptAsync("loseReply('confirm')");
            await Say(window, "Only once.", "!byId('recover').hidden && !byId('recover').disabled");
            await window.Browser.ExecuteScriptAsync("byId('recover').click()");
            await Wait(window, "Unconfirmed draft retained without retry.", () => !window.CanRecord,
                "byId('confirm').hidden && !byId('discard').disabled && byId('delivery').textContent.includes('unconfirmed') && byId('message').textContent === 'Only once'");
            await window.Browser.ExecuteScriptAsync("byId('discard').click()");
            await Wait(window, "Dismissed and ready.", () => !window.Visible && window.CanRecord, "true");
            await Say(window, "Hold locally.", "byId('notice').textContent.includes('Waiting locally') && " +
                "byId('mode').textContent.includes('offline') && !byId('text').disabled && byId('review').hidden", Keys.Oemcomma);
            await window.Browser.ExecuteScriptAsync("byId('viewMode').click(); byId('outbox').open = true; byId('deliveries').querySelector('button').click()");
            await Wait(window, "Offline text available for review.", () => window.CanRecord,
                "byId('deliveries').querySelector('.payload').textContent === 'Hold locally'");
            await window.Browser.ExecuteScriptAsync("byId('deliveries').querySelector('button:last-child').click()");
            await Wait(window, "Cancelled waiting message.", () => window.CanRecord,
                "!byId('deliveries').children.length && byId('notice').textContent.includes('Removed')");
            await window.Browser.ExecuteScriptAsync("byId('viewMode').click()");
            await Hold(window, Keys.F8);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.Message);
            Environment.ExitCode = 1;
        }
        finally { window.Close(); }
    }
}
