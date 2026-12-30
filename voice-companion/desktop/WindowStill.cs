using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

internal static class WindowStill
{
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, uint attribute, out uint value, int size);
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    static int capturing;

    internal static bool Excluded(string name)
    {
        if (name.StartsWith("VoiceCompanion-", StringComparison.OrdinalIgnoreCase)) return true;
        switch (name.ToLowerInvariant())
        {
            case "explorer": case "shellexperiencehost": case "shellhost": case "startmenuexperiencehost":
            case "searchhost": case "textinputhost": case "widgets": case "lockapp": case "logonui":
            case "credentialuibroker": case "consent": case "winlogon": return true;
            default: return false;
        }
    }

    static bool Unprotected(IntPtr window)
    {
        uint affinity, cloaked;
        return GetWindowDisplayAffinity(window, out affinity) && affinity == 0 &&
            DwmGetWindowAttribute(window, 14 /* DWMWA_CLOAKED */, out cloaked, 4) == 0 && cloaked == 0;
    }

    internal static Task<string> Start(CancellationToken stop)
    {
        // Pin the foreground HWND and its owner before showing or moving our overlay.
        var window = GetForegroundWindow();
        uint pid;
        uint thread = GetWindowThreadProcessId(window, out pid);
        if (window == IntPtr.Zero || thread == 0 || pid == 0 || pid == GetCurrentProcessId() ||
            window == GetDesktopWindow() || window == GetShellWindow()) return Task.FromResult<string>(null);
        return Task.Run(() => {
            // PrintWindow is synchronous. Never delay a release or pile up work behind a hung app.
            if (Interlocked.Exchange(ref capturing, 1) != 0) return null;
            try
            {
                using (var process = Process.GetProcessById((int)pid))
                {
                    if (Excluded(process.ProcessName)) return null;
                    Func<bool> current = () => {
                        uint owner;
                        return !stop.IsCancellationRequested && !process.HasExited && GetForegroundWindow() == window &&
                            GetWindowThreadProcessId(window, out owner) == thread && owner == pid &&
                            IsWindowVisible(window) && !IsIconic(window) && !IsHungAppWindow(window);
                    };
                    if (!current()) return null;
                    string jpeg = Render(window, stop);
                    return current() ? jpeg : null;
                }
            }
            catch (ExternalException) { return null; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            catch (OutOfMemoryException) { return null; }
            finally { Interlocked.Exchange(ref capturing, 0); }
        });
    }

    internal static string Render(IntPtr window, CancellationToken stop)
    {
        Rect rect;
        if (!Unprotected(window) || !GetWindowRect(window, out rect)) return null;
        int width = rect.Right - rect.Left, height = rect.Bottom - rect.Top;
        if (width < 16 || height < 16 || width > 8192 || height > 8192 || (long)width * height > 16777216) return null;
        using (var source = new Bitmap(width, height, PixelFormat.Format32bppRgb))
        {
            using (var graphics = Graphics.FromImage(source))
            {
                var dc = graphics.GetHdc();
                try
                {
                    if (stop.IsCancellationRequested || !PrintWindow(window, dc, 2 /* PW_RENDERFULLCONTENT */)) return null;
                }
                finally { graphics.ReleaseHdc(dc); }
            }
            if (stop.IsCancellationRequested || !Unprotected(window)) return null;
            // Some GPU-backed apps report success but paint a blank surface.
            var center = source.GetPixel(width / 2, height / 2);
            bool painted = false;
            for (int y = 1; y < 16 && !painted; y++)
                for (int x = 1; x < 16; x++)
                    if (source.GetPixel(width * x / 16, height * y / 16) != center) { painted = true; break; }
            if (!painted) return null;
            double scale = Math.Min(1, 1600.0 / Math.Max(width, height));
            using (var frame = new Bitmap(source, (int)Math.Round(width * scale), (int)Math.Round(height * scale)))
            using (var stream = new MemoryStream())
            {
                frame.Save(stream, ImageFormat.Jpeg);
                return stream.Length <= 2000000 ? Convert.ToBase64String(stream.GetBuffer(), 0, (int)stream.Length) : null;
            }
        }
    }
}
