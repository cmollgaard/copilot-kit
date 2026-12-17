using System;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

// Separate entry point: no physical keystrokes, microphone, or work accounts.
internal sealed class Check : IRecording
{
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, int key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    static int started, stopped;
    static bool held, isolated;

    public void Start() { started++; }
    public byte[] Finish() { return new byte[24000]; }
    public void Dispose() { stopped++; }

    [STAThread]
    static int Main(string[] args)
    {
        isolated = Array.IndexOf(args, "--isolated") >= 0;
        int code = Overlay.Run(args, () => new Check(), () => held, Run, isolated);
        if (code != 0) return code;
        if (started != 3 || stopped != started || (!isolated && !ShortcutFree())) return 1;
        Console.WriteLine(isolated ? "Quit stopped the fixture without registering a shortcut."
            : "Quit stopped the active fixture and released Ctrl+Alt+Space.");
        return 0;
    }

    static bool ShortcutFree()
    {
        if (!RegisterHotKey(IntPtr.Zero, 2, 0x4003, 0x20)) return false;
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

    static async void Run(Overlay window)
    {
        try
        {
            if (window.Visible || window.CanRecord || (!isolated && ShortcutFree())) throw new Exception("Invalid initial state");
            // A WebView can own its thread's local focus while another app stays in the foreground.
            bool activated = false;
            window.Activated += (sender, e) => activated = true;
            held = true;
            window.Press();
            await Wait(window, "First shortcut shows consent, mic disabled.", () => window.Visible && started == 0,
                "document.getElementById('arm').textContent === 'Enable mic' && document.getElementById('count').textContent === '0' && document.getElementById('connect').offsetWidth > 0");
            held = false;
            await window.Browser.ExecuteScriptAsync("document.getElementById('arm').click()");
            await Wait(window, "Armed and hidden.", () => !window.Visible && window.CanRecord, "true");
            for (int i = 1; i <= 2; i++)
            {
                var foreground = GetForegroundWindow();
                held = true;
                window.Press();
                window.Press();
                await Wait(window, "Single hold visible without activation.", () =>
                    window.Visible && window.TopMost && !activated && foreground != window.Handle &&
                    GetForegroundWindow() == foreground && started == i,
                    "document.getElementById('micState').textContent === 'Recording'");
                held = false;
                await Wait(window, "Release closes input and offers local review.", () => stopped == i && !window.CanRecord,
                    "!document.getElementById('clip').hidden && document.getElementById('playback').src.startsWith('blob:')");
                if (activated || GetForegroundWindow() != foreground) throw new Exception("Foreground changed on release");
                held = true;
                window.Press();
                held = false;
                if (started != i) throw new Exception("Pending clip was replaced");
                if (i == 1)
                {
                    await Wait(window, "Clip can be held while loading real recipients.", () => true,
                        "document.getElementById('interpret').disabled && !document.getElementById('connect').disabled");
                    await window.Browser.ExecuteScriptAsync(@"
                        window.fixtureClip = document.getElementById('playback').src;
                        const originalFetch = window.fetch;
                        window.fetch = async (...args) => {
                            window.fetch = originalFetch;
                            await originalFetch(...args);
                            throw new TypeError('Simulated lost response');
                        };
                        document.getElementById('connect').click()");
                    await Wait(window, "A lost response offers a read-only status check.", () => true,
                        "document.getElementById('recover')?.offsetWidth > 0 && !document.getElementById('recover').disabled");
                    await window.Browser.ExecuteScriptAsync("document.getElementById('recover').click()");
                    await Wait(window, "Recovered the loaded TPM and retained the unsent clip.", () => !window.CanRecord,
                        "document.getElementById('recipient').textContent === 'TPM' && document.getElementById('mode').textContent === 'Live sessions' && document.getElementById('playback').src === window.fixtureClip && !document.getElementById('interpret').disabled");
                    await window.Browser.ExecuteScriptAsync("document.getElementById('drop').click()");
                }
                else
                {
                    await window.Browser.ExecuteScriptAsync("window.fixtureClip = document.getElementById('playback').src; document.getElementById('interpret').click()");
                    await Wait(window, "Failed interpretation retains the clip without retrying.", () => !window.CanRecord,
                        "document.getElementById('notice').textContent.includes('Fixture interpretation failed') && document.getElementById('playback').src === window.fixtureClip && !document.getElementById('drop').disabled && !document.getElementById('interpret').disabled");
                    await window.Browser.ExecuteScriptAsync("document.getElementById('interpret').click()");
                    await Wait(window, "Synthetic interpretation presents a one-off review.", () => window.Visible,
                        "!document.getElementById('review').hidden && !document.getElementById('playback').hasAttribute('src') && document.getElementById('destination').textContent === 'Design' && document.getElementById('message').textContent === 'Synthetic desktop trial'");
                    await window.Browser.ExecuteScriptAsync(@"
                        window.fetch = async (...args) => {
                            if (JSON.parse(args[1].body).action !== 'confirm') return originalFetch(...args);
                            window.fetch = originalFetch;
                            throw new TypeError('Simulated lost confirmation');
                        };
                        document.getElementById('confirm').click()");
                    await Wait(window, "Missing confirmation does not retry.", () => true,
                        "document.getElementById('recover').offsetWidth > 0 && !document.getElementById('recover').disabled");
                    await window.Browser.ExecuteScriptAsync("document.getElementById('recover').click()");
                    await Wait(window, "Uncertain approval cannot be reused and the draft remains readable.", () => !window.CanRecord,
                        "document.getElementById('confirm').hidden && !document.getElementById('discard').disabled && document.getElementById('delivery').textContent.includes('unconfirmed') && document.getElementById('message').textContent === 'Synthetic desktop trial'");
                    await window.Browser.ExecuteScriptAsync("document.getElementById('discard').click()");
                }
                await Wait(window, "Dismissed and ready for the next shortcut.", () => !window.Visible && window.CanRecord, "true");
            }
            held = true;
            window.Press();
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.Message);
            Environment.ExitCode = 1;
        }
        finally { window.Close(); }
    }
}
