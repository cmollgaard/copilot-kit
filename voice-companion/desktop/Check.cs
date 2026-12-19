using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;
using System.Threading.Tasks;

// Separate entry point: no physical keystrokes, microphone, or work accounts.
internal sealed class Check : IRecording
{
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, int key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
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
            synth.SetOutputToAudioStream(stream, new SpeechAudioFormatInfo(24000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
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

    static async Task Wait(Overlay window, string label, Func<bool> native, string expression)
    {
        for (int i = 0; i < 100; i++)
        {
            if (native() && await window.Browser.ExecuteScriptAsync(expression) == "true")
            {
                Console.WriteLine(label);
                return;
            }
            await Task.Delay(40);
        }
        throw new Exception(String.Format("Not observed: {0} visible={1}, top={2}, foreground={3}, started={4}, stopped={5}, UI matched={6}",
            label, window.Visible, window.TopMost, GetForegroundWindow() == window.Handle,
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
        await Wait(window, single ? "F8 hold." : "Chord hold.", () =>
            window.Visible && window.TopMost && started == before + 1, "byId('micState').textContent === 'Recording'");
        if (activated || GetForegroundWindow() != foreground) throw new Exception("Hold changed foreground focus.");
    }

    static async Task Say(Overlay window, string phrase, string result, bool single = false)
    {
        pcm = Speak(phrase);
        await Hold(window, single);
        await Task.Delay(450);
        held = false;
        await Wait(window, phrase, () => stopped == started && !activated, result);
    }

    static async void Run(Overlay window)
    {
        try
        {
            if (window.Visible || window.CanRecord || (!isolated && (ShortcutFree() || !ShortcutFree(true))))
                throw new Exception("Invalid initial shortcut state or F8 unavailable.");
            window.Activated += (sender, e) => activated = true;
            await window.Browser.ExecuteScriptAsync(@"
                window.byId = id => document.getElementById(id);
                window.loseReply = action => {
                    const original = window.fetch;
                    window.fetch = async (...args) => {
                        if (JSON.parse(args[1].body).action !== action) return original(...args);
                        window.fetch = original;
                        await original(...args);
                        throw new TypeError('Fixture dropped a reply');
                    };
                };");
            held = true;
            window.Press();
            await Wait(window, "First shortcut shows consent, mic disabled.", () => window.Visible && started == 0,
                "byId('arm').disabled && !byId('f8').checked && byId('connect').offsetWidth > 0");
            held = false;
            await window.Browser.ExecuteScriptAsync("loseReply('connect'); byId('connect').click()");
            await Wait(window, "Lost load reply.", () => !window.CanRecord, "!byId('recover').hidden && !byId('recover').disabled");
            await window.Browser.ExecuteScriptAsync("byId('recover').click()");
            await Wait(window, "Recovered TPM without enabling the mic.", () => !window.CanRecord,
                "byId('recipient').textContent === 'TPM' && !byId('arm').disabled && byId('arm').textContent.includes('auto-send')");
            await window.Browser.ExecuteScriptAsync("byId('f8').click(); byId('arm').click()");
            await Wait(window, "Armed and hidden.", () => !window.Visible && window.CanRecord, "byId('f8').checked");
            if (!isolated && ShortcutFree(true)) throw new Exception("F8 was not registered.");

            await Hold(window, false);
            held = false;
            window.Poll(100);
            await Wait(window, "Tap discarded.", () => window.CanRecord, "byId('notice').textContent.includes('Nothing sent')");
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
            await Say(window, "Number two.", "byId('notice').textContent.includes('queued follow-up for Build Web')");
            await Say(window, "An unclear ending.", "byId('notice').textContent.includes('Unclear') && byId('review').hidden");
            await window.Browser.ExecuteScriptAsync("loseReply('confirm')");
            await Say(window, "Only once.", "!byId('recover').hidden && !byId('recover').disabled");
            await window.Browser.ExecuteScriptAsync("byId('recover').click()");
            await Wait(window, "Unconfirmed draft retained without retry.", () => !window.CanRecord,
                "byId('confirm').hidden && !byId('discard').disabled && byId('delivery').textContent.includes('unconfirmed') && byId('message').textContent === 'Only once'");
            await window.Browser.ExecuteScriptAsync("byId('discard').click()");
            await Wait(window, "Dismissed and ready.", () => !window.Visible && window.CanRecord, "true");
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
