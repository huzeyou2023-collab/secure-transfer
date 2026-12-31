using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StWinShape {
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [DllImport("user32.dll")] static extern bool SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref PT lpPoint);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int pvAttribute, int cbAttribute);
  [DllImport("gdi32.dll")] static extern IntPtr CreatePolygonRgn(PT[] lppt, int nCount, int fnPolyFillMode);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);
  [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int x1, int y1, int x2, int y2);
  [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr hWnd, IntPtr hRgn);
  public static void Apply(long hwndVal, int r, int rtr) {
    IntPtr hwnd = new IntPtr(hwndVal);
    RECT rc, crc; PT org = new PT { X = 0, Y = 0 };
    if (!GetWindowRect(hwnd, out rc)) return;
    if (!GetClientRect(hwnd, out crc) || !ClientToScreen(hwnd, ref org)) return;
    int w = rc.R - rc.L, h = rc.B - rc.T;
    int cw = crc.R - crc.L, ch = crc.B - crc.T;
    if (w < 40 || h < 40 || cw < 40 || ch < 40) return;
    int ox = org.X - rc.L, oy = org.Y - rc.T;
    uint dpi = 0; try { dpi = GetDpiForWindow(hwnd); } catch {}
    double scale = dpi > 0 ? dpi / 96.0 : 1.0;
    int noRound = 1; try { DwmSetWindowAttribute(hwnd, 33, ref noRound, 4); } catch {}
    int noBorder = -2; try { DwmSetWindowAttribute(hwnd, 34, ref noBorder, 4); } catch {}
    double inset = 0.0;
    double x0 = ox + inset, y0 = oy + inset;
    double iw = cw - 2.0 * inset, ih = ch - 2.0 * inset;
    double rmax = Math.Min(iw, ih) / 2.0;
    double R0 = Math.Min(Math.Max(2.0, (r + 2.4) * scale), rmax);
    double R1 = Math.Min(Math.Max(2.0, (rtr + 2.4) * scale), rmax);
    double p = 0.8;
    var pts = new List<PT>(208);
    double[] rs = { R0, R1, R0, R0 };
    double[,] cs = new double[,] { { x0 + R0, y0 + R0, Math.PI }, { x0 + iw - R1, y0 + R1, -Math.PI / 2 }, { x0 + iw - R0, y0 + ih - R0, 0 }, { x0 + R0, y0 + ih - R0, Math.PI / 2 } };
    for (int c = 0; c < 4; c++) {
      double cx = cs[c, 0], cy = cs[c, 1], a0 = cs[c, 2], R = rs[c];
      for (int k = 0; k <= 48; k++) {
        double ang = a0 + (Math.PI / 2.0) * k / 48.0;
        double ca = Math.Cos(ang), sa = Math.Sin(ang);
        double fx = cx + R * Math.Sign(ca) * Math.Pow(Math.Abs(ca), p);
        double fy = cy + R * Math.Sign(sa) * Math.Pow(Math.Abs(sa), p);
        if (fx < x0) fx = x0; if (fy < y0) fy = y0; if (fx > x0 + iw - 1) fx = x0 + iw - 1; if (fy > y0 + ih - 1) fy = y0 + ih - 1;
        pts.Add(new PT { X = (int)Math.Round(fx), Y = (int)Math.Round(fy) });
      }
    }
    IntPtr rgn = CreatePolygonRgn(pts.ToArray(), pts.Count, 1);
    if (rgn == IntPtr.Zero) return;
    if (!SetWindowRgn(hwnd, rgn, true)) DeleteObject(rgn);
  }
  public static void Clear(long hwndVal) { IntPtr hwnd = new IntPtr(hwndVal); int defRound = 0; int defBorder = -1; try { DwmSetWindowAttribute(hwnd, 33, ref defRound, 4); } catch {} try { DwmSetWindowAttribute(hwnd, 34, ref defBorder, 4); } catch {} SetWindowRgn(hwnd, IntPtr.Zero, true); }

public static bool TryApply(long hwndVal, int r, int rtr) {
    Apply(hwndVal, r, rtr);
    IntPtr hwnd = new IntPtr(hwndVal);
    IntPtr testRgn = CreateRectRgn(0,0,10,10);
    int t = GetWindowRgn(hwnd, testRgn);
    DeleteObject(testRgn);
    return t != 0;
}

}
