using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using CancellationToken = System.Threading.CancellationToken;
using CancellationTokenSource = System.Threading.CancellationTokenSource;

internal sealed class Overlay : Form
{
    const int HotkeyId = 1, F8Id = 2, CommaId = 3, WmHotkey = 0x0312;
    const uint ControlAltNoRepeat = 0x4003, NoRepeat = 0x4000;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, int key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("wtsapi32.dll")] static extern bool WTSRegisterSessionNotification(IntPtr window, uint flags);
    [DllImport("wtsapi32.dll")] static extern bool WTSUnRegisterSessionNotification(IntPtr window);

    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly NotifyIcon tray = new NotifyIcon { Icon = SystemIcons.Information };
    readonly ToolStripMenuItem disarm = new ToolStripMenuItem("Disable microphone");
    readonly Timer release = new Timer { Interval = 20 };
    readonly Stopwatch duration = new Stopwatch();
    readonly Func<IRecording> recorder;
    readonly Func<Keys, bool> held;
    readonly Func<CancellationToken, Task<string>> snapshot;
    readonly Func<Keys, bool, bool> fixtureBinding;
    IRecording recording;
    bool registered, armed, available, f8, comma;
    Keys heldKey;
    CancellationTokenSource stillStop;
    Task<string> stillJob;
    string still;
    int height = 190;
    internal bool Ready { get; private set; }
    internal bool CanRecord { get { return armed && available; } }
    internal CoreWebView2 Browser { get { return view.CoreWebView2; } }

    [STAThread]
    static int Main(string[] args)
    {
        return Run(args, () => new Microphone(), ShortcutHeld, WindowStill.Start, null);
    }

    internal static int Run(string[] args, Func<IRecording> recorder, Func<Keys, bool> held,
        Func<CancellationToken, Task<string>> snapshot, Action<Overlay> check, Func<Keys, bool, bool> fixtureBinding = null)
    {
        var input = new System.IO.StreamReader(Console.OpenStandardInput(), System.Text.Encoding.ASCII);
        string authorization = input.ReadLine();
        if (authorization == null || !authorization.StartsWith("Bearer ")) return 1;
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var form = new Overlay(recorder, held, snapshot, fixtureBinding))
        {
            if (!WTSRegisterSessionNotification(form.Handle, 0)) return 3;
            if (fixtureBinding == null)
            {
                if (!RegisterHotKey(form.Handle, HotkeyId, ControlAltNoRepeat, (int)Keys.Space)) return 2;
                form.registered = true;
            }
            Application.ThreadException += (sender, e) => form.Fail();
            form.BeginInvoke(new Action(() => form.LoadPage(args[0], args[1], authorization, check)));
            Task.Run(() => {
                // The launcher owns this pipe. Losing it must also stop capture and release the shortcut.
                input.Read();
                if (form.IsHandleCreated) form.BeginInvoke(new Action(form.Close));
            });
            Application.Run();
        }
        return Environment.ExitCode;
    }

    Overlay(Func<IRecording> recorder, Func<Keys, bool> held, Func<CancellationToken, Task<string>> snapshot,
        Func<Keys, bool, bool> fixtureBinding)
    {
        this.recorder = recorder;
        this.held = held;
        this.snapshot = snapshot;
        this.fixtureBinding = fixtureBinding;
        Text = "Voice companion";
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Controls.Add(view);
        Position();
        var menu = new ContextMenuStrip();
        menu.Items.Add("Open companion", null, (s, e) => OpenSettings());
        disarm.Click += (s, e) => Arm(false);
        menu.Items.Add(disarm);
        menu.Items.Add("Quit voice companion", null, (s, e) => Close());
        tray.ContextMenuStrip = menu;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) OpenSettings(); };
        release.Tick += (s, e) => Poll(duration.ElapsedMilliseconds);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    // Form.TopMost refocuses the active control on Show(), even with ShowWithoutActivation.
    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.ExStyle |= 0x00000008; // WS_EX_TOPMOST
            return parameters;
        }
    }

    async void LoadPage(string origin, string profile, string authorization, Action<Overlay> check)
    {
        try
        {
            string url = origin + "/#overlay", api = origin + "/api";
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(environment);
            Browser.AddWebResourceRequestedFilter(api, CoreWebView2WebResourceContext.All);
            Browser.WebResourceRequested += (s, e) => {
                if (e.Request.Uri == api && e.Request.Method == "POST" && Browser.Source == url)
                    e.Request.Headers.SetHeader("Authorization", authorization);
            };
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
        uint dpi = GetDpiForWindow(Handle);
        Bounds = Placement(area, height, dpi);
        // Moving the hidden window to the pointer's monitor can change its DPI.
        uint targetDpi = GetDpiForWindow(Handle);
        if (targetDpi != dpi) Bounds = Placement(area, height, targetDpi);
    }

    internal static Rectangle Placement(Rectangle area, int height, uint dpi)
    {
        double scale = dpi / 96.0;
        if (height == 0)
        {
            area.Inflate(-16, -24);
            int width = Math.Min(area.Width, (int)(1040 * scale));
            int size = Math.Min(area.Height, (int)Math.Ceiling(760 * scale));
            return new Rectangle(area.Left + (area.Width - width) / 2, area.Bottom - size, width, size);
        }

        int right = Math.Max(area.Left + 1, area.Right - (int)Math.Round(16 * scale));
        int top = Math.Min(area.Bottom - 1, area.Top + (int)Math.Round(48 * scale));
        int left = Math.Max(area.Left, right - (int)(420 * scale));
        int bottom = Math.Min(area.Bottom, top + (int)Math.Ceiling(height * scale));
        return Rectangle.FromLTRB(left, top, right, bottom);
    }

    void OpenSettings()
    {
        if (!Ready || recording != null) return;
        Browser.PostWebMessageAsString("expand");
        Position();
        Show();
    }

    bool Bind(Keys key, bool enable)
    {
        if (fixtureBinding != null) return fixtureBinding(key, enable);
        int id = key == Keys.F8 ? F8Id : CommaId;
        return enable ? RegisterHotKey(Handle, id, key == Keys.F8 ? NoRepeat : ControlAltNoRepeat, (int)key)
            : UnregisterHotKey(Handle, id);
    }

    void Arm(bool enable, bool singleKey = false, bool withWindow = false)
    {
        if (enable && armed) return;
        available = false;
        if (!enable && recording != null) Finish("cancelled");
        if (f8 && !Bind(Keys.F8, false)) { Fail(); return; }
        if (comma && !Bind(Keys.Oemcomma, false)) { Fail(); return; }
        if (singleKey && !Bind(Keys.F8, true))
        {
            Browser.PostWebMessageAsString("f8-error");
            return;
        }
        if (withWindow && !Bind(Keys.Oemcomma, true))
        {
            if (singleKey && !Bind(Keys.F8, false)) { Fail(); return; }
            Browser.PostWebMessageAsString("window-error");
            return;
        }
        f8 = singleKey;
        comma = withWindow;
        armed = enable;
        disarm.Enabled = enable;
        tray.Text = "Voice companion | Ctrl+Alt+Space" + (f8 ? ", F8" : "") + (comma ? ", AltGr+," : "") +
            (armed ? " | Release to send" : " | Mic disabled");
        Browser.PostWebMessageAsString(!armed ? "disarmed" : "armed" + (f8 ? "-f8" : "") + (comma ? "-window" : ""));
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
            case "allow": available = armed; break;
            case "block": available = false; break;
            case "arm": Arm(true); break;
            case "arm-f8": Arm(true, true); break;
            case "arm-window": Arm(true, false, true); break;
            case "arm-f8-window": Arm(true, true, true); break;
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

    // Only poll the shortcut that started this recording, after WM_HOTKEY.
    static bool ShortcutHeld(Keys key)
    {
        return GetAsyncKeyState((int)key) < 0 && (key == Keys.F8 ||
            (GetAsyncKeyState((int)Keys.ControlKey) < 0 && GetAsyncKeyState((int)Keys.Menu) < 0));
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmHotkey)
        {
            int id = message.WParam.ToInt32();
            if (id == HotkeyId) Press();
            if (id == F8Id) Press(Keys.F8);
            if (id == CommaId) Press(Keys.Oemcomma);
            return;
        }
        // A locked or suspended desktop can make every key look released.
        if (armed && (message.Msg == 0x02B1 || message.Msg == 0x0011 ||
            (message.Msg == 0x0218 && message.WParam.ToInt32() == 4))) Arm(false);
        base.WndProc(ref message);
    }

    internal void Press(Keys key = Keys.Space)
    {
        if (!Ready || recording != null || (key == Keys.F8 && !f8) || (key == Keys.Oemcomma && !comma)) return;
        // A quick tap can already be over when WM_HOTKEY arrives. It still opens setup when disarmed.
        if (armed && !held(key)) return;
        if (CanRecord && key == Keys.Oemcomma)
        {
            stillStop = new CancellationTokenSource(800);
            stillJob = snapshot(stillStop.Token);
        }
        if (!Visible) { Position(); Show(); }
        if (!CanRecord) return;
        heldKey = key;
        available = false;
        recording = recorder();
        try
        {
            duration.Restart();
            recording.Start();
            release.Start();
            Browser.PostWebMessageAsString(key == Keys.Oemcomma ? "recording-window" : "recording");
        }
        catch (InvalidOperationException)
        {
            Finish("device-error");
        }
    }

    internal void Poll(long elapsed)
    {
        if (recording == null) return;
        if (elapsed >= 30000) Finish("limit");
        else if (!held(heldKey)) Finish(elapsed < 1000 ? "short" : null);
        else if (stillJob != null && (stillJob.IsCompleted || stillStop.IsCancellationRequested))
        {
            EndStill(true);
            Browser.PostWebMessageAsString(still == null ? "window-unavailable" : "window-ready");
        }
    }

    void EndStill(bool accept)
    {
        if (stillJob == null) return;
        if (accept && !stillStop.IsCancellationRequested && stillJob.Status == TaskStatus.RanToCompletion)
            still = stillJob.Result;
        stillStop.Cancel();
        stillStop.Dispose();
        stillJob = null;
        stillStop = null;
    }

    void Finish(string cancellation)
    {
        release.Stop();
        EndStill(cancellation == null);
        var capture = recording;
        recording = null;
        byte[] samples = null;
        try
        {
            using (capture) if (cancellation == null) samples = capture.Finish();
        }
        catch (InvalidOperationException) { cancellation = "device-error"; }
        Browser.PostWebMessageAsString(cancellation ?? "pcm:" + Convert.ToBase64String(samples) +
            (heldKey == Keys.Oemcomma && still != null ? ":" + still : ""));
        still = null;
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        Ready = false;
        release.Dispose();
        WTSUnRegisterSessionNotification(Handle);
        EndStill(false);
        still = null;
        if (f8 && !Bind(Keys.F8, false)) Environment.ExitCode = 1;
        if (comma && !Bind(Keys.Oemcomma, false)) Environment.ExitCode = 1;
        if (registered && !UnregisterHotKey(Handle, HotkeyId)) Environment.ExitCode = 1;
        tray.Dispose();
        if (recording != null) recording.Dispose();
        base.OnFormClosed(e);
        Application.ExitThread();
    }
}
