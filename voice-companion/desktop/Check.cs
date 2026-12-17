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
    static bool held;

    public void Start() { started++; }
    public byte[] Finish() { return new byte[24000]; }
    public void Dispose() { stopped++; }

    [STAThread]
    static int Main(string[] args)
    {
        int code = Overlay.Run(args, () => new Check(), () => held, Run);
        if (code != 0) return code;
        if (started != 3 || stopped != started || !ShortcutFree()) return 1;
        Console.WriteLine("Quit stopped the active fixture and released Ctrl+Alt+Space.");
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
            if (window.Visible || window.CanRecord || ShortcutFree()) throw new Exception("Invalid initial state");
            // A WebView can own its thread's local focus while another app stays in the foreground.
            bool activated = false;
            window.Activated += (sender, e) => activated = true;
            held = true;
            window.Press();
            await Wait(window, "First shortcut shows consent, mic disabled.", () => window.Visible && started == 0,
                "document.getElementById('arm').textContent === 'Enable mic'");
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
                    "document.getElementById('micState').textContent === 'Recording' && document.getElementById('recipient').textContent === 'TPM'");
                held = false;
                await Wait(window, "Release closes input and offers local review.", () => stopped == i && !window.CanRecord,
                    "!document.getElementById('clip').hidden && document.getElementById('playback').src.startsWith('blob:')");
                if (activated || GetForegroundWindow() != foreground) throw new Exception("Foreground changed on release");
                held = true;
                window.Press();
                held = false;
                if (started != i) throw new Exception("Pending clip was replaced");
                if (i == 1)
                    await window.Browser.ExecuteScriptAsync("document.getElementById('drop').click()");
                else
                {
                    await window.Browser.ExecuteScriptAsync("document.getElementById('interpret').click()");
                    await Wait(window, "Synthetic interpretation presents a one-off review.", () => window.Visible,
                        "!document.getElementById('review').hidden && document.getElementById('destination').textContent === 'Design' && document.getElementById('message').textContent === 'Synthetic desktop trial'");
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
