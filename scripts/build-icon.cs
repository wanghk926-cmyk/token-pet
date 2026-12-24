using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

class BuildIcon {
    static GraphicsPath RoundRect(float x, float y, float w, float h, float r) {
        var p = new GraphicsPath();
        p.AddArc(x, y, r * 2, r * 2, 180, 90);
        p.AddArc(x + w - r * 2, y, r * 2, r * 2, 270, 90);
        p.AddArc(x + w - r * 2, y + h - r * 2, r * 2, r * 2, 0, 90);
        p.AddArc(x, y + h - r * 2, r * 2, r * 2, 90, 90);
        p.CloseFigure();
        return p;
    }

    static Bitmap ComposePet(string petDir) {
        var bmp = new Bitmap(512, 512, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            string[] order = { "foot-left", "foot-right", "body", "fur-back", "fur-lower", "fur-top-left", "fur-top-right", "hand-left", "hand-right", "scarf" };
            foreach (var n in order)
                using (var im = new Bitmap(Path.Combine(petDir, n + ".png"))) g.DrawImage(im, 0, 0, 512, 512);

            // Eyes (same geometry as the live engine: big cream eyes, small pupils looking slightly up-right)
            var cream = new SolidBrush(Color.FromArgb(255, 251, 249, 241));
            var ink = new SolidBrush(Color.FromArgb(255, 15, 14, 20));
            g.FillEllipse(cream, 199 - 54, 230 - 59, 108, 118);
            g.FillEllipse(cream, 314 - 55, 233 - 56, 110, 112);
            float lx = 4, ly = -2, pr = 13;
            g.FillEllipse(ink, 199 + lx - pr, 230 + ly - pr, pr * 2, pr * 2);
            g.FillEllipse(ink, 314 + lx - pr, 233 + ly - pr, pr * 2, pr * 2);
            var hi = new SolidBrush(Color.White);
            g.FillEllipse(hi, 199 + lx - pr * 0.34f - 4, 230 + ly - pr * 0.34f - 4, 8, 8);
            g.FillEllipse(hi, 314 + lx - pr * 0.34f - 4, 233 + ly - pr * 0.34f - 4, 8, 8);

            // Tiny worried mouth
            using (var pen = new Pen(Color.FromArgb(255, 251, 249, 241), 5f) { StartCap = LineCap.Round, EndCap = LineCap.Round }) {
                var mp = new GraphicsPath();
                mp.AddBezier(245, 282, 251, 262, 261, 262, 267, 282);
                g.DrawPath(pen, mp);
            }
        }
        return bmp;
    }

    static Rectangle OpaqueBounds(Bitmap b) {
        int x0 = b.Width, y0 = b.Height, x1 = 0, y1 = 0;
        for (int y = 0; y < b.Height; y++)
            for (int x = 0; x < b.Width; x++)
                if (b.GetPixel(x, y).A > 24) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
        return Rectangle.FromLTRB(x0, y0, x1 + 1, y1 + 1);
    }

    static Bitmap RenderTile(Bitmap pet, Rectangle bounds, int size) {
        var tile = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(tile)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);

