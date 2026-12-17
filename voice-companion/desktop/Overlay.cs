using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class Overlay : Form
{
    const int HotkeyId = 1, WmHotkey = 0x0312;
    const uint ControlAltNoRepeat = 0x4003;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, int key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly NotifyIcon tray = new NotifyIcon { Icon = SystemIcons.Information };
    readonly ToolStripMenuItem disarm = new ToolStripMenuItem("Disable microphone");
    readonly Timer release = new Timer { Interval = 20 };
    readonly Stopwatch duration = new Stopwatch();
    readonly Func<IRecording> recorder;
    readonly Func<bool> held;
    IRecording recording;
    bool registered, armed, available;
    int height = 190;
    internal bool Ready { get; private set; }
    internal bool CanRecord { get { return armed && available; } }
    internal CoreWebView2 Browser { get { return view.CoreWebView2; } }

    [STAThread]
    static int Main(string[] args)
    {
        return Run(args, () => new Microphone(), ShortcutHeld, null);
    }

    internal static int Run(string[] args, Func<IRecording> recorder, Func<bool> held, Action<Overlay> check,
        bool isolated = false)
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var form = new Overlay(recorder, held))
        {
            if (check == null || !isolated)
            {
                if (!RegisterHotKey(form.Handle, HotkeyId, ControlAltNoRepeat, (int)Keys.Space)) return 2;
                form.registered = true;
            }
            Application.ThreadException += (sender, e) => form.Fail();
            form.BeginInvoke(new Action(() => form.LoadPage(args[0] + "/#overlay", args[1], check)));
            Task.Run(() => {
                // The launcher owns this pipe. Losing it must also stop capture and release the shortcut.
                Console.OpenStandardInput().ReadByte();
                if (form.IsHandleCreated) form.BeginInvoke(new Action(form.Close));
            });
            Application.Run();
        }
        return Environment.ExitCode;
    }

    Overlay(Func<IRecording> recorder, Func<bool> held)
    {
        this.recorder = recorder;
        this.held = held;
        Text = "Voice companion";
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        Controls.Add(view);
        Position();
        var menu = new ContextMenuStrip();
        menu.Items.Add("Open companion", null, (s, e) => OpenSettings());
        disarm.Click += (s, e) => Arm(false);
        menu.Items.Add(disarm);
        menu.Items.Add("Quit voice companion", null, (s, e) => Close());
        tray.ContextMenuStrip = menu;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) OpenSettings(); };
        release.Tick += (s, e) => {
            if (!held() || duration.ElapsedMilliseconds >= 30000) Finish(true);
        };
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    async void LoadPage(string url, string profile, Action<Overlay> check)
    {
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(environment);
            Browser.Settings.AreDefaultContextMenusEnabled = false;
            Browser.Settings.AreBrowserAcceleratorKeysEnabled = false;
            Browser.Settings.IsZoomControlEnabled = false;
            Browser.NavigationStarting += (s, e) => { e.Cancel = e.Uri != url; };
            Browser.NewWindowRequested += (s, e) => { e.Handled = true; };
            Browser.ProcessFailed += (s, e) => Fail();
            Browser.WebMessageReceived += (s, e) => {
                if (e.Source == url) Receive(e.TryGetWebMessageAsString());
            };
            Browser.Navigate(url);
            for (int i = 0; !Ready && !IsDisposed && i < 200; i++) await Task.Delay(100);
            if (IsDisposed) return;
            if (!Ready) { Fail(); return; }
            if (check != null) check(this);
        }
        catch (Exception) { Fail(); }
    }

    void Fail()
    {
        Environment.ExitCode = 1;
        if (!IsDisposed) Close();
    }

    void Position()
    {
        var area = (Visible ? Screen.FromControl(this) : Screen.FromPoint(Cursor.Position)).WorkingArea;
        double scale = GetDpiForWindow(Handle) / 96.0;
        int width = Math.Min(area.Width - 32, (int)((height == 0 ? 1040 : 420) * scale));
        int size = Math.Min(area.Height - 48, (int)Math.Ceiling((height == 0 ? 760 : height) * scale));
        Bounds = new Rectangle(area.Left + (area.Width - width) / 2, area.Bottom - size - 24, width, size);
    }

    void OpenSettings()
    {
        if (!Ready || recording != null) return;
        Browser.PostWebMessageAsString("expand");
        Position();
        Show();
    }

    void Arm(bool enable)
    {
        if (!enable && recording != null) Finish(false);
        armed = enable;
        disarm.Enabled = enable;
        tray.Text = "Voice companion | Ctrl+Alt+Space | " + (armed ? "Hold to talk" : "Mic disabled");
        Browser.PostWebMessageAsString(armed ? "armed" : "disarmed");
    }

    void Receive(string message)
    {
        int size;
        switch (message)
        {
            case "ready":
                Ready = true;
                Arm(false);
                if (registered)
                {
                    tray.Visible = true;
                    Console.WriteLine("Voice companion ready | Ctrl+Alt+Space | Mic disabled | Right-click the tray icon to quit.");
                }
                break;
            case "allow": available = true; break;
            case "block": available = false; break;
            case "arm": Arm(true); break;
            case "disarm": Arm(false); break;
            case "hide": if (recording == null) Hide(); break;
            case "quit": BeginInvoke(new Action(Close)); break;
            default:
                if (message.StartsWith("height:") && int.TryParse(message.Substring(7), out size))
                {
                    height = size == 0 ? 0 : Math.Max(90, Math.Min(size, 1200));
                    Position();
                }
                break;
        }
    }

    // No keyboard hook. Only check the registered chord, and only after WM_HOTKEY.
    static bool ShortcutHeld()
    {
        return GetAsyncKeyState((int)Keys.ControlKey) < 0 && GetAsyncKeyState((int)Keys.Menu) < 0 &&
            GetAsyncKeyState((int)Keys.Space) < 0;
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmHotkey && message.WParam.ToInt32() == HotkeyId)
        {
            Press();
            return;
        }
        if (message.Msg == 0x0218 && message.WParam.ToInt32() == 4 && recording != null) Finish(false);
        base.WndProc(ref message);
    }

    internal void Press()
    {
        if (!Ready || recording != null) return;
        if (!Visible) { Position(); Show(); }
        if (!CanRecord || !held()) return;
        available = false;
        recording = recorder();
        try
        {
            recording.Start();
            duration.Restart();
            release.Start();
            Browser.PostWebMessageAsString("recording");
        }
        catch (InvalidOperationException)
        {
            Finish(false);
            Browser.PostWebMessageAsString("device-error");
        }
    }

    void Finish(bool review)
    {
        release.Stop();
        var capture = recording;
        recording = null;
        byte[] samples;
        using (capture) samples = review ? capture.Finish() : null;
        Browser.PostWebMessageAsString(review ? "pcm:" + Convert.ToBase64String(samples) : "cancelled");
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        Ready = false;
        release.Dispose();
        if (registered && !UnregisterHotKey(Handle, HotkeyId)) Environment.ExitCode = 1;
        tray.Dispose();
        if (recording != null) recording.Dispose();
        base.OnFormClosed(e);
        Application.ExitThread();
    }
}
