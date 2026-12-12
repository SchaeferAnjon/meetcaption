// Windows 真桌面测试用的小工具（win-desktop.mjs 调它）：系统真鼠标、整屏截图、窗口的截图排除标志。
// 编译（Windows 自带的 .NET Framework 编译器）：
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /out:win-real.exe /r:System.Drawing.dll /r:System.Windows.Forms.dll win-real.cs
// 用法：
//   win-real move X Y        鼠标移到屏幕物理像素 (X, Y)
//   win-real click X Y       移过去，按下、松开左键（和真人点一样走系统输入）
//   win-real type TEXT       往有焦点的窗口打字（系统键盘输入；只用字母、数字和 -）
//   win-real hit X Y         这个点上最上面的窗口（根窗口号，十进制）和它的标题
//   win-real shot FILE.png   整个屏幕截一张（GDI，和截图软件一样：排除在截图外的窗口截不到）
//   win-real aff H1 H2 ...   每个窗口的 GetWindowDisplayAffinity（0 = 截得到，17 = 排除在截图外）和是否可见
//   win-real screen          屏幕大小（物理像素）
//   win-real audio           播放设备列表（id、名字、是不是默认）
//   win-real audio-default ID  把这个播放设备设成默认（三种用途都设）
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class WinReal
{
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, uint d, UIntPtr e);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X; public int Y; }

    // ---- 音频设备（Core Audio；设默认用系统声音设置里同一个未公开接口 IPolicyConfig）----
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out int n);
        [PreserveSig] int Item(int i, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }
    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out int n);
        [PreserveSig] int GetAt(int i, out PROPERTYKEY key);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
    }
    [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public int pid; }
    [StructLayout(LayoutKind.Explicit)] struct PROPVARIANT { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(16)] public IntPtr pad; }
    [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfigClient { }
    [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPolicyConfig
    {
        [PreserveSig] int GetMixFormat();
        [PreserveSig] int GetDeviceFormat();
        [PreserveSig] int ResetDeviceFormat();
        [PreserveSig] int SetDeviceFormat();
        [PreserveSig] int GetProcessingPeriod();
        [PreserveSig] int SetProcessingPeriod();
        [PreserveSig] int GetShareMode();
        [PreserveSig] int SetShareMode();
        [PreserveSig] int GetPropertyValue();
        [PreserveSig] int SetPropertyValue();
        [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
    }

    static string NameOf(IMMDevice d)
    {
        IPropertyStore ps;
        if (d.OpenPropertyStore(0, out ps) != 0) return "";
        PROPERTYKEY k; k.fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"); k.pid = 14; // PKEY_Device_FriendlyName
        PROPVARIANT v;
        if (ps.GetValue(ref k, out v) != 0 || v.p == IntPtr.Zero) return "";
        return Marshal.PtrToStringUni(v.p);
    }

    static string AudioList()
    {
        IMMDeviceEnumerator e = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDevice def; string defId = "";
        if (e.GetDefaultAudioEndpoint(0, 0, out def) == 0) def.GetId(out defId);
        IMMDeviceCollection c; e.EnumAudioEndpoints(0, 1, out c); // 播放设备、启用着的
        int n; c.GetCount(out n);
        StringBuilder o = new StringBuilder("[");
        for (int i = 0; i < n; i++)
        {
            IMMDevice d; c.Item(i, out d);
            string id; d.GetId(out id);
            if (i > 0) o.Append(",");
            o.Append("{\"id\":\"" + Esc(id) + "\",\"name\":\"" + Esc(NameOf(d)) + "\",\"default\":" + (id == defId ? "true" : "false") + "}");
        }
        return o.Append("]").ToString();
    }

    static string Esc(string s) { return s.Replace("\\", "\\\\").Replace("\"", "\\\""); }

    static int Main(string[] a)
    {
        // 每个显示器单独按 DPI：坐标、截图都是物理像素（这台 150% 缩放）
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Console.OutputEncoding = Encoding.UTF8;
        string cmd = a.Length > 0 ? a[0] : "";
        if (cmd == "move" || cmd == "click")
        {
            int x = int.Parse(a[1]), y = int.Parse(a[2]);
            SetCursorPos(x, y);
            if (cmd == "click")
            {
                Thread.Sleep(80);
                mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); // 左键按下
                Thread.Sleep(60);
                mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); // 左键松开
            }
            Console.WriteLine("ok");
            return 0;
        }
        if (cmd == "type")
        {
            System.Windows.Forms.SendKeys.SendWait(a[1]);
            Console.WriteLine("ok");
            return 0;
        }
        if (cmd == "hit")
        {
            POINT p; p.X = int.Parse(a[1]); p.Y = int.Parse(a[2]);
            IntPtr h = GetAncestor(WindowFromPoint(p), 2);
            StringBuilder t = new StringBuilder(256);
            GetWindowText(h, t, 256);
            Console.WriteLine("{\"hwnd\":\"" + h.ToInt64() + "\",\"title\":\"" + Esc(t.ToString()) + "\"}");
            return 0;
        }
        if (cmd == "shot")
        {
            int x = GetSystemMetrics(76), y = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79);
            using (Bitmap b = new Bitmap(w, h))
            using (Graphics g = Graphics.FromImage(b))
            {
                g.CopyFromScreen(x, y, 0, 0, new Size(w, h));
                b.Save(a[1], ImageFormat.Png);
            }
            Console.WriteLine(w + " " + h);
            return 0;
        }
        if (cmd == "aff")
        {
            StringBuilder o = new StringBuilder("{");
            for (int i = 1; i < a.Length; i++)
            {
                IntPtr h = new IntPtr(long.Parse(a[i]));
                uint v = 0;
                bool ok = GetWindowDisplayAffinity(h, out v);
                if (i > 1) o.Append(",");
                o.Append("\"" + a[i] + "\":{\"affinity\":" + (ok ? v.ToString() : "null") + ",\"visible\":" + (IsWindowVisible(h) ? "true" : "false") + "}");
            }
            Console.WriteLine(o.Append("}").ToString());
            return 0;
        }
        if (cmd == "audio")
        {
            Console.WriteLine(AudioList());
            return 0;
        }
        if (cmd == "audio-default")
        {
            IPolicyConfig pc = (IPolicyConfig)new PolicyConfigClient();
            for (int role = 0; role < 3; role++)
            {
                int hr = pc.SetDefaultEndpoint(a[1], role);
                if (hr != 0) { Console.Error.WriteLine("SetDefaultEndpoint " + role + " hr=" + hr); return 1; }
            }
            Console.WriteLine(AudioList());
            return 0;
        }
        if (cmd == "screen")
        {
            Console.WriteLine(GetSystemMetrics(78) + " " + GetSystemMetrics(79));
            return 0;
        }
        Console.Error.WriteLine("用法见文件开头");
        return 2;
    }
}
