using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;
using System.Threading.Tasks;
using System.Windows.Forms;

// Separate entry point: no physical keystrokes, microphone, or work accounts.
internal sealed class Check : IRecording
{
    const int Rate = 24000, BytesPerSecond = Rate * sizeof(short);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, int key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    static int started, stopped;
    static bool held, isolated, useF8, activated;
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
        int code = Overlay.Run(args, () => new Check(), single => single == useF8 && held, Run, isolated);
        if (code != 0) return code;
        if (started == 0 || stopped != started || (!isolated && (!ShortcutFree() || !ShortcutFree(true)))) return 1;
        Console.WriteLine(isolated ? "Quit stopped the fixture without registering a shortcut."
            : "Quit stopped the active fixture and released Ctrl+Alt+Space and F8.");
        return 0;
    }

    static bool ShortcutFree(bool single = false)
    {
        if (!RegisterHotKey(IntPtr.Zero, 2, single ? 0x4000u : 0x4003u, single ? 0x77 : 0x20)) return false;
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

    static async Task Hold(Overlay window, bool single)
    {
        int before = started;
        useF8 = single;
        held = true;
        var foreground = GetForegroundWindow();
        window.Press(single);
        window.Press(single);
        var area = Screen.FromControl(window).WorkingArea;
        await Wait(window, single ? "F8 hold." : "Chord hold.", () =>
            window.Visible && IsTopMost(window) && started == before + 1 && AtTopRight(area, window.Bounds, GetDpiForWindow(window.Handle)),
            "byId('micState').textContent === 'Recording'");
        if (GetForegroundWindow() != foreground) throw new Exception("Hold changed foreground focus.");
    }

    static async Task Say(Overlay window, string phrase, string result, bool single = false)
    {
        pcm = Speak(phrase);
        if (pcm.Length < BytesPerSecond) Array.Resize(ref pcm, BytesPerSecond);
        await Hold(window, single);
        await Task.Delay(1050);
        held = false;
        await Wait(window, phrase, () => stopped == started, result);
    }

    static async Task Tap(Overlay window, bool single, int holdMs, int clipMs)
    {
        pcm = new byte[BytesPerSecond * clipMs / 1000];
        pcm[0] = 1;
        var uploads = await window.Browser.ExecuteScriptAsync("window.uploads");
        await Hold(window, single);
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
            if (window.Visible || window.CanRecord || (!isolated && (ShortcutFree() || !ShortcutFree(true))))
                throw new Exception("Invalid initial shortcut state or F8 unavailable.");
            window.Activated += (sender, e) => activated = true;
            await window.Browser.ExecuteScriptAsync(@"
                window.byId = id => document.getElementById(id);
                const request = window.fetch;
                window.uploads = 0;
                window.fetch = (...args) => {
                    if (JSON.parse(args[1].body).action === 'release') window.uploads++;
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
            window.Press();
            await Wait(window, "First shortcut shows consent, mic disabled.", () => window.Visible && started == 0,
                "byId('arm').disabled && !byId('f8').checked && byId('connect').offsetWidth > 0 && " +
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
            await window.Browser.ExecuteScriptAsync("byId('f8').click(); byId('arm').click()");
            await Wait(window, "Armed and hidden.", () => !window.Visible && window.CanRecord, "byId('f8').checked");
            if (!isolated && ShortcutFree(true)) throw new Exception("F8 was not registered.");

            window.Press(true);
            if (window.Visible || started != 0) throw new Exception("An already released shortcut opened the overlay.");
            await Tap(window, false, 999, 1000);
            pcm = Speak("Check.");
            Array.Resize(ref pcm, BytesPerSecond);
            await Hold(window, true);
            held = false;
            window.Poll(1000);
            await Wait(window, "Exactly one second accepted.", () => window.CanRecord && stopped == started,
                "window.uploads === 1 && byId('notice').textContent.includes('accepted the turn for TPM')");
            await Hold(window, true);
            window.Poll(30000);
            held = false;
            await Wait(window, "Timeout discarded.", () => window.CanRecord, "byId('notice').textContent.includes('limit')");

            await Say(window, "Tell Design, review the plan.",
                "byId('notice').textContent.includes('accepted the turn for Design') && byId('recipient').textContent === 'TPM' && byId('review').hidden", true);
            await Wait(window, "Receipt hides automatically.", () => !window.Visible && window.CanRecord, "true");
            await Say(window, "Switch to Design. Discard.",
                "byId('notice').textContent.includes('Cancelled') && byId('recipient').textContent === 'TPM'");
            await Say(window, "Tell Build, check the release.", "byId('choices').children.length === 2");
            await Say(window, "Number two. Discard.", "byId('notice').textContent.includes('Cancelled') && byId('clarify').hidden");
            await Say(window, "Tell Build, do not discard the patch.", "byId('choices').children.length === 2", true);
            await Tap(window, true, 1000, 999);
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
                "byId('mode').textContent.includes('offline') && !byId('text').disabled && byId('review').hidden", true);
            await window.Browser.ExecuteScriptAsync("byId('viewMode').click(); byId('outbox').open = true; byId('deliveries').querySelector('button').click()");
            await Wait(window, "Offline text available for review.", () => window.CanRecord,
                "byId('deliveries').querySelector('.payload').textContent === 'Hold locally'");
            await window.Browser.ExecuteScriptAsync("byId('deliveries').querySelector('button:last-child').click()");
            await Wait(window, "Cancelled waiting message.", () => window.CanRecord,
                "!byId('deliveries').children.length && byId('notice').textContent.includes('Removed')");
            await window.Browser.ExecuteScriptAsync("byId('viewMode').click()");
            await Hold(window, true);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.Message);
            Environment.ExitCode = 1;
        }
        finally { window.Close(); }
    }
}