            float inset = size * 0.03f;
            float s = size - inset * 2;
            float radius = s * 0.225f;
            using (var path = RoundRect(inset, inset, s, s, radius)) {
                using (var bg = new LinearGradientBrush(new PointF(0, inset), new PointF(0, inset + s),
                    Color.FromArgb(255, 252, 248, 238), Color.FromArgb(255, 238, 230, 214)))
                    g.FillPath(bg, path);
                if (size >= 48)
                    using (var border = new Pen(Color.FromArgb(70, 120, 100, 80), Math.Max(1f, size / 128f)))
                        g.DrawPath(border, path);

                var oldClip = g.Clip;
                g.SetClip(path);
                // Pet fills ~86% of tile (head reads clearly even at 16px)
                float pad = size >= 48 ? 0.07f : 0.03f;
                float avail = s * (1 - pad * 2);
                float scale = avail / Math.Max(bounds.Width, bounds.Height);
                float dw = bounds.Width * scale, dh = bounds.Height * scale;
                float dx = inset + (s - dw) / 2f;
                float dy = inset + (s - dh) / 2f + s * 0.01f;
                g.DrawImage(pet, new RectangleF(dx, dy, dw, dh), bounds, GraphicsUnit.Pixel);
                g.Clip = oldClip;
            }
        }
        return tile;
    }

    static byte[] DibEntry(Bitmap bmp) {
        int w = bmp.Width, h = bmp.Height;
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms)) {
            bw.Write(40); bw.Write(w); bw.Write(h * 2); bw.Write((short)1); bw.Write((short)32);
            bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0);
            for (int y = h - 1; y >= 0; y--)
                for (int x = 0; x < w; x++) {
                    var c = bmp.GetPixel(x, y);
                    bw.Write(c.B); bw.Write(c.G); bw.Write(c.R); bw.Write(c.A);
                }
            int maskStride = ((w + 31) / 32) * 4;
            bw.Write(new byte[maskStride * h]);
            return ms.ToArray();
        }
    }

    static byte[] PngEntry(Bitmap bmp) {
        using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); return ms.ToArray(); }
    }

    static void Main(string[] args) {
        string root = args.Length > 0 ? args[0] : AppDomain.CurrentDomain.BaseDirectory;
        string petDir = Path.Combine(root, "assets", "pet");
        using (var pet = ComposePet(petDir)) {
            var bounds = OpaqueBounds(pet);
            int[] sizes = { 256, 128, 64, 48, 32, 24, 16 };
            var entries = new List<byte[]>();
            foreach (int sz in sizes)
                using (var tile = RenderTile(pet, bounds, sz)) {
                    entries.Add(sz == 256 ? PngEntry(tile) : DibEntry(tile));
                    if (sz == 256) tile.Save(Path.Combine(root, "assets", "tokenpet-icon.png"), ImageFormat.Png);
                }

            using (var fs = new FileStream(Path.Combine(root, "assets", "tokenpet.ico"), FileMode.Create))
            using (var bw = new BinaryWriter(fs)) {
                bw.Write((short)0); bw.Write((short)1); bw.Write((short)sizes.Length);
                int offset = 6 + 16 * sizes.Length;
                for (int i = 0; i < sizes.Length; i++) {
                    bw.Write((byte)(sizes[i] >= 256 ? 0 : sizes[i]));
                    bw.Write((byte)(sizes[i] >= 256 ? 0 : sizes[i]));
                    bw.Write((byte)0); bw.Write((byte)0);
                    bw.Write((short)1); bw.Write((short)32);
                    bw.Write(entries[i].Length); bw.Write(offset);
                    offset += entries[i].Length;
                }
                foreach (var e in entries) bw.Write(e);
            }

            // Preview strip of every size on light and dark backgrounds
            using (var strip = new Bitmap(760, 300, PixelFormat.Format32bppArgb))
            using (var g = Graphics.FromImage(strip)) {
                g.Clear(Color.FromArgb(255, 32, 34, 44));
                g.FillRectangle(new SolidBrush(Color.FromArgb(255, 228, 232, 240)), 0, 150, 760, 150);
                int x = 14;
                foreach (int sz in sizes) {
                    using (var t = RenderTile(pet, bounds, sz)) {
                        g.DrawImageUnscaled(t, x, 75 - Math.Min(sz, 128) / 2 - (sz == 256 ? 0 : 0));
                        g.DrawImageUnscaled(t, x, 225 - Math.Min(sz, 128) / 2);
                    }
                    x += (sz == 256 ? 0 : sz) + 18;
                    if (sz == 256) x = 14;
                }
                strip.Save(Path.Combine(root, "scripts", "_icon-preview.png"), ImageFormat.Png);
            }
        }
        Console.WriteLine("OK tokenpet.ico + tokenpet-icon.png");
    }
}