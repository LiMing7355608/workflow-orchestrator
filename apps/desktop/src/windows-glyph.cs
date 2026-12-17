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
    // Wall-clock time can advance while a paint callback is queued.
    // Only a successfully presented frame counts as a settled greeting.
    volatile int paintedMs;
    const int SettledMs=930, NoticeMs=3000;
    readonly Bitmap glyph;
    const string WordmarkText="Workflow Orchestrator";
    readonly int pixels,canvasWidth,canvasHeight;
    readonly PointF[] penPoints;
    readonly byte[] penVerbs;
    readonly GraphicsPath wordmark;
    readonly float penWidth,penLength;
    readonly bool animate;
    // Use the same paired Windows colors for the handwriting and the slow-start notice.
    // Contrast themes and the motion preference are independent settings.
    readonly bool contrastTheme=SystemInformation.HighContrast;
    IntPtr dc,dib,previous;
    Bitmap surface;

    protected override CreateParams CreateParams { get { var p=base.CreateParams; p.ExStyle |= WS_EX_LAYERED|WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW|WS_EX_TRANSPARENT; return p; } }
    protected override bool ShowWithoutActivation { get { return true; } }

    LaunchGlyph(int size) {
        Text=WordmarkText+" · 启动中"; FormBorderStyle=FormBorderStyle.None;
        ShowInTaskbar=false; StartPosition=FormStartPosition.Manual; AutoScaleMode=AutoScaleMode.None;
        var area=Screen.PrimaryScreen.WorkingArea;
        pixels=Math.Min(size,Math.Min(area.Width/2,area.Height*64/86));
        canvasWidth=pixels*2;
        canvasHeight=pixels*86/64;
        Bounds=new Rectangle(area.Left+(area.Width-canvasWidth)/2,area.Top+(area.Height-canvasHeight)/2,canvasWidth,canvasHeight);
        penPoints=Signature(out penVerbs,out penWidth,out penLength);
        wordmark=new GraphicsPath(penPoints,penVerbs);
        using(var stream=typeof(LaunchGlyph).Assembly.GetManifestResourceStream("workflow.png"))
        using(var source=new Bitmap(stream)) glyph=new Bitmap(source);
        int enabled; animate=SystemParametersInfo(0x1042,0,out enabled,0) && enabled!=0;

    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        dc=CreateCompatibleDC(IntPtr.Zero);
        var info=new DIB {headerSize=(uint)Marshal.SizeOf(typeof(DIB)),width=canvasWidth,height=-canvasHeight,planes=1,bpp=32};
        IntPtr bits; dib=CreateDIBSection(dc,ref info,0,out bits,IntPtr.Zero,0);
        if(dc==IntPtr.Zero || dib==IntPtr.Zero || bits==IntPtr.Zero) throw new InvalidOperationException("DIB unavailable");
        previous=SelectObject(dc,dib);
        surface=new Bitmap(canvasWidth,canvasHeight,canvasWidth*4,PixelFormat.Format32bppPArgb,bits);
        // Prime the surface at t=0. Only OnShown starts the clock.
        Render();
    }

    // A single greeting: crouch, lift, settle. Distances are in 64-unit icon space.
    // Use one transform for the bitmap and both eyes, without moving the native window.
    static double Lift(double ms) {
        if(ms<0 || ms>=620) return 0;
        if(ms<110) return -1.2*Ease(ms/110);
        if(ms<320) return -1.2+3.15*Ease((ms-110)/210);
        if(ms<510) return 1.95-2.55*Ease((ms-320)/190);
        return -.6+.6*Ease((ms-510)/110);
    }
    static double Ease(double t) { return t*t*(3-2*t); }
    // A short glance follows two little stars. After settling the helper only paints
    // a single waiting notice because it has no signal about server progress.
    static double Glance(double ms) {
        if(ms < 250 || ms >= SettledMs) return 0;
        if(ms < 440) return 1.35*Ease((ms-250)/190);
        if(ms < 690) return 1.35-2.4*Ease((ms-440)/250);
        return -1.05+1.05*Ease((ms-690)/240);
    }
    static void Spark(Graphics g, float x, float y, double phase, float radius) {
        if(phase<=0 || phase>=1) return;
        float amount=(float)Math.Sin(Math.PI*phase);
        var saved=g.Save();
        g.TranslateTransform(x+(x<32?-1:1)*.85f*amount,y-2*(float)phase);
        g.RotateTransform((x<32?-1:1)*(float)(phase-.5)*65);
        g.ScaleTransform(radius*amount,radius*amount);
        using(var star=new GraphicsPath())
        using(var stroke=new Pen(Color.FromArgb((int)(240*amount),32,33,36),.38f))
        using(var fill=new SolidBrush(Color.FromArgb((int)(255*amount),255,255,255))) {
            stroke.LineJoin=LineJoin.Round;
            star.AddBezier(0,-1,.12f,-.25f,.22f,-.14f,.85f,0);
            star.AddBezier(.85f,0,.22f,.14f,.12f,.25f,0,1);
            star.AddBezier(0,1,-.12f,.25f,-.22f,.14f,-.85f,0);
            star.AddBezier(-.85f,0,-.22f,-.14f,-.12f,-.25f,0,-1);
            star.CloseFigure();
            g.DrawPath(stroke,star);g.FillPath(fill,star);
        }
        g.Restore(saved);
    }
    // One short fork/join gesture echoes the task graph. The mirrored paths
    // unfold together, then disappear without holding up the startup handoff.
    // Each fork has a single spine, so no doubled strokes at the junctions.
    static void OpenCircuit(Graphics g,double ms) {
        double phase=(ms-95)/735;
        if(phase<=0 || phase>=1) return;
        float strength=(float)(Ease(Math.Min(1,phase/.28))*Ease(Math.Min(1,(1-phase)/.37)));
        float travel=(float)Ease(Math.Min(1,phase/.73));
        float spread=4.1f*(float)Ease(Math.Min(1,phase/.51));
        // Carry one pulse down each lane, then reunite them as the wordmark finishes.
        // The cubic has horizontal handles of 53% span and zero vertical slope at each end.
        double pulse=2*Ease(Math.Max(0,Math.Min(1,(phase-.12)/.72)));
        double u=Math.Min(pulse,2-pulse), v=1-u;
        double along=u*u*u+3*u*v*(.53*v+.47*u);
        float offset=(float)(pulse<=1 ? along : 2-along);
        float rise=spread*(float)Ease(u);
        using(var rails=new GraphicsPath())
        using(var nodes=new GraphicsPath(FillMode.Winding)) // Overlapping pulses must merge, not cut a hole.
        using(var halo=new Pen(Color.FromArgb((int)(228*strength),255,255,255),1.5f))
        using(var line=new Pen(Color.FromArgb((int)(211*strength),57,102,162),.66f))
        using(var ink=new SolidBrush(Color.FromArgb((int)(240*strength),57,102,162))) {
            halo.StartCap=halo.EndCap=line.StartCap=line.EndCap=LineCap.Round;
            halo.LineJoin=line.LineJoin=LineJoin.Round;
            const float y=32;
            foreach(int side in new int[]{-1,1}) {
                float start=32+side*31, fork=start+side*3;
                float mid=fork+side*(3+5*travel), join=2*mid-fork, tip=join+side*3;
                rails.StartFigure();
                rails.AddLine(start,y,fork,y);
                foreach(int lane in new int[]{-1,1}) {
                    float branch=y+lane*spread, bend=(mid-fork)*.53f;
                    rails.StartFigure();
                    rails.AddBezier(fork,y,fork+bend,y,mid-bend,branch,mid,branch);
                    rails.AddBezier(mid,branch,mid+bend,branch,join-bend,y,join,y);
                    if(rise<.05f && lane<0) continue;
                    float x=fork+offset*(mid-fork), cy=rise<.05f ? y : y+lane*rise;
                    nodes.StartFigure();
                    nodes.AddEllipse(x-1.1f,cy-1.1f,2.2f,2.2f);
                }
                rails.StartFigure();
                rails.AddLine(join,y,tip,y);
            }
            g.DrawPath(halo,rails);
            g.DrawPath(line,rails);
            g.DrawPath(halo,nodes);
            g.FillPath(ink,nodes);
        }
    }
    // Two tiny outlined dimples, drawn in face coordinates so they follow the
    // head tilt. Only appear at the landing; never paint a solid face/backplate.
    static void Dimples(Graphics g,double ms) {
        if(ms<=350 || ms>=870) return;
        float amount=(float)Math.Sin(Math.PI*(ms-350)/520);
        using(var edge=new Pen(Color.FromArgb((int)(215*amount),32,33,36),1.55f))
        using(var light=new Pen(Color.FromArgb((int)(255*amount),255,255,255),.75f)) {
            edge.StartCap=edge.EndCap=light.StartCap=light.EndCap=LineCap.Round;
            foreach(float x in new float[]{18,20.7f,43.3f,46}) {
                float dx=.46f*amount, dy=.92f*amount;
                g.DrawLine(edge,x+dx,35-dy,x-dx,35+dy);
                g.DrawLine(light,x+dx,35-dy,x-dx,35+dy);
            }
        }
    }
    // Lop's signature is a single-line drawing, not a font reveal or a progress bar.
    // Coordinates use a 12-unit cap height. Keep subpaths apart across pen lifts.
    static PointF[] Signature(out byte[] verbs, out float width, out float length) {
        using(var p=new GraphicsPath()) {
            float x=0;
            foreach(char c in WordmarkText) {
                p.StartFigure();
                switch(c) {
                    case 'W': p.AddLines(new[]{new PointF(x,0),new PointF(x+3,12),new PointF(x+7,1),
                        new PointF(x+11,12),new PointF(x+14,0)}); x+=16; break;
                    case 'O': p.AddEllipse(x,0,10,12); x+=13; break;
                    case 'o': p.AddEllipse(x,4,7,8); x+=10; break;
                    case 'r': p.AddLine(x,12,x,4); p.StartFigure();
                        p.AddBezier(x,8,x,5,x+2,4,x+4,4); x+=6.5f; break;
                    case 'k': p.AddLine(x,0,x,12); p.StartFigure(); p.AddLine(x+6,4,x,9);
                        p.StartFigure(); p.AddLine(x+2.5f,7,x+6.5f,12); x+=9; break;
                    case 'f': p.AddBezier(x+5.5f,0,x+3,-.4f,x+1.5f,.5f,x+1.5f,3);
                        p.AddLine(x+1.5f,3,x+1.5f,12); p.StartFigure(); p.AddLine(x,4,x+5,4); x+=8; break;
                    case 'l': p.AddLine(x,0,x,12); x+=3.5f; break;
                    case 'w': p.AddLines(new[]{new PointF(x,4),new PointF(x+2.6f,12),new PointF(x+5.5f,4.5f),
                        new PointF(x+8.4f,12),new PointF(x+11,4)}); x+=11; break;
                    case ' ': x+=8; break;
                    case 'c': p.AddArc(x,4,7,8,-43,-274); x+=9; break;
                    case 'h': p.AddLine(x,0,x,12); p.StartFigure();
                        p.AddBezier(x,8,x,3,x+6.5f,2.5f,x+6.5f,7.5f);
                        p.AddLine(x+6.5f,7.5f,x+6.5f,12); x+=9.5f; break;
                    case 'e': p.AddLine(x,8,x+7,8);
                        p.AddBezier(x+7,8,x+7,2.4f,x,2.6f,x,8);
                        p.AddBezier(x,8,x,12,x+4,13,x+6.5f,11); x+=10; break;
                    case 's': p.AddBezier(x+5.8f,4.8f,x+2.5f,2.6f,x-3,5.8f,x+3,7.8f);
                        p.AddBezier(x+3,7.8f,x+9,9.4f,x+4,13.8f,x,11); x+=8.5f; break;
                    case 't': p.AddLine(x+1.8f,1.5f,x+1.8f,9.5f);
                        p.AddBezier(x+1.8f,9.5f,x+1.8f,11.5f,x+3,12.5f,x+5,11.8f);
                        p.StartFigure(); p.AddLine(x,4,x+4.8f,4); x+=8; break;
                    case 'a': p.AddEllipse(x,4,7,8); p.StartFigure(); p.AddLine(x+7,4,x+7,12); x+=9.5f; break;
                }
            }
            width=p.GetBounds().Width;
            p.Flatten(null,.08f);
            var points=p.PathPoints;
            verbs=p.PathTypes;
            length=0;
            for(int i=1;i<points.Length;i++) if((verbs[i] & (byte)PathPointType.PathTypeMask)!=0) length+=Distance(points[i-1],points[i]);
            return points;
        }
    }
    static float Distance(PointF a,PointF b) {
        float dx=b.X-a.X,dy=b.Y-a.Y;
        return (float)Math.Sqrt(dx*dx+dy*dy);
    }
    void DrawSignature(Graphics g,double ms,bool motion) {
        // A fast handoff can interrupt any frame. Keep the complete name anchored
        // in blue pencil from first paint; retrace it with ink, not a left-to-right wipe.
        double u=motion && !contrastTheme ? Math.Min(1,Math.Max(0,(ms-35)/700)) : 1;
        var saved=g.Save();
        g.ResetTransform();
        float scale=pixels/112f;
        g.TranslateTransform((canvasWidth-penWidth*scale)/2,pixels*.94f);
        g.ScaleTransform(scale,scale);
        using(var outline=new Pen(contrastTheme ? SystemColors.Window : Color.FromArgb(245,255,255,255),contrastTheme ? 4f : 3.25f))
        using(var ink=new Pen(contrastTheme ? SystemColors.WindowText : Color.FromArgb(32,33,36),1.65f)) {
            outline.LineJoin=ink.LineJoin=LineJoin.Round;
            outline.StartCap=outline.EndCap=ink.StartCap=ink.EndCap=LineCap.Round;
            g.DrawPath(outline,wordmark);
            if(u>=1) g.DrawPath(ink,wordmark);
            else {
                // Keep the underdrawing readable on 100% displays as well as high DPI.
                float pencilWidth=Math.Min(1.5f,Math.Max(1.25f,1.7f/scale));
                using(var pencil=new Pen(Color.FromArgb(79,111,155),pencilWidth)) {
                    pencil.LineJoin=LineJoin.Round;
                    pencil.StartCap=pencil.EndCap=LineCap.Round;
                    g.DrawPath(pencil,wordmark);
                }
                if(u>0) TraceSignature(g,ink,penLength*(float)(.75*u+.25*Ease(u)));
            }
        }
        g.Restore(saved);
    }
    void TraceSignature(Graphics g,Pen ink,float left) {
        using(var path=new GraphicsPath()) {
            for(int i=1;i<penPoints.Length && left>0;i++) {
                if((penVerbs[i] & (byte)PathPointType.PathTypeMask)==0) {path.StartFigure();continue;}
                var a=penPoints[i-1]; var b=penPoints[i];
                float d=Distance(a,b);
                if(d==0) continue;
                if(left<d) b=new PointF(a.X+(b.X-a.X)*left/d,a.Y+(b.Y-a.Y)*left/d);
                path.AddLine(a,b);
                left-=d;
            }
            if(path.PointCount!=0) g.DrawPath(ink,path);
        }
    }
    static string WaitLabel(double ms) {
        if(ms<NoticeMs) return null;
        return "正在准备工作台";
    }
    void DrawWait(Graphics g,string label) {
        if(label==null) return;
        // Use a small, high-contrast capsule on either dark or light wallpaper.
        // The mascot and the four corners remain genuinely transparent.
        using(var bubble=new GraphicsPath())
        using(var background=new SolidBrush(contrastTheme ? SystemColors.Window : Color.FromArgb(232,30,36,49)))
        using(var font=new Font("Microsoft YaHei UI",7f,FontStyle.Regular,GraphicsUnit.Pixel))
        using(var center=new StringFormat{Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center,FormatFlags=StringFormatFlags.NoWrap}) {
            bubble.AddArc(-9,72,12,12,90,180);
            bubble.AddArc(61,72,12,12,270,180);
            bubble.CloseFigure();
            g.FillPath(background,bubble);
            using(var dot=new SolidBrush(contrastTheme ? SystemColors.WindowText : Color.FromArgb(255,167,213,244)))
                g.FillEllipse(dot,-.8f,76.8f,2.4f,2.4f);
            g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAlias;
            g.DrawString(label,font,contrastTheme ? SystemBrushes.WindowText : Brushes.White,new RectangleF(5,72,61,12),center);
        }
    }
    void Rasterize(double ms, bool motion) {
        double t=motion ? ms : 0;
        double openness=EyeOpen(t), lift=Lift(t), gaze=Glance(t);
        using(var g=Graphics.FromImage(surface)) {
            g.CompositingMode=CompositingMode.SourceCopy;
            g.Clear(Color.Transparent);
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode=PixelOffsetMode.HighQuality;
            g.TranslateTransform((canvasWidth-pixels)/2f,0);
            if(lift!=0 || gaze!=0) {
                float anchor=pixels*42f/64;
                g.TranslateTransform(pixels*.5f,anchor-(float)lift*pixels/64);
                g.RotateTransform((float)gaze*3.5f);
                g.ScaleTransform(1-(float)lift*.012f,1+(float)lift*.008f);
                g.TranslateTransform(-pixels*.5f,-anchor);
            }
            g.DrawImage(glyph,new Rectangle(0,0,pixels,pixels),0,0,glyph.Width,glyph.Height,GraphicsUnit.Pixel);
            g.ScaleTransform(pixels/64f,pixels/64f);
            if(openness<1 || gaze!=0) {
                // Clear only the original eyes, not the upper edge of Lop's smile.
                g.FillRectangle(Brushes.Transparent,18,25,10,9);
                g.FillRectangle(Brushes.Transparent,36,25,10,9);
                g.CompositingMode=CompositingMode.SourceOver;
                g.SmoothingMode=SmoothingMode.AntiAlias;
                // Keep a dark rim even at maximum blink on pale desktops.
                float iris=2.15f*(float)openness, outer=iris+.85f;
                using(var ink=new SolidBrush(Color.FromArgb(32,33,36))) {
                    foreach(float cx in new float[]{23,41}) {
                        float x=cx+(float)gaze, y=29.5f-.65f*Math.Abs((float)gaze);
                        g.FillEllipse(ink,x-3,y-outer,6,2*outer);
                        g.FillEllipse(Brushes.White,x-2.15f,y-iris,4.3f,2*iris);
                    }
                }
            }
            g.CompositingMode=CompositingMode.SourceOver;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            Dimples(g,t);
            g.ResetTransform();
            g.TranslateTransform((canvasWidth-pixels)/2f,0);
            g.ScaleTransform(pixels/64f,pixels/64f);
            g.CompositingMode=CompositingMode.SourceOver;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            Spark(g,56.5f,10.2f,(t-210)/460,3.5f);
            Spark(g,7.2f,12.1f,(t-450)/470,2.7f);
            OpenCircuit(g,t);
            DrawSignature(g,ms,motion);
            DrawWait(g,WaitLabel(ms));
        }
    }
    static double EyeOpen(double ms) {
        if(ms<=145 || ms>=330) return 1;
        double u=ms<225 ? (225-ms)/80 : (ms-225)/105;
        return .24+.76*Ease(u);
    }
    void Render() {
        double now=elapsed.Elapsed.TotalMilliseconds;
        Rasterize(now,animate);
        var at=new POINT(Left,Top); var zero=new POINT(0,0); var size=new SIZE{w=canvasWidth,h=canvasHeight};
        var blend=new BLEND{opacity=255,format=1};
        if(!UpdateLayeredWindow(Handle,IntPtr.Zero,ref at,ref size,dc,ref zero,0,ref blend,2))
            throw new InvalidOperationException("Layered window unavailable");
        paintedMs=(int)now;
    }
    static double NextFrame(double now,int shown,bool motion) {
        const double step=1000.0/60.0;
        if(motion && shown<SettledMs) return (Math.Floor(now/step)+1)*step;
        // If a deadline passed while the UI was busy, retry on the next frame
        // instead of freezing the previous pose or spinning on a past deadline.
        if(shown<NoticeMs) return Math.Max(now+step,NoticeMs);
        return -1;
    }
    void DriveFrames() {
        // Wait on absolute frame deadlines relative to the same stopwatch. Skip late frames;
        // never add multiple paint callbacks to the UI queue.
        IntPtr timer=IntPtr.Zero;
        try {
            try { timer=CreateWaitableTimerEx(IntPtr.Zero,null,2,0x00100002); }
            catch(EntryPointNotFoundException) {}
            while(!closing) {
                var now=elapsed.Elapsed.TotalMilliseconds;
                int scheduledFrom=paintedMs;
                double next=NextFrame(now,scheduledFrom,animate);
                if(next<0) break;
                var remaining=Math.Max(.1,next-now);
                long due=-(long)Math.Ceiling(remaining*10000);
                if(timer==IntPtr.Zero || !SetWaitableTimer(timer,ref due,0,IntPtr.Zero,IntPtr.Zero,false))
                    Thread.Sleep((int)Math.Ceiling(remaining));
                else WaitForSingleObject(timer,(uint)Math.Ceiling(remaining)+35);
                if(closing) break;
                if(paintedMs!=scheduledFrom && paintedMs>=SettledMs) continue;
                if(Interlocked.CompareExchange(ref framePending,1,0)!=0) continue;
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
        new Thread(DriveFrames){IsBackground=true,Name="Launch feedback"}.Start();
        Console.Out.WriteLine("VISIBLE"); Console.Out.Flush();
        // EOF covers clean handoff and an unexpectedly exiting parent.
        new Thread(()=>{try {Console.In.ReadLine(); BeginInvoke(new Action(Close));} catch(InvalidOperationException){} }){IsBackground=true}.Start();
    }
    protected override void Dispose(bool disposing) {
        closing=true;
        if(disposing) {
            if(surface!=null) surface.Dispose();
            if(glyph!=null) glyph.Dispose();
            if(wordmark!=null) wordmark.Dispose();
        }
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
