using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Forms = System.Windows.Forms;
using Drawing = System.Drawing;

namespace TokenPetApp
{
    public class PetSavedState
    {
        public double AnchorX { get; set; }
        public double AnchorY { get; set; }
        public bool HasPosition { get; set; }
        public double PetSize { get; set; }
        public double Opacity { get; set; }
        public bool Topmost { get; set; }
        public bool LowDisturb { get; set; }
        public bool RevealFull { get; set; }
        public string DockEdge { get; set; } // "none" | "left" | "right" | "top"

        public PetSavedState()
        {
            PetSize = 128;
            Opacity = 1.0;
            Topmost = true;
            LowDisturb = false;
            RevealFull = false;
            DockEdge = "none";
        }
    }

    internal class PetParticle
    {
        public double X, Y, Vx, Vy, Life, MaxLife, Size;
        public string Kind;
        public Color Color;
    }

    internal static class NativeWin32
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X; public int Y; }

        [DllImport("user32.dll")]
        public static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll")]
        public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

        public const int GWL_EXSTYLE = -20;
        public const int WS_EX_TRANSPARENT = 0x00000020;
        public const int WS_EX_TOOLWINDOW = 0x00000080;
    }

    public static class ServerLauncher
    {
        public static bool IsHealthy(string serverUrl)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(serverUrl.TrimEnd('/') + "/api/health");
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                    return (int)resp.StatusCode == 200;
            }
            catch { return false; }
        }

        private static string ResolveNodeExe()
        {
            string envNode = Environment.GetEnvironmentVariable("NODE_EXE");
            if (!string.IsNullOrWhiteSpace(envNode) && File.Exists(envNode)) return envNode;
            string p = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in p.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                try
                {
                    string c = System.IO.Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(c)) return c;
                }
                catch { }
            }
            string pf = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (File.Exists(pf)) return pf;
            return "node.exe";
        }

        public static bool EnsureServerRunning(string serverUrl)
        {
            if (IsHealthy(serverUrl)) return true;
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string serverJs = System.IO.Path.Combine(baseDir, "server.mjs");
            if (!File.Exists(serverJs)) return false;
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = ResolveNodeExe(),
                    Arguments = "\"" + serverJs + "\"",
                    WorkingDirectory = baseDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
            }
            catch { return false; }

            for (int i = 0; i < 22; i++)
            {
                Thread.Sleep(180);
                if (IsHealthy(serverUrl)) return true;
            }
            return false;
        }
    }

    public class PetWindow : Window
    {
        private readonly string _serverUrl;
        private readonly string _statePath;
        private readonly string _assetsDir;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly Random _rng = new Random();
        private PetSavedState _state;

        // 10 articulated layers + 4 dedicated low-battery poses (with articulated 40% & 20% hand layers!)
        private BitmapSource _imgFurBack, _imgFurLower, _imgFurTopL, _imgFurTopR;
        private BitmapSource _imgScarf, _imgBody, _imgHandL, _imgHandR, _imgFootL, _imgFootR;
        private BitmapSource _poseTired, _poseTiredBody, _poseTiredHandL, _poseTiredHandR;
        private BitmapSource _poseLow, _poseLowBody, _poseLowHandL, _poseLowHandR;
        private BitmapSource _poseWeak, _poseDepleted;

        // Scene root (Background = null so empty Canvas never eats clicks!)
        private readonly Canvas _scene = new Canvas { Background = null };
        private readonly DrawingVisual _petVisual = new DrawingVisual();
        private VisualHost _visualHost;
        private readonly Ellipse _petHitArea = new Ellipse
        {
            Fill = new SolidColorBrush(Color.FromArgb(2, 0, 0, 0)),
            Cursor = Cursors.Hand,
            IsHitTestVisible = true
        };
        private readonly Border _bubbleHit = new Border
        {
            Background = new SolidColorBrush(Color.FromArgb(2, 0, 0, 0)),
            Cursor = Cursors.Hand,
            Visibility = Visibility.Collapsed
        };
        private readonly Canvas _cardsHost = new Canvas { Background = null };

        // Animation & physics state
        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private double _lastSec;
        private readonly DispatcherTimer _animTimer = new DispatcherTimer();
        private readonly DispatcherTimer _pollTimer = new DispatcherTimer();
        private double _nextFrameIntervalMs = 33;

        private bool _isOpen;
        private double _openProgress;
        private double _openTarget;
        private DateTime _openedUtc = DateTime.MinValue;
        private double _petCenterX;
        private double _petCenterY;
        private double _winW = 240;
        private double _winH = 240;

        // Edge cling & hover peek / wave
        private bool _hoveringPet;
        private double _edgePeek; // 0 = clinging half-hidden, 1 = popped out
        private double _hoverWave;
        private double _openOriginX, _openOriginY; // 0..1 smooth hand-wave blend on hover

        // Autonomous idle behaviors (9 decoupled actions, calm 18-34s cadence)
        private string _idleActName = "none";
        private double _idleActT;
        private double _idleActDur;
        private bool _idleActFiredMid;
        private double _nextIdleActSec = 9.0;

        // Organic Fluff-Poof Spring Morph (zero double-exposure ghosting!)
        private string _morphCurPose = "rig";
        private string _morphPrevPose = "rig";
        private double _morphT = 1.0;
        private double _morphDur = 0.58;
        private AppleMenuWindow _appleMenu;

        // Head-top Reset Notification Bubble
        private bool _resetBubbleActive;
        private string _resetBubbleText = "";
        private Color _resetBubbleColor = ColorFromHex("#65E6B5");
        private double _resetBubbleT;
        private const double ResetBubbleMaxT = 18.0;
        private readonly Dictionary<string, long> _prevWindowSec = new Dictionary<string, long>();
        private readonly HashSet<string> _notifiedResets = new HashSet<string>();

        // Interactions
        private bool _dragging;
        private bool _dragMoved;
        private Point _dragStartScreen;
        private double _dragStartAnchorX, _dragStartAnchorY;
        private bool _clickThrough;
        private double _pettingEnergy;
        private double _lastCrownX = double.NaN;
        private int _lastCrownDir;

        // Blink / sleep / recharge
        private double _blinkProg;
        private double _nextBlinkSec = 2.6;
        private double _peekTimer;
        private bool _rechargeActive;
        private double _rechargeT;
        private Color _rechargeColor = ColorFromHex("#65E6B5");
        private readonly Dictionary<string, int> _lastMinByProvider = new Dictionary<string, int>();
        private readonly Dictionary<string, string> _selectedAccByProvider = new Dictionary<string, string>();
        private readonly List<PetParticle> _particles = new List<PetParticle>();
        private readonly List<double[]> _microStars = new List<double[]>();

        // Data
        private Dictionary<string, object> _summary;
        private string _overrideMood = "live";
        private int _bootingServer;

        // Tray
        private Forms.NotifyIcon _trayIcon;
        private bool _forceExit;

        public PetWindow(string serverUrl, string statePath, string assetsDir, EventWaitHandle wakeEvent)
        {
            _serverUrl = serverUrl.TrimEnd('/');
            _statePath = statePath;
            _assetsDir = assetsDir;
            _state = LoadState();
            if (string.IsNullOrEmpty(_state.DockEdge)) _state.DockEdge = "none";

            Title = "墨团 Token Pet";
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            Topmost = _state.Topmost;
            Opacity = Clamp(_state.Opacity, 0.5, 1.0);
            WindowStartupLocation = WindowStartupLocation.Manual;

            if (!_state.HasPosition)
            {
                _state.AnchorX = SystemParameters.WorkArea.Right - 110;
                _state.AnchorY = SystemParameters.WorkArea.Bottom - 105;
                _state.HasPosition = true;
            }
            ClampAnchorToVirtualScreen();

            LoadSprites();
            InitMicroStars();

            _visualHost = new VisualHost(_petVisual);
            _scene.Children.Add(_visualHost);
            _scene.Children.Add(_petHitArea);
            _scene.Children.Add(_bubbleHit);
            _scene.Children.Add(_cardsHost);
            Content = _scene;

            ApplyWindowBoundsForState(false);

            _petHitArea.MouseLeftButtonDown += OnMouseDownPet;
            _petHitArea.MouseRightButtonUp += OnRightClickPet;
            _petHitArea.MouseMove += OnMouseMovePet;
            _petHitArea.MouseLeftButtonUp += OnMouseUpPet;
            _petHitArea.MouseEnter += (s, e) => { _hoveringPet = true; };
            _petHitArea.MouseLeave += (s, e) => { _hoveringPet = false; };
            _bubbleHit.MouseLeftButtonDown += (s, e) =>
            {
                e.Handled = true;
                _resetBubbleActive = false;
                _bubbleHit.Visibility = Visibility.Collapsed;
                SetOpen(true);
            };

            MouseLeftButtonDown += OnMouseDownPet;
            MouseRightButtonUp += OnRightClickPet;
            MouseMove += OnMouseMovePet;
            MouseLeftButtonUp += OnMouseUpPet;

            SourceInitialized += (s, e) =>
            {
                var hwnd = new WindowInteropHelper(this).Handle;
                int ex = NativeWin32.GetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE);
                NativeWin32.SetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE, ex | NativeWin32.WS_EX_TOOLWINDOW);
            };

            SetupTray();

            if (wakeEvent != null)
            {
                Task.Run(() =>
                {
                    while (true)
                    {
                        wakeEvent.WaitOne();
                        Dispatcher.BeginInvoke(new Action(() =>
                        {
                            Show();
                            Activate();
                            FetchSummaryAsync();
                        }));
                    }
                });
            }

            Closing += (s, e) =>
            {
                CloseAppleMenu();
                if (!_forceExit) { e.Cancel = true; Hide(); }
                else
                {
                    SaveState();
                    if (_trayIcon != null) { _trayIcon.Visible = false; _trayIcon.Dispose(); }
                }
            };

            _lastSec = _clock.Elapsed.TotalSeconds;
            _animTimer.Interval = TimeSpan.FromMilliseconds(16);
            _animTimer.Tick += OnAnimTick;
            _animTimer.Start();

            _pollTimer.Interval = TimeSpan.FromSeconds(30);
            _pollTimer.Tick += (s, e) => FetchSummaryAsync();
            _pollTimer.Start();

            Loaded += (s, e) => FetchSummaryAsync();
            Deactivated += (s, e) =>
            {
                if (_isOpen && !_dragging && _appleMenu == null && (DateTime.UtcNow - _openedUtc).TotalMilliseconds > 450)
                    SetOpen(false);
            };
        }

        private void InitMicroStars()
        {
            for (int i = 0; i < 16; i++)
            {
                _microStars.Add(new[]
                {
                    _rng.NextDouble() * Math.PI * 2,
                    0.2 + _rng.NextDouble() * 0.8,
                    1.4 + _rng.NextDouble() * 2.2,
                    _rng.NextDouble() * Math.PI * 2
                });
            }
        }

        private BitmapSource LoadPng(string file)
        {
            string full = System.IO.Path.Combine(_assetsDir, file);
            if (!File.Exists(full)) return null;
            var bi = new BitmapImage();
            bi.BeginInit();
            bi.CacheOption = BitmapCacheOption.OnLoad;
            bi.UriSource = new Uri(full, UriKind.Absolute);
            bi.EndInit();
            bi.Freeze();
            return bi;
        }

        private void LoadSprites()
        {
            _imgFurBack = LoadPng("fur-back.png");
            _imgFurLower = LoadPng("fur-lower.png");
            _imgFurTopL = LoadPng("fur-top-left.png");
            _imgFurTopR = LoadPng("fur-top-right.png");
            _imgScarf = LoadPng("scarf.png");
            _imgBody = LoadPng("body.png");
            _imgHandL = LoadPng("hand-left.png");
            _imgHandR = LoadPng("hand-right.png");
            _imgFootL = LoadPng("foot-left.png");
            _imgFootR = LoadPng("foot-right.png");
            _poseTired = LoadPng("pose-tired.png");
            _poseTiredBody = LoadPng("pose-tired-body.png");
            _poseTiredHandL = LoadPng("pose-tired-hand-l.png");
            _poseTiredHandR = LoadPng("pose-tired-hand-r.png");
            _poseLow = LoadPng("pose-low.png");
            _poseLowBody = LoadPng("pose-low-body.png");
            _poseLowHandL = LoadPng("pose-low-hand-l.png");
            _poseLowHandR = LoadPng("pose-low-hand-r.png");
            _poseWeak = LoadPng("pose-weak.png");
            _poseDepleted = LoadPng("pose-depleted.png");
        }

        private Rect GetCurrentMonitorWorkAreaDip()
        {
            double dpi = GetDpiScale();
            var pt = new Drawing.Point((int)(_state.AnchorX * dpi), (int)(_state.AnchorY * dpi));
            var scr = Forms.Screen.FromPoint(pt);
            var wa = scr.WorkingArea;
            return new Rect(wa.Left / dpi, wa.Top / dpi, wa.Width / dpi, wa.Height / dpi);
        }

        private void ClampAnchorToVirtualScreen()
        {
            double vL = SystemParameters.VirtualScreenLeft + 18;
            double vT = SystemParameters.VirtualScreenTop + 18;
            double vR = SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - 18;
            double vB = SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - 40;
            _state.AnchorX = Clamp(_state.AnchorX, vL, vR);
            _state.AnchorY = Clamp(_state.AnchorY, vT, vB);
        }

        private void ApplyWindowBoundsForState(bool expanded)
        {
            double S = _state.PetSize;
            Rect wa = GetCurrentMonitorWorkAreaDip();

            // Snap anchor accurately when docked to screen edge
            if (!expanded && _state.DockEdge != "none")
            {
                if (_state.DockEdge == "left") _state.AnchorX = wa.Left + S * 0.24;
                else if (_state.DockEdge == "right") _state.AnchorX = wa.Right - S * 0.24;
                else if (_state.DockEdge == "top") _state.AnchorY = wa.Top + S * 0.24;
            }

            if (!expanded)
            {
                // Generous top headroom for reset notification bubble + overhead particles
                _winW = Math.Max(260, S + 132);
                _winH = Math.Max(236, S + 108);
                _petCenterX = _winW * 0.5;
                _petCenterY = _winH * 0.60;
            }
            else
            {
                _winW = Math.Min(wa.Width - 12, Math.Max(820, S + 680));
                _winH = Math.Min(wa.Height - 12, Math.Max(420, S + 270));
                double minTopY = Math.Max(215, S * 1.30);
                double minBotMargin = Math.Max(108, S * 0.72);
                double minSideX = Math.Min(_winW * 0.5, 310);

                _petCenterX = _winW * 0.5;
                _petCenterY = Math.Min(_winH - minBotMargin, Math.Max(minTopY, _winH * 0.54));
            }

            Width = _winW;
            Height = _winH;
            _scene.Width = _winW;
            _scene.Height = _winH;
            _visualHost.Width = _winW;
            _visualHost.Height = _winH;
            _cardsHost.Width = _winW;
            _cardsHost.Height = _winH;

            double newLeft = _state.AnchorX - _petCenterX;
            double newTop = _state.AnchorY - _petCenterY;
            if (expanded)
            {
                double minTopY = Math.Max(215, S * 1.30);
                double minBotMargin = Math.Max(108, S * 0.72);
                double minSideX = Math.Min(_winW * 0.5, 310);
                newLeft = Clamp(newLeft, wa.Left + 4, wa.Right - _winW - 4);
                newTop = Clamp(newTop, wa.Top + 4, wa.Bottom - _winH - 4);
                _openOriginX = Clamp(_state.AnchorX - newLeft, 24, _winW - 24);
                _openOriginY = Clamp(_state.AnchorY - newTop, 24, _winH - 24);
                _petCenterX = Clamp(_state.AnchorX - newLeft, minSideX, _winW - minSideX);
                _petCenterY = Clamp(_state.AnchorY - newTop, minTopY, _winH - minBotMargin);
            }
            else
            {
                _openOriginX = _petCenterX;
                _openOriginY = _petCenterY;
            }
            Left = newLeft;
            Top = newTop;

            UpdatePetHitRect(_petCenterX, _petCenterY);
        }

        private void UpdatePetHitRect(double cx, double cy)
        {
            double S = _state.PetSize;
            double hitW = S * 0.98;
            double hitH = S * 1.02;
            _petHitArea.Width = hitW;
            _petHitArea.Height = hitH;
            Canvas.SetLeft(_petHitArea, cx - hitW * 0.5);
            Canvas.SetTop(_petHitArea, cy - hitH * 0.5);
        }

        private string CurrentMood()
        {
            if (_overrideMood != "live") return _overrideMood;
            var ps = GetDict(_summary, "petState");
            return GetStr(ps, "mood", "confused");
        }

        private ArrayList CurrentPlanets()
        {
            var ps = GetDict(_summary, "petState");
            return ps != null && ps.ContainsKey("planets") ? ps["planets"] as ArrayList : null;
        }

        private string DesiredPoseKey(string mood, double stage2)
        {
            // When docked to screen edge, lock to the fixed edge-cling rig template across all quota states
            if (_state.DockEdge != "none") return "rig";
            if (stage2 >= 0.06 || _rechargeActive || _pettingEnergy > 0.35) return "rig";
            if (_idleActName != "none")
            {
                if (_idleActName == "shy_peek") return "tired";
                if (_idleActName == "sleep_bubble") return "depleted";
                return "rig";
            }
            if (mood == "tired" || mood == "low" || mood == "weak" || mood == "depleted") return mood;
            return "rig";
        }

        private void StartIdleAction(string forcedName)
        {
            string mood = CurrentMood();
            if (_isOpen || _dragging || _rechargeActive || _state.DockEdge != "none") return;

            string[] pool;
            if (!string.IsNullOrEmpty(forcedName)) pool = new[] { forcedName };
            else if (mood == "depleted")
                pool = new[] { "sleep_bubble", "wave_hello", "curious_look", "shy_peek", "doze_nod", "stretch_yawn" };
            else if (mood == "energetic" || mood == "good")
                pool = new[] { "wave_hello", "curious_look", "fluff_shake", "happy_hop", "adjust_scarf", "chase_firefly", "shy_peek", "stretch_yawn" };
            else
                pool = new[] { "wave_hello", "curious_look", "fluff_shake", "happy_hop", "stretch_yawn", "adjust_scarf", "chase_firefly", "doze_nod", "shy_peek", "sleep_bubble" };

            string name = pool[_rng.Next(pool.Length)];
            _idleActName = name;
            _idleActT = 0;
            _idleActFiredMid = false;
            switch (name)
            {
                case "wave_hello":
                    _idleActDur = 2.35;
                    SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.35, ColorFromHex("#F472B6"), 4, "heart");
                    break;
                case "curious_look": _idleActDur = 2.9; break;
                case "fluff_shake":
                    _idleActDur = 1.35;
                    SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.25, Colors.White, 5, "heart");
                    SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.28, ColorFromHex("#A78BFA"), 4, "star");
                    break;
                case "happy_hop":
                case "shy_peek":
                    _idleActDur = name == "happy_hop" ? 1.55 : 2.4;
                    SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.35, ColorFromHex("#F472B6"), 4, "heart");
                    break;
                case "stretch_yawn": _idleActDur = 2.5; break;
                case "adjust_scarf":
                    _idleActDur = 2.0;
                    SpawnBurst(_petCenterX, _petCenterY + _state.PetSize * 0.08, ColorFromHex("#F8D778"), 4, "heart");
                    break;
                case "chase_firefly": _idleActDur = 3.6; break;
                case "doze_nod": _idleActDur = 2.8; break;
                case "sleep_bubble": _idleActDur = 2.7; break;
                default: _idleActDur = 2.2; break;
            }
        }

        private void TriggerResetBubble(string text, Color color)
        {
            _resetBubbleActive = true;
            _resetBubbleText = text;
            _resetBubbleColor = color;
            _resetBubbleT = 0;
            SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.45, color, 7, "star");
            SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.42, Colors.White, 4, "heart");
        }

        private void OnMouseDownPet(object sender, MouseButtonEventArgs e)
        {
            if (e.Handled) return;
            Point p = e.GetPosition(_scene);
            var dep = e.OriginalSource as DependencyObject;
            if (dep != null && dep != _cardsHost && IsChildOf(dep, _cardsHost)) return;
            if (dep != null && (dep == _bubbleHit || IsChildOf(dep, _bubbleHit))) return;

            bool hitPet = (sender == _petHitArea) || Math.Sqrt(Math.Pow(p.X - _petCenterX, 2) + Math.Pow(p.Y - _petCenterY, 2)) <= _state.PetSize * 0.58;
            if (hitPet)
            {
                e.Handled = true;
                _dragging = true;
                _dragMoved = false;
                _idleActName = "none";
                NativeWin32.POINT cp;
                NativeWin32.GetCursorPos(out cp);
                _dragStartScreen = new Point(cp.X, cp.Y);
                _dragStartAnchorX = _state.AnchorX;
                _dragStartAnchorY = _state.AnchorY;
                _petHitArea.CaptureMouse();
            }
            else if (_isOpen)
            {
                e.Handled = true;
                SetOpen(false);
            }
        }

        private void OnMouseMovePet(object sender, MouseEventArgs e)
        {
            if (_dragging)
            {
                NativeWin32.POINT cp;
                NativeWin32.GetCursorPos(out cp);
                double dpiScale = GetDpiScale();
                double dx = (cp.X - _dragStartScreen.X) / dpiScale;
                double dy = (cp.Y - _dragStartScreen.Y) / dpiScale;
                if (Math.Sqrt(dx * dx + dy * dy) > 4)
                {
                    _dragMoved = true;
                    _state.DockEdge = "none";
                }
                _state.AnchorX = _dragStartAnchorX + dx;
                _state.AnchorY = _dragStartAnchorY + dy;
                ClampAnchorToVirtualScreen();
                Left = _state.AnchorX - _petCenterX;
                Top = _state.AnchorY - _petCenterY;
                return;
            }

            Point p = e.GetPosition(_scene);
            double S = _state.PetSize;
            bool inCrown = !_isOpen && Math.Abs(p.X - _petCenterX) < S * 0.36 && p.Y < _petCenterY - S * 0.12 && p.Y > _petCenterY - S * 0.58;
            if (inCrown)
            {
                if (!double.IsNaN(_lastCrownX))
                {
                    double dx = p.X - _lastCrownX;
                    if (Math.Abs(dx) > 5)
                    {
                        int dir = dx > 0 ? 1 : -1;
                        if (dir != _lastCrownDir && _lastCrownDir != 0)
                        {
                            _pettingEnergy = Math.Min(1.5, _pettingEnergy + 0.55);
                            SpawnParticle(p.X, _petCenterY - S * 0.48, 0, -28, 6.5, "heart", ColorFromHex("#F472B6"), 1.0);
                        }
                        _lastCrownDir = dir;
                        _lastCrownX = p.X;
                    }
                }
                else _lastCrownX = p.X;
            }
            else { _lastCrownX = double.NaN; _lastCrownDir = 0; }
        }

        private void OnMouseUpPet(object sender, MouseButtonEventArgs e)
        {
            if (!_dragging) return;
            e.Handled = true;
            _dragging = false;
            _petHitArea.ReleaseMouseCapture();

            if (_dragMoved)
            {
                // Detect screen edge cling on release (Left / Right / Top of active monitor)
                Rect wa = GetCurrentMonitorWorkAreaDip();
                double S = _state.PetSize;
                double edgeThresh = S * 0.48;
                if (_state.AnchorX <= wa.Left + edgeThresh)
                {
                    _state.DockEdge = "left";
                    _idleActName = "none";
                    _state.AnchorX = wa.Left + S * 0.24;
                    if (!_isOpen) ApplyWindowBoundsForState(false);
                }
                else if (_state.AnchorX >= wa.Right - edgeThresh)
                {
                    _state.DockEdge = "right";
                    _idleActName = "none";
                    _state.AnchorX = wa.Right - S * 0.24;
                    if (!_isOpen) ApplyWindowBoundsForState(false);
                }
                else if (_state.AnchorY <= wa.Top + edgeThresh)
                {
                    _state.DockEdge = "top";
                    _idleActName = "none";
                    _state.AnchorY = wa.Top + S * 0.24;
                    if (!_isOpen) ApplyWindowBoundsForState(false);
                }
                else
                {
                    _state.DockEdge = "none";
                }
                SaveState();
                return;
            }

            if (CurrentMood() == "depleted") _peekTimer = 1.4;
            SetOpen(!_isOpen);
        }

        private void SetOpen(bool open)
        {
            if (_isOpen == open) return;
            _isOpen = open;
            _openTarget = open ? 1.0 : 0.0;
            _idleActName = "none";
            if (open) _particles.RemoveAll(p => p.Kind == "zzz" || p.Kind == "soul" || p.Kind == "sweat");

            if (open)
            {
                _openedUtc = DateTime.UtcNow;
                _resetBubbleActive = false;
                _bubbleHit.Visibility = Visibility.Collapsed;
                ApplyWindowBoundsForState(true);
                Activate();
                SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.32, ColorFromHex("#A78BFA"), 10, "star");
                SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.30, Colors.White, 5, "heart");
                BuildGalaxyCards();
                if (_summary == null) FetchSummaryAsync();
            }
            else
            {
                _cardsHost.Children.Clear();
                SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.35, ColorFromHex("#A78BFA"), 8, "star");
            }
        }

        private void TriggerRecharge(Color color)
        {
            _rechargeActive = true;
            _rechargeT = 0;
            _rechargeColor = color;
        }

        private void SpawnParticle(double x, double y, double vx, double vy, double size, string kind, Color col, double maxLife)
        {
            if (_particles.Count > 70) _particles.RemoveAt(0);
            _particles.Add(new PetParticle { X = x, Y = y, Vx = vx, Vy = vy, Size = size, Kind = kind, Color = col, MaxLife = maxLife });
        }

        private void SpawnBurst(double x, double y, Color col, int count, string kind)
        {
            for (int i = 0; i < count; i++)
            {
                double ang = -Math.PI * 0.9 + _rng.NextDouble() * Math.PI * 0.8;
                double spd = 28 + _rng.NextDouble() * 62;
                SpawnParticle(x + (_rng.NextDouble() - 0.5) * 24, y, Math.Cos(ang) * spd, Math.Sin(ang) * spd - 10, 5 + _rng.NextDouble() * 4.5, kind, col, 0.9 + _rng.NextDouble() * 0.6);
            }
        }

        private List<Tuple<Dictionary<string, object>, double, double, double, double>> ComputeGalaxyPoints()
        {
            var res = new List<Tuple<Dictionary<string, object>, double, double, double, double>>();
            var planets = CurrentPlanets();
            if (planets == null || planets.Count == 0) return res;

            // Always bloom upward out of the opened head!
            double radius = Math.Max(124, _state.PetSize * 0.94);
            int n = Math.Min(planets.Count, 5);
            double flankOffset = Math.Max(264, radius + 132);

            for (int i = 0; i < n; i++)
            {
                var p = planets[i] as Dictionary<string, object>;
                if (p == null) continue;
                double spread = n == 1 ? 0 : ((double)i / (n - 1) - 0.5);
                double ang = -Math.PI * 0.5 + spread * Math.Min(1.45, 0.72 * n);
                double px = Clamp(_petCenterX + Math.Cos(ang) * radius, 44, _winW - 44);
                double py = Clamp(_petCenterY + Math.Sin(ang) * (radius * 0.84), 44, _winH - 44);

                double cx;
                if (n == 2)
                    cx = i == 0
                        ? Clamp(_petCenterX - flankOffset, 134, _winW - 134)
                        : Clamp(_petCenterX + flankOffset, 134, _winW - 134);
                else
                {
                    double side = spread < 0 ? -1 : (spread > 0 ? 1 : (_petCenterX > _winW * 0.5 ? -1 : 1));
                    cx = Clamp(px + side * 144, 134, _winW - 134);
                }
                res.Add(Tuple.Create(p, px, py, cx, py));
            }
            return res;
        }

        private void BuildGalaxyCards()
        {
            _cardsHost.Children.Clear();
            var pts = ComputeGalaxyPoints();
            if (pts.Count == 0) return;

            var built = new List<Tuple<Border, double, double>>();
            double maxCh = 0;

            foreach (var item in pts)
            {
                var card = CreatePlanetCard(item.Item1);
                card.Measure(new Size(248, 460));
                double ch = card.DesiredSize.Height;
                if (ch > maxCh) maxCh = ch;
                built.Add(Tuple.Create(card, item.Item4, ch));
            }

            // Flank cards cleanly left & right of the upward-blooming brain galaxy, top-aligned
            double rowTop = Clamp(_petCenterY - 172, 14, Math.Max(14, _winH - maxCh - 14));

            foreach (var b in built)
            {
                double cw = 244;
                Canvas.SetLeft(b.Item1, Clamp(b.Item2 - cw * 0.5, 8, _winW - cw - 8));
                Canvas.SetTop(b.Item1, Clamp(rowTop, 8, Math.Max(8, _winH - b.Item3 - 8)));
                _cardsHost.Children.Add(b.Item1);
            }
        }

        private Border CreatePlanetCard(Dictionary<string, object> planet)
        {
            string provider = GetStr(planet, "provider", "codex");
            string label = GetStr(planet, "label", provider);
            string colorHex = GetStr(planet, "color", "#A78BFA");
            var accounts = planet.ContainsKey("accounts") ? planet["accounts"] as ArrayList : null;
            Dictionary<string, object> acc = null;
            if (accounts != null && accounts.Count > 0)
            {
                string wantId = _selectedAccByProvider.ContainsKey(provider)
                    ? _selectedAccByProvider[provider]
                    : GetStr(planet, "activeAccountId", "");
                foreach (var obj in accounts)
                {
                    var d = obj as Dictionary<string, object>;
                    if (d != null && GetStr(d, "id", "") == wantId) { acc = d; break; }
                }
                if (acc == null) acc = accounts[0] as Dictionary<string, object>;
            }

            var border = new Border
            {
                Width = 244,
                Background = BrushFromHex("#E41B1E2B"),
                BorderBrush = BrushFromHex("#3AFFFFFF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(14),
                Padding = new Thickness(12, 10, 12, 10),
                Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 22, ShadowDepth = 6, Opacity = 0.48 }
            };

            var stack = new StackPanel();
            if (acc == null) { border.Child = stack; return border; }

            // Header
            var head = new DockPanel { LastChildFill = false, Margin = new Thickness(0, 0, 0, 2) };
            var brandRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            brandRow.Children.Add(new Ellipse { Width = 9, Height = 9, Fill = BrushFromHex(colorHex), Margin = new Thickness(0, 0, 7, 0) });
            brandRow.Children.Add(new TextBlock { Text = label, FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = BrushFromHex("#F5F5F7") });
            DockPanel.SetDock(brandRow, Dock.Left);
            head.Children.Add(brandRow);

            var planPill = new Border
            {
                BorderBrush = BrushFromHex("#30FFFFFF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(7, 1, 7, 1)
            };
            planPill.Child = new TextBlock { Text = GetStr(acc, "planLabel", ""), FontSize = 10.5, Foreground = BrushFromHex("#CBD5E1") };
            DockPanel.SetDock(planPill, Dock.Right);
            head.Children.Add(planPill);
            stack.Children.Add(head);

            // Email
            string email = _state.RevealFull ? GetStr(acc, "fullName", GetStr(acc, "name", "")) : GetStr(acc, "name", "");
            stack.Children.Add(new TextBlock
            {
                Text = email,
                FontSize = 11.5,
                Foreground = BrushFromHex("#A4A9BA"),
                Margin = new Thickness(0, 0, 0, 7),
                TextTrimming = TextTrimming.CharacterEllipsis
            });

            // Multi-account tabs
            if (accounts != null && accounts.Count > 1)
            {
                var tabs = new WrapPanel { Margin = new Thickness(0, 0, 0, 6) };
                string curId = GetStr(acc, "id", "");
                foreach (var obj in accounts)
                {
                    var d = obj as Dictionary<string, object>;
                    if (d == null) continue;
                    string aid = GetStr(d, "id", "");
                    string aname = _state.RevealFull ? GetStr(d, "fullName", GetStr(d, "name", "")) : GetStr(d, "name", "");
                    bool active = aid == curId;
                    var tb = new Button
                    {
                        Content = aname,
                        FontSize = 10,
                        Padding = new Thickness(6, 2, 6, 2),
                        Margin = new Thickness(0, 0, 4, 4),
                        Background = BrushFromHex(active ? "#38A78BFA" : "#12FFFFFF"),
                        Foreground = BrushFromHex(active ? "#F5F5F7" : "#A4A9BA"),
                        BorderBrush = BrushFromHex(active ? "#80A78BFA" : "#22FFFFFF"),
                        BorderThickness = new Thickness(1),
                        Cursor = Cursors.Hand
                    };
                    tb.Click += (s, e) => { _selectedAccByProvider[provider] = aid; BuildGalaxyCards(); };
                    tabs.Children.Add(tb);
                }
                stack.Children.Add(tabs);
            }

            // Separate 5h, 7d, and Claude meters EACH WITH ITS OWN RESET TIMER!
            var w5 = GetDict(acc, "window5h");
            var w7 = GetDict(acc, "windowWeekly");
            var c5 = GetDict(acc, "claude5h");
            var c7 = GetDict(acc, "claudeWeekly");

            bool isAgy = provider == "antigravity";
            stack.Children.Add(MakeBarBlock(isAgy ? "Gemini 5h" : "5h 额度", isAgy ? "Gemini 5h 重置" : "5h 重置", w5));
            stack.Children.Add(MakeBarBlock(isAgy ? "Gemini 7d" : "7d 周额", isAgy ? "Gemini 7d 重置" : "7d 重置", w7));
            if (c5 != null)
                stack.Children.Add(MakeBarBlock("Claude 5h", "Claude 5h 重置", c5));
            if (c7 != null)
                stack.Children.Add(MakeBarBlock("Claude 7d", "Claude 7d 重置", c7));

            // Footer
            var foot = new DockPanel { LastChildFill = false, Margin = new Thickness(0, 5, 0, 0) };
            var statusLbl = new TextBlock { Text = GetStr(acc, "statusText", ""), FontSize = 10.5, Foreground = BrushFromHex("#8F96AA"), VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(statusLbl, Dock.Left);
            foot.Children.Add(statusLbl);

            if (provider == "antigravity")
            {
                string aid = GetStr(acc, "id", "");
                var syncBtn = new Button
                {
                    Content = "同步 CLI",
                    FontSize = 10,
                    Padding = new Thickness(6, 2, 6, 2),
                    Background = BrushFromHex("#24A78BFA"),
                    Foreground = BrushFromHex("#DDD6FE"),
                    BorderBrush = BrushFromHex("#55A78BFA"),
                    BorderThickness = new Thickness(1),
                    Cursor = Cursors.Hand
                };
                syncBtn.Click += (s, e) => SyncAgyAccountAsync(aid);
                DockPanel.SetDock(syncBtn, Dock.Right);
                foot.Children.Add(syncBtn);
            }
            stack.Children.Add(foot);

            border.Child = stack;
            return border;
        }

        private UIElement MakeBarBlock(string label, string resetPrefix, Dictionary<string, object> win)
        {
            var wrap = new StackPanel { Margin = new Thickness(0, 0, 0, 6) };
            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(60) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(36) });

            var lbl = new TextBlock { Text = label, FontSize = 11.5, Foreground = BrushFromHex("#A4A9BA"), VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(lbl, 0);
            g.Children.Add(lbl);

            int? pct = (win != null && win.ContainsKey("remainingPercent") && win["remainingPercent"] != null)
                ? (int?)Convert.ToInt32(win["remainingPercent"]) : null;
            string hex = !pct.HasValue ? "#64748B"
                : (pct.Value >= 70 ? "#65E6B5" : (pct.Value >= 45 ? "#F8D778" : (pct.Value >= 20 ? "#FF9F5A" : "#FF7979")));

            var track = new Border
            {
                Height = 7,
                CornerRadius = new CornerRadius(3.5),
                Background = BrushFromHex("#1AFFFFFF"),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(2, 0, 6, 0)
            };
            double ratio = pct.HasValue ? Clamp(pct.Value, 0, 100) / 100.0 : 0.0;
            track.Child = new Border
            {
                Height = 7,
                CornerRadius = new CornerRadius(3.5),
                Background = BrushFromHex(hex),
                HorizontalAlignment = HorizontalAlignment.Left,
                Width = Math.Round(114 * ratio)
            };
            Grid.SetColumn(track, 1);
            g.Children.Add(track);

            var val = new TextBlock
            {
                Text = pct.HasValue ? (pct.Value + "%") : "--",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                HorizontalAlignment = HorizontalAlignment.Right,
                VerticalAlignment = VerticalAlignment.Center,
                Foreground = BrushFromHex(pct.HasValue && pct.Value <= 20 ? "#FF7979" : "#F5F5F7")
            };
            Grid.SetColumn(val, 2);
            g.Children.Add(val);
            wrap.Children.Add(g);

            bool isReady;
            string resetText = FormatResetExplicit(resetPrefix, win, out isReady);
            wrap.Children.Add(new TextBlock
            {
                Text = resetText,
                FontSize = 10,
                Margin = new Thickness(50, 2, 0, 0),
                Foreground = BrushFromHex(isReady ? "#65E6B5" : "#8F96AA")
            });
            return wrap;
        }

        private void OnAnimTick(object sender, EventArgs e)
        {
            double now = _clock.Elapsed.TotalSeconds;
            double dt = Math.Min(0.05, now - _lastSec);
            _lastSec = now;

            bool activeAnim = _dragging || _rechargeActive || _idleActName != "none" || _resetBubbleActive || _morphT < 1.0
                || Math.Abs(_openTarget - _openProgress) > 0.002 || _isOpen || _pettingEnergy > 0.05 || _hoveringPet;
            double wantMs = activeAnim ? 16 : (_state.LowDisturb ? 65 : 40);
            if (Math.Abs(wantMs - _nextFrameIntervalMs) > 5)
            {
                _nextFrameIntervalMs = wantMs;
                _animTimer.Interval = TimeSpan.FromMilliseconds(wantMs);
            }

            // Edge hover peek & hand-wave smoothing
            double wantPeek = (_state.DockEdge != "none" && (_hoveringPet || _isOpen || _resetBubbleActive)) ? 1.0 : 0.0;
            _edgePeek += (wantPeek - _edgePeek) * Math.Min(1.0, dt * 10.0);
            double wantWave = (_hoveringPet && !_isOpen && !_dragging && _idleActName == "none") ? 1.0 : 0.0;
            _hoverWave += (wantWave - _hoverWave) * Math.Min(1.0, dt * 8.0);

            // Open/close timeline
            if (Math.Abs(_openTarget - _openProgress) > 0.0001)
            {
                double dur = _openTarget > 0.5 ? 0.80 : 0.45;
                if (_openTarget > 0.5) _openProgress = Math.Min(1.0, _openProgress + dt / dur);
                else
                {
                    _openProgress = Math.Max(0.0, _openProgress - dt / dur);
                    if (_openProgress <= 0.001 && !_isOpen) ApplyWindowBoundsForState(false);
                }
            }
            _cardsHost.Opacity = Clamp((_openProgress - 0.55) / 0.35, 0, 1);

            bool isDocked = _state.DockEdge != "none";

            // Autonomous idle action scheduler (calm 18-34s companion cadence; paused while docked to keep fixed template)
            if (!_state.LowDisturb && !isDocked && now >= _nextIdleActSec && _idleActName == "none" && !_isOpen && !_dragging)
            {
                StartIdleAction(null);
                _nextIdleActSec = now + 18.0 + _rng.NextDouble() * 16.0;
            }

            // Reset bubble timer
            if (_resetBubbleActive)
            {
                _resetBubbleT += dt;
                if (_resetBubbleT >= ResetBubbleMaxT)
                {
                    _resetBubbleActive = false;
                    _bubbleHit.Visibility = Visibility.Collapsed;
                }
            }

            string mood = CurrentMood();
            if (now >= _nextBlinkSec && (isDocked || mood != "depleted"))
            {
                _blinkProg = 1.0;
                _nextBlinkSec = now + (mood == "tired" ? 1.8 : 2.8) + _rng.NextDouble() * 2.8;
            }
            if (_blinkProg > 0) _blinkProg = Math.Max(0, _blinkProg - dt * 5.5);
            if (_pettingEnergy > 0) _pettingEnergy = Math.Max(0, _pettingEnergy - dt * 1.4);
            if (_peekTimer > 0) _peekTimer = Math.Max(0, _peekTimer - dt);

            if (!_state.LowDisturb && !isDocked && !_isOpen)
            {
                double S = _state.PetSize;
                if (mood == "energetic" && _rng.NextDouble() < dt * 0.9)
                    SpawnParticle(_petCenterX + (_rng.NextDouble() - 0.5) * S * 0.5, _petCenterY - S * 0.45, 0, -24, 5.5, "heart", _rng.NextDouble() > 0.5 ? ColorFromHex("#F472B6") : Colors.White, 1.3);
                else if (mood == "low" && _rng.NextDouble() < dt * 0.5)
                    SpawnParticle(_petCenterX + S * 0.30, _petCenterY - S * 0.22, 5, 16, 4.5, "sweat", ColorFromHex("#7DD3FC"), 0.9);
                else if (mood == "weak" && _rng.NextDouble() < dt * 0.4)
                    SpawnParticle(_petCenterX + S * 0.14, _petCenterY - S * 0.35, 5, -16, 7.0, "soul", Color.FromArgb(220, 232, 238, 255), 1.9);
                else if (mood == "depleted" && _rng.NextDouble() < dt * 0.65)
                    SpawnParticle(_petCenterX + S * 0.22, _petCenterY - S * 0.16, 8, -18, 7.0, "zzz", ColorFromHex("#C4B5FD"), 1.8);
            }

            RenderScene(now, dt, mood);
        }

        private void RenderScene(double t, double dt, string mood)
        {
            double S = _state.PetSize;
            double k = S / 512.0;
            double op = _openProgress;
            double stage1 = op < 0.15 ? Math.Sin((op / 0.15) * Math.PI) : 0;
            double stage2 = Clamp((op - 0.12) / 0.30, 0, 1);
            double stage3 = Clamp((op - 0.36) / 0.34, 0, 1);
            double partEase = EaseOutBack(stage2);

            // Compute visual center shift when peeking out from docked screen edge or gliding down slightly to open
            double peekShiftX = 0, peekShiftY = 0;
            double clingAmt = _state.DockEdge == "none" ? 0 : (1.0 - (_isOpen ? 1.0 : _edgePeek * 0.72));
            if (!_isOpen && _state.DockEdge == "left") peekShiftX = _edgePeek * S * 0.34;
            else if (!_isOpen && _state.DockEdge == "right") peekShiftX = -_edgePeek * S * 0.34;
            else if (!_isOpen && _state.DockEdge == "top") peekShiftY = _edgePeek * S * 0.34;

            double drawCx, drawCy;
            if (op > 0.001)
            {
                double openMove = EaseOutCubic(op);
                drawCx = Lerp(_openOriginX, _petCenterX, openMove);
                drawCy = Lerp(_openOriginY, _petCenterY, openMove);
            }
            else
            {
                drawCx = _petCenterX + peekShiftX;
                drawCy = _petCenterY + peekShiftY;
            }
            UpdatePetHitRect(drawCx, drawCy);

            // Compute autonomous idle action offsets (with rich articulated hand choreography!)
            double actTiltDeg = 0, actHop = 0, actScX = 1, actScY = 1, actShakeX = 0;
            double actHandL = 0, actHandR = 0, actHandLY = 0, actHandRY = 0, actScarfDeg = 0, actLid = 0;
            bool actYawn = false, hasActLook = false;
            double actLookX = 0, actLookY = 0;
            Point? fireflyPt = null;
            double fireflyAlpha = 0, sleepBubbleR = 0, joltAlpha = 0;

            if (_idleActName != "none")
            {
                _idleActT += dt;
                double u = Clamp(_idleActT / _idleActDur, 0, 1);
                if (_idleActName == "wave_hello")
                {
                    double env = Math.Sin(u * Math.PI);
                    double lift = Smoothstep(0, 0.22, u) * (1.0 - Smoothstep(0.78, 1.0, u));
                    actTiltDeg = -6.0 * env;
                    actHandR = (-112.0 + Math.Sin(u * Math.PI * 7.5) * 21.0) * lift;
                    actHandRY = -22.0 * lift;
                    actHandL = 16.0 * env;
                    actHop = Math.Abs(Math.Sin(u * Math.PI * 3.0)) * 5.0 * env;
                }
                else if (_idleActName == "curious_look")
                {
                    double w = Math.Sin(u * Math.PI * 2);
                    actTiltDeg = w * 12.5;
                    actShakeX = w * 5.5;
                    hasActLook = true; actLookX = w * 18 * k; actLookY = -4 * k;
                    actHandL = Math.Max(0, -w) * 37.0 + 10.0 * Math.Sin(u * Math.PI);
                    actHandR = -Math.Max(0, w) * 37.0 - 10.0 * Math.Sin(u * Math.PI);
                    actHandLY = -Math.Max(0, -w) * 12.0;
                    actHandRY = -Math.Max(0, w) * 12.0;
                }
                else if (_idleActName == "fluff_shake")
                {
                    double env = Math.Sin(u * Math.PI);
                    actShakeX = Math.Sin(u * Math.PI * 10) * 6.0 * env;
                    actScX = 1 + 0.08 * env; actScY = 1 + 0.05 * env;
                    actHandL = (48.0 + Math.Sin(u * Math.PI * 12) * 20.0) * env;
                    actHandR = (-48.0 - Math.Sin(u * Math.PI * 12) * 20.0) * env;
                    actHandLY = -12.0 * env; actHandRY = -12.0 * env;
                }
                else if (_idleActName == "happy_hop")
                {
                    if (u < 0.22)
                    {
                        double s = u / 0.22;
                        actScX = 1 + 0.12 * s; actScY = 1 - 0.14 * s;
                        actHandL = -14.0 * s; actHandR = 14.0 * s;
                    }
                    else if (u < 0.72)
                    {
                        double air = (u - 0.22) / 0.50;
                        double lift = Math.Sin(air * Math.PI);
                        actHop = lift * 26;
                        actScX = 0.93; actScY = 1.10;
                        actScarfDeg = -lift * 10;
                        actHandL = 106.0 * lift; actHandR = -106.0 * lift;
                        actHandLY = -26.0 * lift; actHandRY = -26.0 * lift;
                    }
                    else
                    {
                        double land = (u - 0.72) / 0.28;
                        double b = Math.Sin(land * Math.PI);
                        actScX = 1 + 0.10 * b; actScY = 1 - 0.10 * b;
                        actHandL = 25.0 * (1.0 - land); actHandR = -25.0 * (1.0 - land);
                    }
                }
                else if (_idleActName == "stretch_yawn")
                {
                    double env = Math.Sin(u * Math.PI);
                    actScX = 1 - 0.08 * env; actScY = 1 + 0.15 * env;
                    actHandL = 116.0 * env; actHandR = -116.0 * env;
                    actHandLY = -30.0 * env; actHandRY = -30.0 * env;
                    actLid = 0.55 * env;
                    if (u > 0.25 && u < 0.75) actYawn = true;
                }
                else if (_idleActName == "adjust_scarf")
                {
                    double env = Math.Sin(u * Math.PI);
                    double tug = Math.Sin(u * Math.PI * 4) * env;
                    actTiltDeg = tug * 6.0;
                    actScY = 1 + Math.Abs(tug) * 0.05;
                    actHandL = -36 * env + tug * 12; actHandR = 36 * env - tug * 12;
                    actHandLY = -16 * env; actHandRY = -16 * env;
                    actScarfDeg = tug * 8;
                }
                else if (_idleActName == "chase_firefly")
                {
                    double env = Math.Sin(u * Math.PI);
                    double fx = drawCx + Math.Sin(u * Math.PI * 2.5) * S * 0.72;
                    double fy = drawCy - S * 0.54 + Math.Sin(u * Math.PI * 5) * 20;
                    fireflyPt = new Point(fx, fy); fireflyAlpha = env;
                    double dx = fx - drawCx, dy = fy - drawCy;
                    double dist = Math.Sqrt(dx * dx + dy * dy);
                    if (dist > 1) { hasActLook = true; actLookX = (dx / dist) * 18 * k; actLookY = (dy / dist) * 16 * k; }
                    actTiltDeg = Clamp((dx / S) * 11.0, -10.5, 10.5);
                    actShakeX = Clamp(dx * 0.08, -9, 9);
                    double reachR = Clamp(dx / (S * 0.45), 0, 1);
                    double reachL = Clamp(-dx / (S * 0.45), 0, 1);
                    double swat = Math.Sin(u * Math.PI * 10) * 14.0;
                    actHandL = (16.0 + reachL * 85.0 + swat * reachL) * env;
                    actHandR = (-16.0 - reachR * 85.0 + swat * reachR) * env;
                    actHandLY = -22.0 * reachL * env; actHandRY = -22.0 * reachR * env;
                    if (u > 0.92 && !_idleActFiredMid) { _idleActFiredMid = true; SpawnBurst(fx, fy, ColorFromHex("#FEF08A"), 5, "star"); }
                }
                else if (_idleActName == "doze_nod")
                {
                    if (u < 0.70)
                    {
                        double p = u / 0.70;
                        actTiltDeg = p * 10.0; actLid = p * 0.78; actHop = -p * 5;
                        double rub = Math.Sin(p * Math.PI * 3.0) * 9.0;
                        actHandL = 42.0 * p + rub; actHandR = -20.0 * p;
                        actHandLY = -18.0 * p;
                    }
                    else
                    {
                        double j = Math.Sin(((u - 0.70) / 0.30) * Math.PI);
                        actScY = 1 + 0.13 * j; actHop = j * 12; joltAlpha = j;
                        actHandL = 88.0 * j; actHandR = -88.0 * j;
                        actHandLY = -20.0 * j; actHandRY = -20.0 * j;
                    }
                }
                else if (_idleActName == "shy_peek")
                {
                    double env = Math.Sin(u * Math.PI);
                    actTiltDeg = Math.Sin(u * Math.PI * 2) * 6.5 * env;
                    actScX = 1 - 0.05 * env; actScY = 1 - 0.04 * env;
                }
                else if (_idleActName == "sleep_bubble")
                {
                    if (u < 0.78) { sleepBubbleR = 4 + 12 * EaseOutCubic(u / 0.78); actScY = 1 + 0.04 * Math.Sin(u * Math.PI); }
                    else if (!_idleActFiredMid) { _idleActFiredMid = true; SpawnBurst(drawCx + S * 0.16, drawCy - S * 0.04, ColorFromHex("#C4B5FD"), 6, "star"); }
                }
                if (_idleActT >= _idleActDur) _idleActName = "none";
            }

            double rechargeFlash = 0, rechargeHop = 0;
            bool rechargeMouth = false;
            Point? starPos = null;
            if (_rechargeActive)
            {
                _rechargeT += dt;
                if (_rechargeT < 0.75)
                {
                    double p = EaseInOutCubic(_rechargeT / 0.75);
                    starPos = new Point(Lerp(drawCx + 70, drawCx, p), Lerp(drawCy - S * 0.95, drawCy - S * 0.02, p));
                    if (_rechargeT > 0.40) rechargeMouth = true;
                }
                else if (_rechargeT < 1.55)
                {
                    double rk = (_rechargeT - 0.75) / 0.80;
                    rechargeFlash = Math.Sin(rk * Math.PI);
                    rechargeHop = Math.Sin(rk * Math.PI) * 18;
                    if (_rechargeT < 0.81) SpawnBurst(drawCx, drawCy - S * 0.38, ColorFromHex("#F472B6"), 8, "heart");
                }
                else _rechargeActive = false;
            }

            NativeWin32.POINT cp;
            NativeWin32.GetCursorPos(out cp);
            double dpi = GetDpiScale();
            double cursorLocalX = cp.X / dpi - Left;
            double cursorLocalY = cp.Y / dpi - Top;

            using (var dc = _petVisual.RenderOpen())
            {
                // 1. Micro-Galaxy orbits & planets (Stage 3+ — always bloom upward from the opened brain!)
                if (stage3 > 0.01)
                {
                    var pts = ComputeGalaxyPoints();
                    double dirY = -1.0;
                    double coreX = drawCx;
                    double coreY = Lerp(drawCy - S * 0.14, drawCy - S * 0.60, EaseOutCubic(stage3));
                    double gAlpha = EaseOutCubic(stage3);

                    for (int i = 0; i < pts.Count; i++)
                    {
                        var planet = pts[i].Item1;
                        double px = pts[i].Item2, py = pts[i].Item3;
                        double pProg = Clamp((stage3 - i * 0.12) / 0.75, 0, 1);
                        double pEase = EaseOutBack(pProg);
                        double curX = Lerp(coreX, px, pEase);
                        double curY = Lerp(coreY, py, pEase);
                        Color pCol = ColorFromHex(GetStr(planet, "color", "#A78BFA"));

                        var orbitPen = new Pen(new SolidColorBrush(Color.FromArgb((byte)(95 * gAlpha * pProg), pCol.R, pCol.G, pCol.B)), 1.2);
                        var fig = new PathFigure { StartPoint = new Point(coreX, coreY) };
                        fig.Segments.Add(new QuadraticBezierSegment(new Point((coreX + curX) * 0.5, (coreY + curY) * 0.5 + dirY * 18), new Point(curX, curY), true));
                        dc.DrawGeometry(null, orbitPen, new PathGeometry(new[] { fig }));

                        double pR = 13.5 * Clamp(pEase, 0, 1.08);
                        var halo = new RadialGradientBrush(Color.FromArgb((byte)(175 * gAlpha), pCol.R, pCol.G, pCol.B), Color.FromArgb(0, pCol.R, pCol.G, pCol.B));
                        dc.DrawEllipse(halo, null, new Point(curX, curY), pR * 2.2, pR * 2.2);

                        var orb = new RadialGradientBrush(Colors.White, pCol) { GradientOrigin = new Point(0.32, 0.30) };
                        dc.DrawEllipse(orb, null, new Point(curX, curY), pR, pR);

                        if (GetStr(planet, "provider", "") == "antigravity")
                        {
                            dc.PushTransform(new RotateTransform(-18, curX, curY));
                            dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb((byte)(185 * gAlpha), 221, 214, 254)), 1.6), new Point(curX, curY), pR * 1.65, pR * 0.44);
                            dc.Pop();
                        }
                    }

                    double coreR = (16 + Math.Sin(t * 3.2) * 1.3) * EaseOutBack(stage3);
                    var cHalo = new RadialGradientBrush(Color.FromArgb((byte)(190 * gAlpha), 167, 139, 250), Color.FromArgb(0, 17, 19, 29));
                    dc.DrawEllipse(cHalo, null, new Point(coreX, coreY), coreR * 2.6, coreR * 2.6);
                    var cOrb = new RadialGradientBrush(Color.FromArgb((byte)(245 * gAlpha), 255, 255, 255), Color.FromArgb((byte)(160 * gAlpha), 99, 102, 241))
                    {
                        GradientOrigin = new Point(0.35, 0.32)
                    };
                    dc.DrawEllipse(cOrb, null, new Point(coreX, coreY), coreR, coreR);
                }

                // 2. Pet body transform + Edge Cling rotation
                double breathRate = mood == "energetic" ? 3.4 : (mood == "depleted" ? 1.1 : (mood == "weak" ? 1.5 : (mood == "tired" ? 1.8 : 2.3)));
                double breathAmp = mood == "energetic" ? 0.036 : (mood == "depleted" ? 0.018 : 0.024);
                double breath = Math.Sin(t * breathRate);

                // Organic Fluff-Poof Spring Morph (ZERO double-exposure ghosting!)
                string targetPose = DesiredPoseKey(mood, stage2);
                if (_morphCurPose != targetPose)
                {
                    _morphPrevPose = _morphCurPose;
                    _morphCurPose = targetPose;
                    _morphT = 0.0;
                    _morphDur = _idleActName == "none" ? 0.64 : 0.54;
                    for (int si = 0; si < 3; si++)
                        SpawnParticle(drawCx + (_rng.NextDouble() - 0.5) * S * 0.46, drawCy + (_rng.NextDouble() - 0.5) * S * 0.28, (_rng.NextDouble() - 0.5) * 30, -16 - _rng.NextDouble() * 18, 3.6 + _rng.NextDouble() * 2.0, "star", si == 0 ? ColorFromHex("#F5F5F7") : ColorFromHex("#C4B5FD"), 0.65);
                }
                if (_morphT < 1.0) _morphT = Math.Min(1.0, _morphT + dt / _morphDur);

                double mSx = 1.0, mSy = 1.0, mTuckY = 0.0, mTiltDeg = 0.0;
                double prevAlpha = 0.0, curAlpha = 1.0, puffAlpha = 0.0, puffExpand = 1.0;
                if (_morphT < 1.0 && _morphPrevPose != _morphCurPose)
                {
                    if (_morphT < 0.46)
                    {
                        double p = _morphT / 0.46;
                        double ease = EaseInOutCubic(p);
                        double sq = Math.Sin(p * Math.PI);
                        mSx = Lerp(1.0, 0.80, ease) + sq * 0.11;
                        mSy = Lerp(1.0, 0.75, ease) - sq * 0.13;
                        mTuckY = Math.Sin(p * Math.PI * 0.5) * 14.0;
                        mTiltDeg = Math.Sin(p * Math.PI) * 4.6;
                    }
                    else
                    {
                        double q = (_morphT - 0.46) / 0.54;
                        double spring = 1.0 - Math.Exp(-5.6 * q) * Math.Cos(q * Math.PI * 2.1);
                        mSx = Lerp(0.80, 1.0, spring);
                        mSy = Lerp(0.75, 1.0, spring);
                        mTuckY = Lerp(14.0, 0.0, EaseOutCubic(q));
                        mTiltDeg = -Math.Sin(q * Math.PI) * 3.0 * (1.0 - q);
                    }
                    prevAlpha = 1.0 - Smoothstep(0.40, 0.49, _morphT);
                    curAlpha = Smoothstep(0.45, 0.54, _morphT);
                    double puffIn = Smoothstep(0.18, 0.46, _morphT);
                    double puffOut = 1.0 - Smoothstep(0.48, 0.84, _morphT);
                    puffAlpha = Math.Min(puffIn, puffOut);
                    puffExpand = Lerp(0.72, 1.24, EaseOutCubic(Clamp((_morphT - 0.18) / 0.66, 0, 1)));
                }

                double actWeight = _morphT < 1.0 ? Smoothstep(0.44, 0.92, _morphT) : 1.0;
                actTiltDeg *= actWeight;
                actHop *= actWeight;
                actShakeX *= actWeight;
                actScX = Lerp(1.0, actScX, actWeight);
                actScY = Lerp(1.0, actScY, actWeight);

                bool isDocked = _state.DockEdge != "none";
                bool performingOnRig = _idleActName != "none" && targetPose == "rig";
                string rigMood = isDocked ? "good" : (performingOnRig ? (_idleActName == "happy_hop" ? "energetic" : "good") : mood);

                double sx = (1.0 + breath * breathAmp + stage1 * 0.09) * mSx * actScX;
                double sy = (1.0 - breath * breathAmp - stage1 * 0.11) * mSy * actScY;
                double bobY = (isDocked ? 0 : (rigMood == "energetic" ? -Math.Abs(Math.Sin(t * 3.1)) * 6.5 : (targetPose != "rig" ? 0 : Math.Sin(t * 2.0) * 2.0))) - actHop - rechargeHop + mTuckY * k;
                double tiltDeg = (isDocked ? 0 : (rigMood == "confused" ? 6.5 + Math.Sin(t * 1.4) * 1.8 : (targetPose != "rig" ? 0 : Math.Sin(t * 1.3) * 1.4))) + actTiltDeg + mTiltDeg;

                if (_state.DockEdge == "left") tiltDeg = Lerp(tiltDeg, 33.0, clingAmt);
                else if (_state.DockEdge == "right") tiltDeg = Lerp(tiltDeg, -33.0, clingAmt);
                else if (_state.DockEdge == "top") tiltDeg = Lerp(tiltDeg, 180.0, clingAmt);

                if (_state.DockEdge == "none")
                    dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(80, 0, 0, 0)), null, new Point(drawCx, drawCy + S * 0.43), S * (targetPose == "weak" || targetPose == "depleted" ? 0.43 : 0.33), S * 0.06);

                var petTransform = new TransformGroup();
                petTransform.Children.Add(new ScaleTransform(sx, sy));
                petTransform.Children.Add(new RotateTransform(tiltDeg));
                petTransform.Children.Add(new TranslateTransform(drawCx + actShakeX, drawCy + bobY));
                dc.PushTransform(petTransform);

                Action<BitmapSource, double, double, double, double, double, double, double> drawSprite = (img, ox, oy, rotDeg, px, py, scx, scy) =>
                {
                    if (img == null) return;
                    var tg = new TransformGroup();
                    tg.Children.Add(new TranslateTransform(-px * k, -py * k));
                    if (Math.Abs(scx - 1) > 0.001 || Math.Abs(scy - 1) > 0.001) tg.Children.Add(new ScaleTransform(scx, scy));
                    if (Math.Abs(rotDeg) > 0.01) tg.Children.Add(new RotateTransform(rotDeg));
                    tg.Children.Add(new TranslateTransform((px - 256 + ox) * k, (py - 256 + oy) * k));
                    dc.PushTransform(tg);
                    dc.DrawImage(img, new Rect(0, 0, 512 * k, 512 * k));
                    dc.Pop();
                };

                Action<string, double> drawPoseLayer = (poseKey, layerAlpha) =>
                {
                    if (layerAlpha <= 0.01) return;
                    dc.PushOpacity(layerAlpha);
                    if (poseKey != "rig")
                    {
                        if (poseKey == "tired" && _poseTiredBody != null && _poseTiredHandL != null && _poseTiredHandR != null)
                        {
                            drawSprite(_poseTiredBody, 0, 0, 0, 256, 468, 1, 1);
                            bool isShy = _idleActName == "shy_peek";
                            double fidget = Math.Sin(t * (isShy ? 4.8 : 2.3));
                            double lDeg = (isShy ? -8.0 : 0.0) + fidget * (isShy ? 4.6 : 4.2);
                            double rWaveDeg = _hoverWave * (12.6 + Math.Sin(t * 7.8) * 7.5);
                            double rDeg = (isShy ? 8.0 : 0.0) - fidget * (isShy ? 4.6 : 4.2) + rWaveDeg;
                            drawSprite(_poseTiredHandL, 0, Math.Sin(t * 2.3) * 2.5, lDeg, 164, 358, 1, 1);
                            drawSprite(_poseTiredHandR, 0, Math.Cos(t * 2.3) * 2.5 - _hoverWave * 5.0, rDeg, 356, 358, 1, 1);
                        }
                        else if (poseKey == "low" && _poseLowBody != null && _poseLowHandL != null && _poseLowHandR != null)
                        {
                            drawSprite(_poseLowBody, 0, 0, 0, 256, 468, 1, 1);
                            double swayL = Math.Sin(t * 2.1) * 10.5 + Math.Max(0, Math.Sin(t * 0.9)) * 4.5;
                            double swayR = -Math.Sin(t * 2.1 + 0.7) * 10.5;
                            double rWaveDeg = _hoverWave * (-36.5 + Math.Sin(t * 7.6) * 12.5);
                            drawSprite(_poseLowHandL, 0, 0, swayL, 176, 376, 1, 1);
                            drawSprite(_poseLowHandR, 0, -_hoverWave * 4.0, swayR + rWaveDeg, 342, 376, 1, 1);
                        }
                        else
                        {
                            BitmapSource pose = poseKey == "tired" ? _poseTired
                                : (poseKey == "low" ? _poseLow
                                : (poseKey == "weak" ? _poseWeak : _poseDepleted));
                            drawSprite(pose, 0, 0, 0, 256, 468, 1, 1);
                        }

                        if (_idleActName == "shy_peek" && poseKey == "tired")
                        {
                            var blush = new SolidColorBrush(Color.FromArgb(90, 244, 114, 182));
                            dc.DrawEllipse(blush, null, new Point(-78 * k, -6 * k), 20 * k, 11 * k);
                            dc.DrawEllipse(blush, null, new Point(78 * k, -6 * k), 20 * k, 11 * k);
                        }

                        if ((poseKey == "low" || poseKey == "weak") && _idleActName == "none")
                        {
                            Color dCol = poseKey == "weak" ? ColorFromHex("#FF7979") : ColorFromHex("#F8D778");
                            byte pa = (byte)(140 + 115 * Math.Sin(t * 4.2));
                            double dy = poseKey == "weak" ? 148 * k : 118 * k;
                            var dg = new RadialGradientBrush(Color.FromArgb(pa, dCol.R, dCol.G, dCol.B), Color.FromArgb(0, dCol.R, dCol.G, dCol.B));
                            dc.DrawEllipse(dg, null, new Point(0, dy), 20 * k, 20 * k);
                            dc.DrawEllipse(Brushes.White, null, new Point(0, dy), 3.8 * k, 3.8 * k);
                        }
                        else if (poseKey == "tired" && _idleActName == "none")
                        {
                            var dotBr = new SolidColorBrush(Color.FromArgb(205, 245, 245, 247));
                            for (int i = 0; i < 3; i++)
                            {
                                double dy = Math.Sin(t * 3 - i * 0.7) * 4 * k;
                                dc.DrawEllipse(dotBr, null, new Point((95 + i * 24) * k, (-215 + dy) * k), 5.5 * k, 5.5 * k);
                            }
                        }
                        dc.Pop();
                        return;
                    }

                    if (rechargeFlash > 0.01)
                    {
                        var rf = new RadialGradientBrush(Color.FromArgb((byte)(200 * rechargeFlash), _rechargeColor.R, _rechargeColor.G, _rechargeColor.B), Color.FromArgb(0, _rechargeColor.R, _rechargeColor.G, _rechargeColor.B));
                        dc.DrawEllipse(rf, null, new Point(0, 0), S * 0.65, S * 0.65);
                    }

                    double footDeg = (rigMood == "energetic" || _idleActName == "happy_hop") ? Math.Sin(t * 7.5) * 6.0 : 0;
                    drawSprite(_imgFootL, 0, 0, footDeg, 200, 470, 1, 1);
                    drawSprite(_imgFootR, 0, 0, -footDeg, 315, 470, 1, 1);
                    drawSprite(_imgBody, 0, 0, 0, 256, 256, 1, 1);

                    double furPuff = rigMood == "energetic" ? 1.04 : 1.0;
                    drawSprite(_imgFurBack, 0, 0, 0, 256, 220, furPuff, furPuff);

                    if (stage2 > 0.01)
                    {
                        double a2 = EaseOutCubic(stage2);
                        var neb = new RadialGradientBrush(Color.FromArgb((byte)(235 * a2), 210, 198, 254), Color.FromArgb(0, 49, 46, 129));
                        dc.DrawEllipse(neb, null, new Point(0, -106 * k), 125 * k, 120 * k);
                        foreach (var st in _microStars)
                        {
                            double tw = 0.4 + 0.6 * Math.Abs(Math.Sin(t * 3 + st[3]));
                            double mx = Math.Cos(st[0]) * st[1] * 64 * k;
                            double my = (-116 + Math.Sin(st[0]) * st[1] * 48) * k;
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(235 * tw * a2), 255, 255, 255)), null, new Point(mx, my), st[2] * k * 1.7, st[2] * k * 1.7);
                        }
                    }

                    drawSprite(_imgFurLower, 0, 0, 0, 256, 230, furPuff, furPuff);
                    double peelDeg = partEase * 28.5;
                    double peelSpread = partEase * 18;
                    double puff1 = 1 + stage1 * 0.06;
                    drawSprite(_imgFurTopL, -peelSpread, 0, -peelDeg, 168, 196, puff1, puff1);
                    drawSprite(_imgFurTopR, peelSpread, 0, peelDeg, 344, 196, puff1, puff1);

                    double baseHandAmp = rigMood == "energetic" ? 20.5 : 9.8;
                    double baseHandSpd = rigMood == "energetic" ? 5.2 : 2.4;
                    double lHRot = Math.Sin(t * baseHandSpd) * baseHandAmp + actHandL;
                    double rHRot = -Math.Sin(t * baseHandSpd + 0.5) * baseHandAmp + actHandR;
                    double lHY = actHandLY, rHY = actHandRY;

                    if (rigMood == "confused" && _idleActName == "none")
                    {
                        lHRot = 30.0 + Math.Sin(t * 2.6) * 5.8;
                        lHY = -10.0;
                    }
                    if (_hoverWave > 0.01 && stage2 < 0.05)
                    {
                        double waveDeg = -110.0 + Math.Sin(t * 9.2) * 19.5;
                        rHRot = Lerp(rHRot, waveDeg, _hoverWave);
                        rHY = Lerp(rHY, -20.0, _hoverWave);
                        lHRot = Lerp(lHRot, 12.5 + Math.Sin(t * 3.0) * 4.5, _hoverWave);
                    }
                    if (_pettingEnergy > 0.25 && stage2 < 0.05)
                    {
                        double pe = Clamp(_pettingEnergy, 0, 1);
                        lHRot = Lerp(lHRot, 45.0 + Math.Sin(t * 8.0) * 9.0, pe);
                        rHRot = Lerp(rHRot, -45.0 - Math.Sin(t * 8.0) * 9.0, pe);
                        lHY = Lerp(lHY, -14.0, pe);
                        rHY = Lerp(rHY, -14.0, pe);
                    }
                    if (stage2 > 0.1)
                    {
                        lHRot = Lerp(lHRot, 88, partEase); rHRot = Lerp(rHRot, -88, partEase);
                        lHY = -partEase * 46; rHY = -partEase * 46;
                    }
                    else if (clingAmt > 0.25)
                    {
                        lHRot = 66 * clingAmt; rHRot = -66 * clingAmt;
                        lHY = -28 * clingAmt; rHY = -28 * clingAmt;
                    }
                    drawSprite(_imgHandL, 0, lHY, lHRot, 166, 392, 1, 1);
                    drawSprite(_imgHandR, 0, rHY, rHRot, 348, 392, 1, 1);

                    double scSway = Math.Sin(t * 2.1 - 0.5) * 2.4 + actScarfDeg;
                    drawSprite(_imgScarf, 0, 0, scSway, 256, 370, 1, 1);

                    var ps = GetDict(_summary, "petState");
                    var secAlerts = ps != null && ps.ContainsKey("secondaryAlerts") ? ps["secondaryAlerts"] as ArrayList : null;
                    string scarfDotHex = null;
                    if (isDocked && (mood == "depleted" || mood == "weak")) scarfDotHex = "#FF7979";
                    else if (isDocked && (mood == "low" || mood == "tired")) scarfDotHex = "#F8D778";
                    else if (secAlerts != null && secAlerts.Count > 0) scarfDotHex = GetStr(secAlerts[0] as Dictionary<string, object>, "color", "#65E6B5");
                    if (!string.IsNullOrEmpty(scarfDotHex))
                    {
                        Color dCol = ColorFromHex(scarfDotHex);
                        byte pa = (byte)(140 + 115 * Math.Sin(t * 4.2));
                        var dg = new RadialGradientBrush(Color.FromArgb(pa, dCol.R, dCol.G, dCol.B), Color.FromArgb(0, dCol.R, dCol.G, dCol.B));
                        dc.DrawEllipse(dg, null, new Point(0, 128 * k), 20 * k, 20 * k);
                        dc.DrawEllipse(Brushes.White, null, new Point(0, 128 * k), 4 * k, 4 * k);
                    }

                    double eScale = 1 + stage1 * 0.14 + joltAlpha * 0.12;
                    double lEx = (199 - 256) * k, lEy = (230 - 256) * k, lRx = 52 * k * eScale, lRy = 57 * k * eScale;
                    double rEx = (314 - 256) * k, rEy = (233 - 256) * k, rRx = 53 * k * eScale, rRy = 54 * k * eScale;

                    double lookX = 0, lookY = 0;
                    if (_rechargeActive && _rechargeT < 0.75) { lookX = 4 * k; lookY = -18 * k; }
                    else if (stage1 > 0.1 || stage2 > 0.05) { lookX = 0; lookY = -20 * k * Math.Max(stage1, stage2); }
                    else if (hasActLook) { lookX = actLookX; lookY = actLookY; }
                    else
                    {
                        double dx = cursorLocalX - drawCx, dy = cursorLocalY - drawCy;
                        double dist = Math.Sqrt(dx * dx + dy * dy);
                        if (dist > 1)
                        {
                            double mag = Math.Min(1.0, dist / 280.0);
                            lookX = (dx / dist) * 16 * k * mag;
                            lookY = (dy / dist) * 15 * k * mag;
                        }
                    }

                    bool happySquint = _pettingEnergy > 0.35 || _idleActName == "happy_hop";
                    if (happySquint)
                    {
                        var pen = new Pen(BrushFromHex("#FBF9F1"), Math.Max(2.0, 7.2 * k)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                        DrawArcStroke(dc, pen, lEx - 26 * k, lEy + 8 * k, lEx, lEy - 18 * k, lEx + 26 * k, lEy + 8 * k);
                        DrawArcStroke(dc, pen, rEx - 26 * k, rEy + 8 * k, rEx, rEy - 18 * k, rEx + 26 * k, rEy + 8 * k);
                    }
                    else
                    {
                        DrawSingleEye(dc, lEx, lEy, lRx, lRy, lookX, lookY, k, rigMood, stage2, actLid, true);
                        DrawSingleEye(dc, rEx, rEy, rRx, rRy, lookX, lookY, k, rigMood, stage2, actLid, false);
                    }

                    double mouthY = (264 - 256) * k;
                    var mPen = new Pen(BrushFromHex("#FBF9F1"), Math.Max(1.5, 3.6 * k)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                    if (rechargeMouth || stage1 > 0.25 || actYawn)
                    {
                        if (actYawn) dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(230, 244, 152, 168)), null, new Point(0, mouthY + 6 * k), 13 * k, 17 * k);
                        else dc.DrawEllipse(null, mPen, new Point(0, mouthY + 4 * k), 9 * k, 12 * k);
                    }
                    else if (rigMood == "energetic" || happySquint)
                        DrawArcStroke(dc, mPen, -11 * k, mouthY + 4 * k, 0, mouthY + 16 * k, 11 * k, mouthY + 4 * k);
                    else
                        DrawArcStroke(dc, mPen, -11 * k, mouthY + 16 * k, 0, mouthY - 10 * k, 11 * k, mouthY + 16 * k);

                    if (stage2 < 0.15 && rigMood == "confused")
                    {
                        var ft = new FormattedText("?", System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                            new Typeface("Segoe UI"), Math.Max(14, 48 * k), BrushFromHex("#F8D778"), dpi);
                        ft.SetFontWeight(FontWeights.Bold);
                        dc.DrawText(ft, new Point(-ft.Width * 0.5, (-282 + Math.Sin(t * 2.8) * 6) * k));
                    }
                    dc.Pop();
                };

                if (_morphT < 1.0 && _morphPrevPose != _morphCurPose)
                {
                    if (prevAlpha > 0.01) drawPoseLayer(_morphPrevPose, prevAlpha);
                    if (curAlpha > 0.01) drawPoseLayer(_morphCurPose, curAlpha);
                    DrawFluffPuffCloud(dc, k, puffAlpha, puffExpand, t);
                }
                else
                {
                    drawPoseLayer(_morphCurPose, 1.0);
                }
                dc.Pop(); // end petTransform

                // Startled ! mark for doze_nod & dream bubble for sleep_bubble (all 6 moods!)
                if (joltAlpha > 0.05)
                {
                    var ft = new FormattedText("!", System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                        new Typeface("Segoe UI"), Math.Max(14, S * 0.16), new SolidColorBrush(Color.FromArgb((byte)(255 * joltAlpha), 248, 215, 120)), dpi);
                    ft.SetFontWeight(FontWeights.Bold);
                    dc.DrawText(ft, new Point(drawCx + S * 0.20, drawCy - S * 0.56));
                }

                if (sleepBubbleR > 0.5)
                {
                    double bx = drawCx + S * 0.16, by = drawCy + S * 0.02 - sleepBubbleR * 0.4;
                    dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(72, 196, 181, 253)), new Pen(new SolidColorBrush(Color.FromArgb(200, 221, 214, 254)), 1.3), new Point(bx, by), sleepBubbleR, sleepBubbleR);
                    dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(190, 255, 255, 255)), null, new Point(bx - sleepBubbleR * 0.3, by - sleepBubbleR * 0.3), Math.Max(1.5, sleepBubbleR * 0.22), Math.Max(1.5, sleepBubbleR * 0.22));
                }

                // Firefly from chase_firefly action!
                if (fireflyPt.HasValue && fireflyAlpha > 0.02)
                {
                    byte fa = (byte)(255 * fireflyAlpha);
                    var fg = new RadialGradientBrush(Color.FromArgb(fa, 254, 240, 138), Color.FromArgb(0, 101, 230, 181));
                    dc.DrawEllipse(fg, null, fireflyPt.Value, 14, 14);
                    DrawStar(dc, fireflyPt.Value.X, fireflyPt.Value.Y, 4.5, Colors.White, fa);
                }

                // Falling recharge star
                if (starPos.HasValue)
                    DrawStar(dc, starPos.Value.X, starPos.Value.Y, 11, _rechargeColor, 255);

                // Head-top Reset Notification Mini Speech Bubble!
                if (_resetBubbleActive && !_isOpen)
                {
                    double fadeIn = Clamp(_resetBubbleT / 0.28, 0, 1);
                    double fadeOut = _resetBubbleT > ResetBubbleMaxT - 0.6 ? Clamp((ResetBubbleMaxT - _resetBubbleT) / 0.6, 0, 1) : 1;
                    byte ba = (byte)(255 * fadeIn * fadeOut);
                    double bob = Math.Sin(t * 3.4) * 3.0;

                    var ft = new FormattedText(_resetBubbleText, System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                        new Typeface("Segoe UI"), 11.5, new SolidColorBrush(Color.FromArgb(ba, 245, 245, 247)), dpi);
                    ft.SetFontWeight(FontWeights.SemiBold);

                    double bw = ft.Width + 32;
                    double bh = 26;
                    double bx = Clamp(drawCx, bw * 0.5 + 6, _winW - bw * 0.5 - 6);
                    double by = _state.DockEdge == "top"
                        ? Math.Min(_winH - 22, drawCy + S * 0.58 + bob)
                        : Math.Max(18, drawCy - S * 0.62 + bob);

                    var bgBr = new SolidColorBrush(Color.FromArgb((byte)(236 * fadeIn * fadeOut), 24, 27, 40));
                    var bdPen = new Pen(new SolidColorBrush(Color.FromArgb((byte)(185 * fadeIn * fadeOut), _resetBubbleColor.R, _resetBubbleColor.G, _resetBubbleColor.B)), 1.2);
                    dc.DrawRoundedRectangle(bgBr, bdPen, new Rect(bx - bw * 0.5, by - bh * 0.5, bw, bh), 13, 13);

                    // Speech pointer triangle
                    var tail = new PathFigure { StartPoint = new Point(bx - 5, by + bh * 0.5 - 1) };
                    tail.Segments.Add(new LineSegment(new Point(bx, by + bh * 0.5 + 5), true));
                    tail.Segments.Add(new LineSegment(new Point(bx + 5, by + bh * 0.5 - 1), true));
                    tail.IsClosed = true;
                    dc.DrawGeometry(bgBr, null, new PathGeometry(new[] { tail }));

                    dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(ba, _resetBubbleColor.R, _resetBubbleColor.G, _resetBubbleColor.B)), null, new Point(bx - bw * 0.5 + 11, by), 3.3, 3.3);
                    dc.DrawText(ft, new Point(bx - bw * 0.5 + 19, by - ft.Height * 0.5));

                    _bubbleHit.Visibility = Visibility.Visible;
                    _bubbleHit.Width = bw;
                    _bubbleHit.Height = bh + 6;
                    Canvas.SetLeft(_bubbleHit, bx - bw * 0.5);
                    Canvas.SetTop(_bubbleHit, by - bh * 0.5);
                }
                else
                {
                    _bubbleHit.Visibility = Visibility.Collapsed;
                }

                // Foreground particles
                for (int i = _particles.Count - 1; i >= 0; i--)
                {
                    var p = _particles[i];
                    p.Life += dt;
                    if (p.Life >= p.MaxLife) { _particles.RemoveAt(i); continue; }
                    p.X += p.Vx * dt;
                    p.Y += p.Vy * dt;
                    p.Vx *= 0.985;
                    double frac = p.Life / p.MaxLife;
                    byte alpha = (byte)(255 * (frac < 0.18 ? frac / 0.18 : 1 - (frac - 0.18) / 0.82));

                    if (p.Kind == "star") DrawStar(dc, p.X, p.Y, p.Size, p.Color, alpha);
                    else if (p.Kind == "heart") DrawHeart(dc, p.X, p.Y, p.Size, p.Color, alpha);
                    else if (p.Kind == "zzz")
                    {
                        var ft = new FormattedText("Z", System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                            new Typeface("Segoe UI"), p.Size * 1.7, new SolidColorBrush(Color.FromArgb(alpha, p.Color.R, p.Color.G, p.Color.B)), dpi);
                        ft.SetFontWeight(FontWeights.Bold);
                        dc.DrawText(ft, new Point(p.X, p.Y));
                    }
                    else if (p.Kind == "sweat")
                        dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(alpha, p.Color.R, p.Color.G, p.Color.B)), null, new Point(p.X, p.Y), p.Size * 0.65, p.Size);
                    else if (p.Kind == "soul")
                    {
                        dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(alpha * 0.85), 232, 238, 255)), null, new Point(p.X, p.Y), p.Size * 0.75, p.Size * 0.95);
                        dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(alpha, 27, 30, 43)), null, new Point(p.X - p.Size * 0.22, p.Y - p.Size * 0.12), p.Size * 0.12, p.Size * 0.12);
                        dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(alpha, 27, 30, 43)), null, new Point(p.X + p.Size * 0.22, p.Y - p.Size * 0.12), p.Size * 0.12, p.Size * 0.12);
                    }
                }
            }
        }

        private void DrawSingleEye(DrawingContext dc, double ex, double ey, double rx, double ry, double lookX, double lookY, double k, string mood, double stage2, double actLid, bool isLeft)
        {
            double lid = Math.Max(actLid, _blinkProg > 0 ? Math.Sin(_blinkProg * Math.PI) : 0);
            if (mood == "tired") lid = Math.Max(lid, 0.38);
            if (mood == "weak") lid = Math.Max(lid, 0.56);
            if (mood == "depleted" && _peekTimer > 0) lid = Math.Max(lid, 0.52);
            if (lid >= 0.82)
            {
                var blinkPen = new Pen(BrushFromHex("#FBF9F1"), Math.Max(2.0, 6.2 * k)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                DrawArcStroke(dc, blinkPen, ex - rx * 0.52, ey + ry * 0.04, ex, ey + ry * 0.28, ex + rx * 0.52, ey + ry * 0.04);
                return;
            }

            var clip = new EllipseGeometry(new Point(ex, ey), rx, ry);
            dc.PushClip(clip);
            dc.DrawEllipse(BrushFromHex("#FBF9F1"), null, new Point(ex, ey), rx, ry);

            double pr = (mood == "energetic" ? 12.5 : (mood == "low" ? 13 : 11)) * k;
            dc.DrawEllipse(BrushFromHex("#0F0E14"), null, new Point(ex + lookX, ey + lookY), pr, pr);

            if (mood != "weak")
            {
                double hr = (mood == "energetic" || stage2 > 0.2 ? 4.4 : 3.2) * k;
                dc.DrawEllipse(Brushes.White, null, new Point(ex + lookX - pr * 0.34, ey + lookY - pr * 0.34), hr, hr);
            }

            if (lid > 0.01)
                dc.DrawRectangle(BrushFromHex("#0D0B10"), null, new Rect(ex - rx - 4, ey - ry - 4, rx * 2 + 8, (ry * 2 + 8) * lid));

            if (mood == "low")
            {
                var fig = new PathFigure { StartPoint = new Point(ex - rx - 4, ey - ry - 4) };
                fig.Segments.Add(new LineSegment(new Point(ex + rx + 4, ey - ry - 4), true));
                fig.Segments.Add(new LineSegment(new Point(isLeft ? ex - rx - 4 : ex + rx + 4, ey - ry * 0.18), true));
                fig.IsClosed = true;
                dc.DrawGeometry(BrushFromHex("#0D0B10"), null, new PathGeometry(new[] { fig }));
            }
            dc.Pop();
        }

        private static void DrawArcStroke(DrawingContext dc, Pen pen, double x1, double y1, double cx, double cy, double x2, double y2)
        {
            var fig = new PathFigure { StartPoint = new Point(x1, y1) };
            fig.Segments.Add(new QuadraticBezierSegment(new Point(cx, cy), new Point(x2, y2), true));
            dc.DrawGeometry(null, pen, new PathGeometry(new[] { fig }));
        }

        private static void DrawStar(DrawingContext dc, double x, double y, double r, Color col, byte alpha)
        {
            var fig = new PathFigure();
            for (int i = 0; i < 8; i++)
            {
                double rad = (i % 2 == 0) ? r : r * 0.32;
                double a = i * Math.PI / 4.0;
                var pt = new Point(x + Math.Cos(a) * rad, y + Math.Sin(a) * rad);
                if (i == 0) fig.StartPoint = pt;
                else fig.Segments.Add(new LineSegment(pt, true));
            }
            fig.IsClosed = true;
            dc.DrawGeometry(new SolidColorBrush(Color.FromArgb(alpha, col.R, col.G, col.B)), null, new PathGeometry(new[] { fig }));
        }

        private static void DrawHeart(DrawingContext dc, double x, double y, double s, Color col, byte alpha)
        {
            var fig = new PathFigure { StartPoint = new Point(x, y + s * 0.35) };
            fig.Segments.Add(new BezierSegment(new Point(x - s * 0.75, y - s * 0.25), new Point(x - s * 0.65, y - s * 0.95), new Point(x, y - s * 0.42), true));
            fig.Segments.Add(new BezierSegment(new Point(x + s * 0.65, y - s * 0.95), new Point(x + s * 0.75, y - s * 0.25), new Point(x, y + s * 0.35), true));
            fig.IsClosed = true;
            dc.DrawGeometry(new SolidColorBrush(Color.FromArgb(alpha, col.R, col.G, col.B)), null, new PathGeometry(new[] { fig }));
        }

        private void DockToEdge(string edge)
        {
            _state.DockEdge = edge;
            if (edge != "none") _idleActName = "none";
            Rect wa = GetCurrentMonitorWorkAreaDip();
            double S = _state.PetSize;
            if (edge == "none")
            {
                _state.AnchorX = Clamp(_state.AnchorX, wa.Left + S * 0.7, wa.Right - S * 0.7);
                _state.AnchorY = Clamp(_state.AnchorY, wa.Top + S * 0.7, wa.Bottom - S * 0.7);
            }
            ApplyWindowBoundsForState(_isOpen);
            SaveState();
        }

        private static void DrawFluffPuffCloud(DrawingContext dc, double k, double puffAlpha, double puffExpand, double t)
        {
            if (puffAlpha <= 0.01) return;
            double[,] lobes = new double[,]
            {
                { 0, 12, 126 }, { -78, 24, 82 }, { 78, 22, 84 },
                { -54, -54, 78 }, { 56, -52, 76 }, { 0, -74, 74 },
                { -42, 66, 66 }, { 44, 64, 66 }
            };
            byte a0 = (byte)(240 * puffAlpha);
            byte a1 = (byte)(184 * puffAlpha);
            for (int i = 0; i < lobes.GetLength(0); i++)
            {
                double jitter = Math.Sin(t * 9.0 + i * 1.7) * 5.0;
                double cx = (lobes[i, 0] * puffExpand + jitter) * k;
                double cy = (lobes[i, 1] * puffExpand) * k;
                double r = lobes[i, 2] * Lerp(0.84, 1.10, puffExpand) * k;
                var br = new RadialGradientBrush();
                br.GradientStops.Add(new GradientStop(Color.FromArgb(a0, 13, 11, 16), 0.15));
                br.GradientStops.Add(new GradientStop(Color.FromArgb(a1, 13, 11, 16), 0.62));
                br.GradientStops.Add(new GradientStop(Color.FromArgb(0, 13, 11, 16), 1.0));
                dc.DrawEllipse(br, null, new Point(cx, cy), r, r);
            }
        }

        private void CloseAppleMenu()
        {
            if (_appleMenu != null)
            {
                var m = _appleMenu;
                _appleMenu = null;
                try { m.Close(); } catch { }
            }
        }

        private void OnRightClickPet(object sender, MouseButtonEventArgs e)
        {
            e.Handled = true;
            CloseAppleMenu();

            NativeWin32.POINT cp;
            NativeWin32.GetCursorPos(out cp);
            double dpi = GetDpiScale();
            double sx = cp.X / dpi;
            double sy = cp.Y / dpi;
            Rect wa = GetCurrentMonitorWorkAreaDip();

            string mood = CurrentMood();
            var ps = GetDict(_summary, "petState");
            string statusBadge = _overrideMood == "live" && ps != null
                ? MoodLabelCn(mood) + (ps.ContainsKey("effectivePercent") && ps["effectivePercent"] != null ? " " + ps["effectivePercent"] + "%" : "")
                : "预览 · " + MoodLabelCn(mood);
            string focusCur = ps != null ? GetStr(ps, "focusProvider", "auto") : "auto";

            var win = new AppleMenuWindow(this, wa, sx, sy, statusBadge, focusCur);
            win.Closed += (s2, e2) => { if (_appleMenu == win) _appleMenu = null; };
            _appleMenu = win;
            win.Show();
            win.Activate();
        }

        private static string MoodLabelCn(string m)
        {
            if (m == "energetic") return "能量充沛";
            if (m == "good") return "状态良好";
            if (m == "tired") return "开始疲惫";
            if (m == "low") return "能量不足";
            if (m == "weak") return "极度虚弱";
            if (m == "depleted") return "能量耗尽";
            return "疑惑待同步";
        }

        internal bool IsGalaxyOpen { get { return _isOpen; } }
        internal PetSavedState SavedState { get { return _state; } }
        internal string OverrideMood { get { return _overrideMood; } }
        internal void MenuToggleOpen() { SetOpen(!_isOpen); }
        internal void MenuRefresh() { FetchSummaryAsync(); }
        internal void MenuToggleReveal() { _state.RevealFull = !_state.RevealFull; SaveState(); if (_isOpen) BuildGalaxyCards(); }
        internal void MenuDockEdge(string edge) { DockToEdge(edge); }
        internal void MenuPlayAction(string name) { if (_isOpen) SetOpen(false); StartIdleAction(name); }
        internal void MenuPreviewReset() { if (_isOpen) SetOpen(false); TriggerResetBubble("✦ Codex 5h 额度已重置", ColorFromHex("#65E6B5")); }
        internal void MenuRecharge() { TriggerRecharge(ColorFromHex("#65E6B5")); }
        internal void MenuSetSize(double sz) { _state.PetSize = sz; SaveState(); ApplyWindowBoundsForState(_isOpen); if (_isOpen) BuildGalaxyCards(); }
        internal void MenuSetOpacity(double opv) { _state.Opacity = opv; Opacity = opv; SaveState(); }
        internal void MenuSetFocus(string f) { SetFocusProviderAsync(f); }
        internal void MenuSetOverrideMood(string m) { _overrideMood = m; }
        internal void MenuToggleTopmost() { _state.Topmost = !_state.Topmost; Topmost = _state.Topmost; SaveState(); }
        internal void MenuToggleLowDisturb() { _state.LowDisturb = !_state.LowDisturb; SaveState(); }
        internal void MenuEnableClickThrough() { SetClickThrough(true); }
        internal void MenuOpenPetStudio() { OpenUrl(_serverUrl + "/pet.html"); }
        internal void MenuOpenConsole() { OpenUrl(_serverUrl + "/"); }
        internal void MenuExit() { ExitApp(); }

        private void SetClickThrough(bool enable)
        {
            _clickThrough = enable;
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return;
            int ex = NativeWin32.GetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE);
            if (enable) NativeWin32.SetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE, ex | NativeWin32.WS_EX_TRANSPARENT);
            else NativeWin32.SetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE, ex & ~NativeWin32.WS_EX_TRANSPARENT);
        }

        private void SetupTray()
        {
            Drawing.Icon ico = null;
            try
            {
                string p = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "assets", "tokenpet.ico");
                if (File.Exists(p)) ico = new Drawing.Icon(p);
            }
            catch { }
            _trayIcon = new Forms.NotifyIcon { Text = "墨团 Token Pet", Icon = ico ?? Drawing.SystemIcons.Application, Visible = true };
            _trayIcon.DoubleClick += (s, e) => Dispatcher.Invoke(() => { SetClickThrough(false); Show(); Activate(); });

            var menu = new Forms.ContextMenuStrip();
            menu.Items.Add("唤出墨团 / 解除鼠标穿透", null, (s, e) => Dispatcher.Invoke(() => { SetClickThrough(false); Show(); Activate(); }));
            menu.Items.Add("展开 / 收起脑内星系", null, (s, e) => Dispatcher.Invoke(() => SetOpen(!_isOpen)));
            menu.Items.Add("解除边缘扒屏", null, (s, e) => Dispatcher.Invoke(() => DockToEdge("none")));
            menu.Items.Add("立即刷新配额", null, (s, e) => Dispatcher.Invoke(() => FetchSummaryAsync()));
            menu.Items.Add("打开墨团预览室", null, (s, e) => OpenUrl(_serverUrl + "/pet.html"));
            menu.Items.Add("打开完整配额控制台", null, (s, e) => OpenUrl(_serverUrl + "/"));
            menu.Items.Add(new Forms.ToolStripSeparator());
            menu.Items.Add("退出墨团", null, (s, e) => Dispatcher.Invoke(() => ExitApp()));
            _trayIcon.ContextMenuStrip = menu;
        }

        private void FetchSummaryAsync()
        {
            Task.Run(() =>
            {
                try
                {
                    if (!ServerLauncher.IsHealthy(_serverUrl))
                    {
                        if (Interlocked.CompareExchange(ref _bootingServer, 1, 0) == 0)
                        {
                            try { ServerLauncher.EnsureServerRunning(_serverUrl); }
                            finally { Interlocked.Exchange(ref _bootingServer, 0); }
                        }
                    }
                    using (var wc = new WebClient { Encoding = Encoding.UTF8 })
                    {
                        string raw = wc.DownloadString(_serverUrl + "/api/summary?t=" + DateTime.UtcNow.Ticks);
                        var parsed = _json.Deserialize<Dictionary<string, object>>(raw);
                        Dispatcher.Invoke(() => OnSummaryReceived(parsed));
                    }
                }
                catch { }
            });
        }

        private void CheckWindowResetAlert(string providerLabel, Color col, string accId, string winKey, string winTitle, Dictionary<string, object> win)
        {
            if (win == null) return;
            string sk = accId + ":" + winKey;
            bool elapsed = win.ContainsKey("resetElapsed") && Convert.ToBoolean(win["resetElapsed"]);
            long? curSec = (win.ContainsKey("resetsInSec") && win["resetsInSec"] != null) ? (long?)Convert.ToInt64(win["resetsInSec"]) : null;
            bool reached = elapsed || (curSec.HasValue && curSec.Value <= 0);
            string dedup = sk + ":" + GetStr(win, "resetsAt", "now");

            if (_prevWindowSec.ContainsKey(sk) && _prevWindowSec[sk] > 0 && reached && !_notifiedResets.Contains(dedup))
            {
                _notifiedResets.Add(dedup);
                TriggerResetBubble(string.Format("✦ {0} {1}已重置", providerLabel, winTitle), col);
                TriggerRecharge(col);
            }
            if (curSec.HasValue) _prevWindowSec[sk] = curSec.Value;
        }

        private void OnSummaryReceived(Dictionary<string, object> parsed)
        {
            var ps = GetDict(parsed, "petState");
            var planets = ps != null && ps.ContainsKey("planets") ? ps["planets"] as ArrayList : null;
            if (planets != null)
            {
                foreach (var obj in planets)
                {
                    var p = obj as Dictionary<string, object>;
                    if (p == null) continue;
                    string key = GetStr(p, "provider", "");
                    string label = GetStr(p, "label", key);
                    Color col = ColorFromHex(GetStr(p, "color", "#65E6B5"));

                    if (p.ContainsKey("activeRemainingPercent") && p["activeRemainingPercent"] != null)
                    {
                        int cur = Convert.ToInt32(p["activeRemainingPercent"]);
                        if (_lastMinByProvider.ContainsKey(key) && cur - _lastMinByProvider[key] >= 15)
                        {
                            TriggerRecharge(col);
                            TriggerResetBubble(string.Format("✦ {0} 额度已回满", label), col);
                        }
                        _lastMinByProvider[key] = cur;
                    }

                    var accs = p.ContainsKey("accounts") ? p["accounts"] as ArrayList : null;
                    if (accs != null)
                    {
                        foreach (var ao in accs)
                        {
                            var acc = ao as Dictionary<string, object>;
                            if (acc == null) continue;
                            string aid = GetStr(acc, "id", "");
                            CheckWindowResetAlert(label, col, aid, "5h", "5h 额度", GetDict(acc, "window5h"));
                            CheckWindowResetAlert(label, col, aid, "7d", "7d 周额度", GetDict(acc, "windowWeekly"));
                            CheckWindowResetAlert(label, col, aid, "cl5h", "Claude 5h", GetDict(acc, "claude5h"));
                            CheckWindowResetAlert(label, col, aid, "cl7d", "Claude 7d", GetDict(acc, "claudeWeekly"));
                        }
                    }
                }
            }
            _summary = parsed;
            if (_isOpen) BuildGalaxyCards();
        }

        private void SetFocusProviderAsync(string focus)
        {
            _overrideMood = "live";
            Task.Run(() =>
            {
                try
                {
                    using (var wc = new WebClient { Encoding = Encoding.UTF8 })
                    {
                        wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                        wc.UploadString(_serverUrl + "/api/config?t=" + DateTime.UtcNow.Ticks, "PUT", "{\"pet\":{\"focusProvider\":\"" + focus + "\"}}");
                    }
                    FetchSummaryAsync();
                }
                catch { }
            });
        }

        private void SyncAgyAccountAsync(string id)
        {
            Task.Run(() =>
            {
                try
                {
                    using (var wc = new WebClient { Encoding = Encoding.UTF8 })
                    {
                        wc.UploadString(_serverUrl + "/api/accounts/" + Uri.EscapeDataString(id) + "/sync-cli?t=" + DateTime.UtcNow.Ticks, "POST", "");
                    }
                    FetchSummaryAsync();
                }
                catch { }
            });
        }

        private double GetDpiScale()
        {
            var src = PresentationSource.FromVisual(this);
            return (src != null && src.CompositionTarget != null) ? src.CompositionTarget.TransformToDevice.M11 : 1.0;
        }

        private static bool IsChildOf(DependencyObject child, DependencyObject parent)
        {
            var cur = child;
            while (cur != null)
            {
                if (cur == parent) return true;
                cur = VisualTreeHelper.GetParent(cur);
            }
            return false;
        }

        private static double Clamp(double v, double lo, double hi) { return v < lo ? lo : (v > hi ? hi : v); }
        private static double Lerp(double a, double b, double t) { return a + (b - a) * t; }
        private static double Smoothstep(double e0, double e1, double x) { double t = Clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }
        private static double EaseOutCubic(double t) { return 1 - Math.Pow(1 - t, 3); }
        private static double EaseInOutCubic(double t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.Pow(-2 * t + 2, 3) / 2; }
        private static double EaseOutBack(double t) { double c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.Pow(t - 1, 3) + c1 * Math.Pow(t - 1, 2); }
        private static Color ColorFromHex(string hex) { return (Color)ColorConverter.ConvertFromString(hex); }
        private static SolidColorBrush BrushFromHex(string hex) { return new SolidColorBrush(ColorFromHex(hex)); }
        private static Dictionary<string, object> GetDict(Dictionary<string, object> d, string k) { return (d != null && d.ContainsKey(k)) ? d[k] as Dictionary<string, object> : null; }
        private static string GetStr(Dictionary<string, object> d, string k, string def) { return (d != null && d.ContainsKey(k) && d[k] != null) ? Convert.ToString(d[k]) : def; }

        private static string FormatResetExplicit(string prefix, Dictionary<string, object> win, out bool isReady)
        {
            isReady = false;
            if (win == null) return prefix + "：待同步";
            if (win.ContainsKey("resetElapsed") && Convert.ToBoolean(win["resetElapsed"]))
            {
                isReady = true;
                return prefix + "：已重置";
            }
            if (!win.ContainsKey("resetsInSec") || win["resetsInSec"] == null) return prefix + "：未设置";
            long sec = Convert.ToInt64(win["resetsInSec"]);
            if (sec <= 0) { isReady = true; return prefix + "：即将重置"; }
            long d = sec / 86400, h = (sec % 86400) / 3600, m = (sec % 3600) / 60;
            if (d > 0) return string.Format("{0}：{1}天 {2}小时后", prefix, d, h);
            if (h > 0) return string.Format("{0}：{1}小时 {2}分后", prefix, h, m);
            return string.Format("{0}：{1}分钟后", prefix, Math.Max(1, m));
        }

        private void OpenUrl(string url) { try { Process.Start(url); } catch { } }
        private void ExitApp() { _forceExit = true; Close(); Application.Current.Shutdown(); }

        private PetSavedState LoadState()
        {
            try
            {
                if (File.Exists(_statePath))
                {
                    var s = _json.Deserialize<PetSavedState>(File.ReadAllText(_statePath, Encoding.UTF8));
                    if (s != null) return s;
                }
            }
            catch { }
            return new PetSavedState();
        }

        private void SaveState()
        {
            try
            {
                var dir = System.IO.Path.GetDirectoryName(_statePath);
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(_statePath, _json.Serialize(_state), Encoding.UTF8);
            }
            catch { }
        }
    }

    internal class AppleMenuWindow : Window
    {
        private readonly PetWindow _owner;
        private readonly Rect _workArea;
        private readonly double _anchorX;
        private readonly double _anchorY;
        private string _statusBadge;
        private string _focusCur;
        private bool _actionsExpanded;
        private bool _moodsExpanded;
        private readonly StackPanel _body = new StackPanel();
        private readonly ScaleTransform _popScale = new ScaleTransform(0.93, 0.93);
        private bool _closing;

        public AppleMenuWindow(PetWindow owner, Rect workArea, double sx, double sy, string statusBadge, string focusCur)
        {
            _owner = owner;
            _workArea = workArea;
            _anchorX = sx;
            _anchorY = sy;
            _statusBadge = statusBadge;
            _focusCur = focusCur;

            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            Topmost = true;
            Width = 304;
            SizeToContent = SizeToContent.Height;
            WindowStartupLocation = WindowStartupLocation.Manual;

            var card = new Border
            {
                Margin = new Thickness(16),
                Background = Br("#EB161924"),
                BorderBrush = Br("#2CFFFFFF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(18),
                Padding = new Thickness(13, 12, 13, 12),
                RenderTransformOrigin = new Point(0.5, 0.08),
                RenderTransform = _popScale,
                Opacity = 0,
                Effect = new DropShadowEffect
                {
                    Color = Colors.Black,
                    BlurRadius = 28,
                    ShadowDepth = 10,
                    Opacity = 0.56
                }
            };

            var outer = new StackPanel();
            // Subtle Apple specular top rim
            outer.Children.Add(new Border
            {
                Height = 1,
                Margin = new Thickness(10, -11, 10, 10),
                Background = new LinearGradientBrush(
                    Color.FromArgb(0, 255, 255, 255),
                    Color.FromArgb(0, 255, 255, 255),
                    0)
                {
                    GradientStops = new GradientStopCollection
                    {
                        new GradientStop(Color.FromArgb(0, 255, 255, 255), 0.0),
                        new GradientStop(Color.FromArgb(62, 255, 255, 255), 0.5),
                        new GradientStop(Color.FromArgb(0, 255, 255, 255), 1.0)
                    }
                }
            });
            outer.Children.Add(_body);
            card.Child = outer;
            Content = card;

            RebuildContent();

            SourceInitialized += (s, e) =>
            {
                var hwnd = new WindowInteropHelper(this).Handle;
                int ex = NativeWin32.GetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE);
                NativeWin32.SetWindowLong(hwnd, NativeWin32.GWL_EXSTYLE, ex | NativeWin32.WS_EX_TOOLWINDOW);
            };

            Loaded += (s, e) =>
            {
                ClampPosition();
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                var dur = TimeSpan.FromMilliseconds(185);
                card.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, dur) { EasingFunction = ease });
                _popScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.93, 1.0, dur) { EasingFunction = ease });
                _popScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.93, 1.0, dur) { EasingFunction = ease });
            };

            SizeChanged += (s, e) => ClampPosition();
            KeyDown += (s, e) => { if (e.Key == Key.Escape) SafeClose(); };
            Deactivated += (s, e) => SafeClose();
        }

        private void SafeClose()
        {
            if (_closing) return;
            _closing = true;
            try { Close(); } catch { }
        }

        private void ClampPosition()
        {
            double w = ActualWidth > 1 ? ActualWidth : 304;
            double h = ActualHeight > 1 ? ActualHeight : 420;
            double x = _anchorX - 8;
            double y = _anchorY - 8;
            if (x + w > _workArea.Right - 4) x = _anchorX - w + 12;
            if (y + h > _workArea.Bottom - 4) y = _workArea.Bottom - h - 4;
            Left = Math.Max(_workArea.Left + 4, Math.Min(x, _workArea.Right - w - 4));
            Top = Math.Max(_workArea.Top + 4, Math.Min(y, _workArea.Bottom - h - 4));
        }

        private void RebuildContent()
        {
            _body.Children.Clear();
            var st = _owner.SavedState;

            // Header
            var head = new DockPanel { LastChildFill = false, Margin = new Thickness(1, 0, 1, 10) };
            var leftBrand = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            leftBrand.Children.Add(new Ellipse
            {
                Width = 8.5,
                Height = 8.5,
                Margin = new Thickness(0, 0, 7, 0),
                Fill = new LinearGradientBrush((Color)ColorConverter.ConvertFromString("#65E6B5"), (Color)ColorConverter.ConvertFromString("#A78BFA"), 45)
            });
            leftBrand.Children.Add(new TextBlock
            {
                Text = "墨团 Token Pet",
                FontFamily = new FontFamily("Segoe UI Variable Text, Microsoft YaHei UI, Segoe UI"),
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                Foreground = Br("#F5F5F7")
            });
            DockPanel.SetDock(leftBrand, Dock.Left);
            head.Children.Add(leftBrand);

            var pill = new Border
            {
                Background = Br("#16FFFFFF"),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(8, 2, 8, 2),
                VerticalAlignment = VerticalAlignment.Center
            };
            pill.Child = new TextBlock
            {
                Text = _statusBadge,
                FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI"),
                FontSize = 10.5,
                Foreground = Br("#CBD5E1"),
                MaxWidth = 112,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            DockPanel.SetDock(pill, Dock.Right);
            head.Children.Add(pill);
            _body.Children.Add(head);

            // 2x2 Apple Control Center Glass Tiles
            var tileGrid = new System.Windows.Controls.Primitives.UniformGrid { Columns = 2, Margin = new Thickness(0, 0, 0, 2) };
            tileGrid.Children.Add(MakeGlassTile(_owner.IsGalaxyOpen ? "✦ 收起星系" : "✦ 脑内星系", _owner.IsGalaxyOpen, () => { _owner.MenuToggleOpen(); SafeClose(); }, new Thickness(0, 0, 4, 6)));
            tileGrid.Children.Add(MakeGlassTile("↻ 刷新配额", false, () => { _owner.MenuRefresh(); SafeClose(); }, new Thickness(4, 0, 0, 6)));
            tileGrid.Children.Add(MakeGlassTile("🎲 随机动作", false, () => { _owner.MenuPlayAction(null); SafeClose(); }, new Thickness(0, 0, 4, 0)));
            tileGrid.Children.Add(MakeGlassTile(st.RevealFull ? "👁 隐藏邮箱" : "🙈 完整邮箱", st.RevealFull, () => { _owner.MenuToggleReveal(); RebuildContent(); }, new Thickness(4, 0, 0, 0)));
            _body.Children.Add(tileGrid);

            // Segmented Controls
            AddDivider();
            AddSectionLabel("边缘扒屏");
            _body.Children.Add(MakeSegmented(new[]
            {
                Tuple.Create("自由", "none"),
                Tuple.Create("左", "left"),
                Tuple.Create("右", "right"),
                Tuple.Create("顶", "top")
            }, st.DockEdge, v => { _owner.MenuDockEdge(v); RebuildContent(); }));

            AddSectionLabel("萌宠大小", 8);
            _body.Children.Add(MakeSegmented(new[]
            {
                Tuple.Create("96", "96"),
                Tuple.Create("128", "128"),
                Tuple.Create("160", "160"),
                Tuple.Create("192", "192")
            }, ((int)Math.Round(st.PetSize)).ToString(), v => { _owner.MenuSetSize(double.Parse(v)); RebuildContent(); }));

            AddSectionLabel("透明度", 8);
            _body.Children.Add(MakeSegmented(new[]
            {
                Tuple.Create("100%", "100"),
                Tuple.Create("90%", "90"),
                Tuple.Create("78%", "78"),
                Tuple.Create("65%", "65")
            }, ((int)Math.Round(st.Opacity * 100)).ToString(), v => { _owner.MenuSetOpacity(double.Parse(v) / 100.0); RebuildContent(); }));

            AddSectionLabel("重点关注平台", 8);
            _body.Children.Add(MakeSegmented(new[]
            {
                Tuple.Create("自动", "auto"),
                Tuple.Create("Codex", "codex"),
                Tuple.Create("Agy", "antigravity"),
                Tuple.Create("最低", "lowest")
            }, _focusCur, v => { _focusCur = v; _owner.MenuSetFocus(v); RebuildContent(); }));

            // Inline Apple Disclosure Accordions (mutually exclusive & balanced 2-col 12 pills!)
            AddDivider();
            _body.Children.Add(MakeDisclosureHeader("趣味动作与提醒（10）", _actionsExpanded, () => { _actionsExpanded = !_actionsExpanded; if (_actionsExpanded) _moodsExpanded = false; RebuildContent(); }));
            if (_actionsExpanded)
            {
                var ag = new System.Windows.Controls.Primitives.UniformGrid { Columns = 3, Margin = new Thickness(0, 4, 0, 4) };
                var acts = new[]
                {
                    Tuple.Create("挥手招呼", "wave_hello"),
                    Tuple.Create("左右张望", "curious_look"),
                    Tuple.Create("抖抖毛发", "fluff_shake"),
                    Tuple.Create("原地小跳", "happy_hop"),
                    Tuple.Create("伸腰哈欠", "stretch_yawn"),
                    Tuple.Create("整理围巾", "adjust_scarf"),
                    Tuple.Create("追逐萤火", "chase_firefly"),
                    Tuple.Create("打盹惊醒", "doze_nod"),
                    Tuple.Create("害羞偷瞄", "shy_peek"),
                    Tuple.Create("梦境泡泡", "sleep_bubble")
                };
                foreach (var a in acts)
                {
                    var key = a.Item2;
                    ag.Children.Add(MakeMiniPill(a.Item1, false, () => { _owner.MenuPlayAction(key); SafeClose(); }, HorizontalAlignment.Center));
                }
                ag.Children.Add(MakeMiniPill("🔔 重置", false, () => { _owner.MenuPreviewReset(); SafeClose(); }, HorizontalAlignment.Center));
                ag.Children.Add(MakeMiniPill("✦ 吞星", false, () => { _owner.MenuRecharge(); SafeClose(); }, HorizontalAlignment.Center));
                _body.Children.Add(ag);
            }

            _body.Children.Add(MakeDisclosureHeader("状态情绪预览", _moodsExpanded, () => { _moodsExpanded = !_moodsExpanded; if (_moodsExpanded) _actionsExpanded = false; RebuildContent(); }));
            if (_moodsExpanded)
            {
                var mg = new System.Windows.Controls.Primitives.UniformGrid { Columns = 2, Margin = new Thickness(0, 4, 0, 4) };
                var moods = new[]
                {
                    Tuple.Create("实时数据", "live"),
                    Tuple.Create("100% 充沛", "energetic"),
                    Tuple.Create("65% 良好", "good"),
                    Tuple.Create("40% 疲惫", "tired"),
                    Tuple.Create("20% 不足", "low"),
                    Tuple.Create("5% 虚弱", "weak"),
                    Tuple.Create("0% 耗尽", "depleted"),
                    Tuple.Create("疑惑状态", "confused")
                };
                foreach (var m in moods)
                {
                    var key = m.Item2;
                    mg.Children.Add(MakeMiniPill(m.Item1, _owner.OverrideMood == key, () => { _owner.MenuSetOverrideMood(key); RebuildContent(); }, HorizontalAlignment.Center));
                }
                _body.Children.Add(mg);
            }

            // Apple Toggle Switches
            AddDivider();
            _body.Children.Add(MakeAppleToggleRow("桌面置顶", st.Topmost, () => { _owner.MenuToggleTopmost(); RebuildContent(); }));
            _body.Children.Add(MakeAppleToggleRow("低打扰模式", st.LowDisturb, () => { _owner.MenuToggleLowDisturb(); RebuildContent(); }));
            _body.Children.Add(MakeSubtleRow("开启鼠标穿透（托盘恢复）", () => { _owner.MenuEnableClickThrough(); SafeClose(); }));

            // Footer
            AddDivider();
            var foot = new Grid { Margin = new Thickness(0, 2, 0, 0) };
            foot.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            foot.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            foot.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.75, GridUnitType.Star) });

            var b1 = MakeFooterPill("预览室", false, () => { _owner.MenuOpenPetStudio(); SafeClose(); }, new Thickness(0, 0, 4, 0));
            var b2 = MakeFooterPill("控制台", false, () => { _owner.MenuOpenConsole(); SafeClose(); }, new Thickness(2, 0, 4, 0));
            var b3 = MakeFooterPill("退出", true, () => { SafeClose(); _owner.MenuExit(); }, new Thickness(2, 0, 0, 0));
            Grid.SetColumn(b1, 0); Grid.SetColumn(b2, 1); Grid.SetColumn(b3, 2);
            foot.Children.Add(b1); foot.Children.Add(b2); foot.Children.Add(b3);
            _body.Children.Add(foot);
        }

        private void AddDivider()
        {
            _body.Children.Add(new Border { Height = 1, Background = Br("#16FFFFFF"), Margin = new Thickness(0, 9, 0, 8) });
        }

        private void AddSectionLabel(string text, double topMargin = 0)
        {
            _body.Children.Add(new TextBlock
            {
                Text = text,
                FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI"),
                FontSize = 10.5,
                Foreground = Br("#9AA1B5"),
                Margin = new Thickness(2, topMargin, 0, 5)
            });
        }

        private Button MakeGlassTile(string label, bool active, Action onClick, Thickness margin)
        {
            var btn = CreateCleanButton(label, 12, FontWeights.Medium,
                active ? "#42A78BFA" : "#12FFFFFF",
                active ? "#54A78BFA" : "#22FFFFFF",
                active ? "#88A78BFA" : "#18FFFFFF",
                "#F5F5F7", 11, new Thickness(10, 8, 10, 8), HorizontalAlignment.Left);
            btn.Margin = margin;
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private Border MakeSegmented(Tuple<string, string>[] items, string currentVal, Action<string> onSelect)
        {
            var track = new Border
            {
                Background = Br("#4A000000"),
                BorderBrush = Br("#12FFFFFF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(3)
            };
            var grid = new System.Windows.Controls.Primitives.UniformGrid { Columns = items.Length };
            foreach (var it in items)
            {
                bool active = string.Equals(it.Item2, currentVal, StringComparison.OrdinalIgnoreCase);
                var val = it.Item2;
                var b = CreateCleanButton(it.Item1, 11.2, active ? FontWeights.SemiBold : FontWeights.Normal,
                    active ? "#2BFFFFFF" : "#00FFFFFF",
                    active ? "#34FFFFFF" : "#16FFFFFF",
                    "#00FFFFFF",
                    active ? "#FFFFFF" : "#A4A9BA",
                    7, new Thickness(2, 4, 2, 4), HorizontalAlignment.Center);
                b.Click += (s, e) => onSelect(val);
                grid.Children.Add(b);
            }
            track.Child = grid;
            return track;
        }

        private Button MakeDisclosureHeader(string label, bool expanded, Action onClick)
        {
            var dp = new DockPanel { LastChildFill = false };
            var lt = new TextBlock
            {
                Text = label,
                FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI"),
                FontSize = 11.8,
                Foreground = Br("#E2E8F0"),
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(lt, Dock.Left);
            var arrow = new TextBlock
            {
                Text = expanded ? "▾" : "▸",
                FontSize = 11.5,
                Foreground = Br("#9AA1B5"),
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(arrow, Dock.Right);
            dp.Children.Add(lt);
            dp.Children.Add(arrow);

            var btn = CreateCleanContentButton(dp, "#00FFFFFF", "#16FFFFFF", "#00FFFFFF", 9, new Thickness(6, 5, 6, 5));
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private Button MakeMiniPill(string label, bool active, Action onClick, HorizontalAlignment align = HorizontalAlignment.Left)
        {
            var btn = CreateCleanButton(label, 11.0, active ? FontWeights.SemiBold : FontWeights.Normal,
                active ? "#44A78BFA" : "#10FFFFFF",
                active ? "#55A78BFA" : "#22FFFFFF",
                active ? "#88A78BFA" : "#14FFFFFF",
                active ? "#FFFFFF" : "#DCE1EE",
                8, new Thickness(5, 5, 5, 5), align);
            btn.Margin = new Thickness(2);
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private Button MakeAppleToggleRow(string label, bool isOn, Action onToggle)
        {
            var dp = new DockPanel { LastChildFill = false };
            var txt = new TextBlock
            {
                Text = label,
                FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI"),
                FontSize = 12,
                Foreground = Br("#E2E8F0"),
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(txt, Dock.Left);
            dp.Children.Add(txt);

            var capsule = new Border
            {
                Width = 34,
                Height = 19,
                CornerRadius = new CornerRadius(9.5),
                Background = Br(isOn ? "#FF65E6B5" : "#2AFFFFFF"),
                Padding = new Thickness(2),
                VerticalAlignment = VerticalAlignment.Center
            };
            var knob = new Border
            {
                Width = 15,
                Height = 15,
                CornerRadius = new CornerRadius(7.5),
                Background = Brushes.White,
                HorizontalAlignment = isOn ? HorizontalAlignment.Right : HorizontalAlignment.Left
            };
            capsule.Child = knob;
            DockPanel.SetDock(capsule, Dock.Right);
            dp.Children.Add(capsule);

            var btn = CreateCleanContentButton(dp, "#00FFFFFF", "#14FFFFFF", "#00FFFFFF", 9, new Thickness(6, 5, 6, 5));
            btn.Click += (s, e) => onToggle();
            return btn;
        }

        private Button MakeSubtleRow(string label, Action onClick)
        {
            var btn = CreateCleanButton(label, 11.5, FontWeights.Normal,
                "#00FFFFFF", "#14FFFFFF", "#00FFFFFF", "#A4A9BA",
                9, new Thickness(6, 5, 6, 5), HorizontalAlignment.Left);
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private Button MakeFooterPill(string label, bool danger, Action onClick, Thickness margin)
        {
            var btn = CreateCleanButton(label, 11.5, FontWeights.Medium,
                danger ? "#24FF7979" : "#12FFFFFF",
                danger ? "#3EFF7979" : "#22FFFFFF",
                danger ? "#48FF7979" : "#16FFFFFF",
                danger ? "#FCA5A5" : "#E2E8F0",
                9, new Thickness(4, 6, 4, 6), HorizontalAlignment.Center);
            btn.Margin = margin;
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private static Button CreateCleanButton(string text, double fontSize, FontWeight weight, string bgHex, string hoverHex, string borderHex, string fgHex, double radius, Thickness pad, HorizontalAlignment align)
        {
            var tb = new TextBlock
            {
                Text = text,
                FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI"),
                FontSize = fontSize,
                FontWeight = weight,
                Foreground = Br(fgHex),
                HorizontalAlignment = align,
                VerticalAlignment = VerticalAlignment.Center
            };
            return CreateCleanContentButton(tb, bgHex, hoverHex, borderHex, radius, pad);
        }

        private static Button CreateCleanContentButton(UIElement content, string bgHex, string hoverHex, string borderHex, double radius, Thickness pad)
        {
            var btn = new Button
            {
                Content = content,
                Background = Br(bgHex),
                BorderBrush = Br(borderHex),
                BorderThickness = new Thickness(1),
                Padding = pad,
                Cursor = Cursors.Hand,
                FocusVisualStyle = null,
                HorizontalContentAlignment = HorizontalAlignment.Stretch
            };

            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "bd";
            bd.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            bd.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            bd.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
            bd.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));

            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, new TemplateBindingExtension(Button.HorizontalContentAlignmentProperty));
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;

            var hov = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hov.Setters.Add(new Setter(Border.BackgroundProperty, Br(hoverHex), "bd"));
            tpl.Triggers.Add(hov);

            btn.Template = tpl;
            return btn;
        }

        private static SolidColorBrush Br(string hex)
        {
            return new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        }
    }

    internal class VisualHost : FrameworkElement
    {
        private readonly Visual _visual;
        public VisualHost(Visual v) { _visual = v; AddVisualChild(v); AddLogicalChild(v); }
        protected override int VisualChildrenCount { get { return 1; } }
        protected override Visual GetVisualChild(int index) { return _visual; }
    }

    public static class Program
    {
        [STAThread]
        public static void Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string serverUrl = args.Length > 0 && !string.IsNullOrWhiteSpace(args[0]) ? args[0] : "http://127.0.0.1:18421";
            string statePath = System.IO.Path.Combine(baseDir, "data", "pet-state.json");
            string assetsDir = System.IO.Path.Combine(baseDir, "assets", "pet");

            ServerLauncher.EnsureServerRunning(serverUrl);

            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\MoTuanTokenPetSingleInstance", out createdNew))
            {
                var wakeEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\MoTuanTokenPetWake");
                if (!createdNew) { wakeEvent.Set(); return; }
                var app = new Application();
                app.Run(new PetWindow(serverUrl, statePath, assetsDir, wakeEvent));
            }
        }
    }
}
