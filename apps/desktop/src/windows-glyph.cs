// Offline, non-interactive Windows startup surface. Only premultiplied glyph pixels are
// submitted to DWM; no Chromium HWND, acrylic material or rectangular backing surface.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

sealed class LaunchGlyph : Form {
    const int WS_EX_LAYERED=0x80000, WS_EX_NOACTIVATE=0x08000000, WS_EX_TOOLWINDOW=0x80, WS_EX_TRANSPARENT=0x20;
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x,y; public POINT(int x,int y){this.x=x;this.y=y;} }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int w,h; }
    [StructLayout(LayoutKind.Sequential,Pack=1)] struct BLEND { public byte op,flags,opacity,format; }
    [StructLayout(LayoutKind.Sequential)] struct DIB {
        public uint headerSize; public int width,height; public ushort planes,bpp;
        public uint compression,imageSize; public int xpels,ypels; public uint colors,important;
    }
    [DllImport("user32")] static extern bool UpdateLayeredWindow(IntPtr hwnd,IntPtr screen,ref POINT at,ref SIZE size,IntPtr src,ref POINT offset,int key,ref BLEND blend,int flags);
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern bool SetProcessDPIAware();
    [DllImport("user32")] static extern bool SystemParametersInfo(uint action,uint param,out int value,uint flags);
    [DllImport("gdi32")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32")] static extern IntPtr CreateDIBSection(IntPtr dc,ref DIB info,uint color,out IntPtr bits,IntPtr section,uint offset);
    [DllImport("gdi32")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
    [DllImport("gdi32")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32")] static extern bool DeleteObject(IntPtr obj);

    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateWaitableTimerEx(IntPtr attributes,string name,uint flags,uint access);
    [DllImport("kernel32")]
    static extern bool SetWaitableTimer(IntPtr timer,ref long due,int period,IntPtr routine,IntPtr argument,bool resume);
    [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

    readonly Stopwatch elapsed = new Stopwatch();
    volatile bool closing;
    int framePending;
    readonly Bitmap glyph;
    readonly int pixels;
    readonly bool animate;
    IntPtr dc,dib,previous;
    Bitmap surface;

    protected override CreateParams CreateParams { get { var p=base.CreateParams; p.ExStyle |= WS_EX_LAYERED|WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW|WS_EX_TRANSPARENT; return p; } }
    protected override bool ShowWithoutActivation { get { return true; } }

    LaunchGlyph(int size) {
        pixels=size; Text="Workflow Orchestrator · 启动中"; FormBorderStyle=FormBorderStyle.None;
        ShowInTaskbar=false; StartPosition=FormStartPosition.Manual; AutoScaleMode=AutoScaleMode.None;
        var area=Screen.PrimaryScreen.WorkingArea;
        Bounds=new Rectangle(area.Left+(area.Width-size)/2,area.Top+(area.Height-size)/2,size,size);
        using(var stream=typeof(LaunchGlyph).Assembly.GetManifestResourceStream("workflow.png"))
        using(var source=new Bitmap(stream)) glyph=new Bitmap(source);
        int enabled; animate=!SystemParametersInfo(0x1042,0,out enabled,0) || enabled!=0;

    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        dc=CreateCompatibleDC(IntPtr.Zero);
        var info=new DIB {headerSize=(uint)Marshal.SizeOf(typeof(DIB)),width=pixels,height=-pixels,planes=1,bpp=32};
        IntPtr bits; dib=CreateDIBSection(dc,ref info,0,out bits,IntPtr.Zero,0);
        if(dc==IntPtr.Zero || dib==IntPtr.Zero || bits==IntPtr.Zero) throw new InvalidOperationException("DIB unavailable");
        previous=SelectObject(dc,dib);
        surface=new Bitmap(pixels,pixels,pixels*4,PixelFormat.Format32bppPArgb,bits);
        Rasterize(1,0);
        elapsed.Start();
        Render();
    }

    // A single greeting: crouch, lift, settle. Distances are in 64-unit icon space.
    // Use one transform for the bitmap and both eyes, without moving the native window.
    static double Lift(double ms) {
        if(ms<0 || ms>=620) return 0;
        if(ms<110) return -1.2*Ease(ms/110);
        if(ms<320) return -1.2+3.45*Ease((ms-110)/210);
        if(ms<510) return 2.25-2.85*Ease((ms-320)/190);
        return -.6+.6*Ease((ms-510)/110);
    }
    static double Ease(double t) { return t*t*(3-2*t); }
    void Rasterize(double openness, double lift) {
        using(var g=Graphics.FromImage(surface)) {
            g.CompositingMode=CompositingMode.SourceCopy;
            g.Clear(Color.Transparent);
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode=PixelOffsetMode.HighQuality;
            if(lift!=0) {
                float anchor=pixels*50f/64;
                g.TranslateTransform(pixels*.5f,anchor-(float)lift*pixels/64);
                g.ScaleTransform(1-(float)lift*.012f,1+(float)lift*.008f);
                g.TranslateTransform(-pixels*.5f,-anchor);
            }
            g.DrawImage(glyph,new Rectangle(0,0,pixels,pixels),0,0,glyph.Width,glyph.Height,GraphicsUnit.Pixel);
            if(openness>=1) return;
            g.ScaleTransform(pixels/64f,pixels/64f);
            g.FillRectangle(Brushes.Transparent,18,25,28,8);
            g.CompositingMode=CompositingMode.SourceOver;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            float h=(float)openness;
            using(var ink=new SolidBrush(Color.FromArgb(32,33,36))) {
                foreach(float x in new float[]{23,41}) {
                    g.FillEllipse(ink,x-3,29.5f-3*h,6,6*h);
                    g.FillEllipse(Brushes.White,x-2.15f,29.5f-2.15f*h,4.3f,4.3f*h);
                }
            }
        }
    }

    double lastOpen=1, lastLift=0;
    static double EyeOpen(double ms) {
        double t=ms%3000;
        if(t<=150 || t>=330) return 1;
        double u=t<225 ? (225-t)/75 : (t-225)/105;
        return .32+.68*u*u*(3-2*u);
    }
    void Render() {
        double ms=animate ? elapsed.Elapsed.TotalMilliseconds : 0;
        double open=EyeOpen(ms), lift=Lift(ms);
        if(open!=lastOpen || lift!=lastLift) {
            Rasterize(open,lift); lastOpen=open; lastLift=lift;
        }
        var at=new POINT(Left,Top); var zero=new POINT(0,0); var size=new SIZE{w=pixels,h=pixels};
        var blend=new BLEND{opacity=255,format=1};
        if(!UpdateLayeredWindow(Handle,IntPtr.Zero,ref at,ref size,dc,ref zero,0,ref blend,2))
            throw new InvalidOperationException("Layered window unavailable");
    }
    void DriveFrames() {
        // Wait on absolute frame deadlines relative to the same stopwatch. Skip late frames;
        // never add multiple paint callbacks to the UI queue.
        IntPtr timer=IntPtr.Zero;
        try {
            try { timer=CreateWaitableTimerEx(IntPtr.Zero,null,2,0x00100002); }
            catch(EntryPointNotFoundException) {}
            const double step=1000.0/60.0;
            while(!closing) {
                var now=elapsed.Elapsed.TotalMilliseconds;
                // No repaint loop between blinks, including slow server starts.
                double phase=now%3000;
                var next=(Math.Floor(now/step)+1)*step;
                if(now>=650) {
                    if(phase>=350) next=now+3150-phase;
                    else if(phase<150) next=now+150-phase;
                }
                var remaining=Math.Max(.1,next-now);
                long due=-(long)Math.Ceiling(remaining*10000);
                if(timer==IntPtr.Zero || !SetWaitableTimer(timer,ref due,0,IntPtr.Zero,IntPtr.Zero,false))
                    Thread.Sleep((int)Math.Ceiling(remaining));
                else WaitForSingleObject(timer,(uint)Math.Ceiling(remaining)+35);
                if(closing || Interlocked.CompareExchange(ref framePending,1,0)!=0) continue;
                try {
                    BeginInvoke(new Action(()=>{
                        try { if(!closing) Render(); }
                        finally { Interlocked.Exchange(ref framePending,0); }
                    }));
                } catch(InvalidOperationException) { break; }
            }
        } finally { if(timer!=IntPtr.Zero) CloseHandle(timer); }
    }
    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        elapsed.Restart();
        Render();
        if(animate) new Thread(DriveFrames){IsBackground=true,Name="Launch blink"}.Start();
        Console.Out.WriteLine("VISIBLE"); Console.Out.Flush();
        // EOF covers clean handoff and an unexpectedly exiting parent.
        new Thread(()=>{try {Console.In.ReadLine(); BeginInvoke(new Action(Close));} catch(InvalidOperationException){} }){IsBackground=true}.Start();
    }
    protected override void Dispose(bool disposing) {
        closing=true;
        if(disposing) {if(surface!=null)surface.Dispose(); if(glyph!=null)glyph.Dispose();}
        if(dc!=IntPtr.Zero) {SelectObject(dc,previous);if(dib!=IntPtr.Zero)DeleteObject(dib);DeleteDC(dc);dc=IntPtr.Zero;}
        base.Dispose(disposing);
    }
    [STAThread] static int Main(string[] args) {
        // GUI-subsystem applications may not expose a console code page.
        int size; if(args.Length!=1 || !int.TryParse(args[0],out size) || size<64 || size>768) return 2;
        try {try {SetProcessDpiAwarenessContext(new IntPtr(-4));} catch(EntryPointNotFoundException){SetProcessDPIAware();}
            using(var form=new LaunchGlyph(size)) Application.Run(form); return 0;
        } catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
