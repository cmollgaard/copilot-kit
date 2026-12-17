using System;
using System.Runtime.InteropServices;

internal interface IRecording : IDisposable
{
    void Start();
    byte[] Finish();
}

// One bounded buffer. waveInReset returns the partially filled buffer on key-up.
internal sealed class Microphone : IRecording
{
    const int Rate = 24000;
    const int Capacity = Rate * 2 * 30;
    static readonly uint HeaderSize = (uint)Marshal.SizeOf(typeof(Header));

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format
    {
        public ushort Type, Channels;
        public uint SamplesPerSecond, BytesPerSecond;
        public ushort BlockAlign, Bits, Extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Header
    {
        public IntPtr Data;
        public uint Capacity, Recorded;
        public IntPtr User;
        public uint Flags, Loops;
        public IntPtr Next, Reserved;
    }

    [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr handle, uint device, ref Format format, IntPtr callback, IntPtr instance, uint flags);
    [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr handle, IntPtr header, uint size);
    [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr handle, IntPtr header, uint size);
    [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr handle);
    [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr handle);
    [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr handle, IntPtr header, uint size);
    [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr handle);

    IntPtr device, header, data;
    bool prepared, submitted;

    static void Check(uint result)
    {
        if (result != 0) throw new InvalidOperationException("Microphone unavailable.");
    }

    public void Start()
    {
        var format = new Format { Type = 1, Channels = 1, SamplesPerSecond = Rate,
            BytesPerSecond = Rate * 2, BlockAlign = 2, Bits = 16 };
        Check(waveInOpen(out device, uint.MaxValue, ref format, IntPtr.Zero, IntPtr.Zero, 0));
        data = Marshal.AllocHGlobal(Capacity);
        header = Marshal.AllocHGlobal((int)HeaderSize);
        Marshal.StructureToPtr(new Header { Data = data, Capacity = Capacity }, header, false);
        Check(waveInPrepareHeader(device, header, HeaderSize));
        prepared = true;
        Check(waveInAddBuffer(device, header, HeaderSize));
        submitted = true;
        Check(waveInStart(device));
    }

    public byte[] Finish()
    {
        Check(waveInReset(device));
        submitted = false;
        var result = (Header)Marshal.PtrToStructure(header, typeof(Header));
        if (result.Recorded > Capacity || result.Recorded % 2 != 0)
            throw new InvalidOperationException("Invalid microphone buffer.");
        var samples = new byte[result.Recorded];
        Marshal.Copy(data, samples, 0, samples.Length);
        return samples;
    }

    public void Dispose()
    {
        if (submitted) Check(waveInReset(device));
        if (prepared) Check(waveInUnprepareHeader(device, header, HeaderSize));
        if (device != IntPtr.Zero) Check(waveInClose(device));
        Marshal.FreeHGlobal(header);
        Marshal.FreeHGlobal(data);
    }
}
