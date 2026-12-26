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
        public bool FollowApp { get; set; }
        public bool LowDisturb { get; set; }
        public bool RevealFull { get; set; }
        public string DockEdge { get; set; } // "none" | "left" | "right" | "top"
        public string Skin { get; set; } // "orange" | "obsidian"

        public PetSavedState()
        {
            PetSize = 128;
            Opacity = 1.0;
            Topmost = true;
            FollowApp = true; LowDisturb = false;
            RevealFull = false;
            DockEdge = "none";
            Skin = "orange";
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

    public partial class PetWindow : Window
    {
        private readonly string _serverUrl;
        private readonly string _statePath;
        private readonly string _assetsDir;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly Random _rng = new Random();
        private PetSavedState _state;

        // Dual Pixar 3D silk-fur skin packs ("orange" & "obsidian")
        private readonly Dictionary<string, Dictionary<string, BitmapSource>> _skins = new Dictionary<string, Dictionary<string, BitmapSource>>();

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
        private readonly Canvas _solarHitHost = new Canvas { Background = null };
        private readonly Dictionary<string, Ellipse> _solarHitEls = new Dictionary<string, Ellipse>();
        private readonly Canvas _cardsHost = new Canvas { Background = null };

        // Solar System Orbit state
        private double _orbitAngle = 0.35;
        private double _orbitSpeedScale = 1.0;
        private double _orbitDashPhase = 0.0;
        private string _hoverSolarId;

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
        private string _morphCurPose = "good";
        private string _morphPrevPose = "good";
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

        // Blink / sleep / recharge / live gaze / saccades
        private double _blinkProg;
        private double _nextBlinkSec = 2.6;
        private bool _doubleBlinkQueued;
        private double _eyeLookX;
        private double _eyeLookY;
        private double _saccadeX;
        private double _saccadeY;
        private double _nextSaccadeSec = 1.4;
        private string _morphKind = "spin";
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
            if (_state.Skin != "orange" && _state.Skin != "obsidian") _state.Skin = "orange";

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
            _scene.Children.Add(_solarHitHost);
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
            var follow = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
            follow.Tick += (s, e) => FollowForeground();
            follow.Start();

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

        private BitmapSource LoadPng(string relPath)
        {
            string full = System.IO.Path.Combine(_assetsDir, relPath);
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
            string[] skinNames = { "orange", "obsidian" };
            var map = new Dictionary<string, string>
            {
                { "energetic", "pose-energetic.png" },
                { "good", "pose-good.png" },
                { "reading", "pose-read.png" },
                { "tired", "pose-tired.png" },
                { "low", "pose-low.png" },
                { "weak", "pose-weak.png" },
                { "depleted", "pose-depleted.png" },
                { "handLeft", "hand-left.png" },
                { "handRight", "hand-right.png" },
                { "footLeft", "foot-left.png" },
                { "footRight", "foot-right.png" },
                { "energeticHandL", "energetic-hand-l.png" },
                { "energeticHandR", "energetic-hand-r.png" },
                { "energeticFootL", "energetic-foot-l.png" },
                { "energeticFootR", "energetic-foot-r.png" },
                { "lowFootL", "low-foot-l.png" },
                { "lowFootR", "low-foot-r.png" },
                { "brainLower", "brain-lower.png" },
                { "brainTopLeft", "brain-top-left.png" },
                { "brainTopRight", "brain-top-right.png" }
            };
            foreach (string sk in skinNames)
            {
                var dict = new Dictionary<string, BitmapSource>();
                foreach (var kv in map)
                    dict[kv.Key] = LoadPng(System.IO.Path.Combine("skins", sk, kv.Value));
                _skins[sk] = dict;
            }
        }

        private BitmapSource GetSkinSprite(string key)
        {
            string sk = (_state.Skin == "obsidian") ? "obsidian" : "orange";
            Dictionary<string, BitmapSource> dict;
            if (_skins.TryGetValue(sk, out dict))
            {
                BitmapSource bmp;
                if (dict.TryGetValue(key, out bmp) && bmp != null) return bmp;
                if (dict.TryGetValue("good", out bmp)) return bmp;
            }
            return null;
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
                _winW = Math.Min(wa.Width - 12, Math.Max(920, S + 760));
                _winH = Math.Min(wa.Height - 12, Math.Max(560, S + 410));
                double minTopY = Math.Max(268, S * 1.65);
                double minBotMargin = Math.Max(92, S * 0.62);

                _petCenterX = _winW * 0.5;
                _petCenterY = Math.Min(_winH - minBotMargin, Math.Max(minTopY, _winH * 0.72));
            }

            Width = _winW;
            Height = _winH;
            _scene.Width = _winW;
            _scene.Height = _winH;
            _visualHost.Width = _winW;
            _visualHost.Height = _winH;
            _solarHitHost.Width = _winW;
            _solarHitHost.Height = _winH;
            _cardsHost.Width = _winW;
            _cardsHost.Height = _winH;

            double newLeft = _state.AnchorX - _petCenterX;
            double newTop = _state.AnchorY - _petCenterY;
            if (expanded)
            {
                double minTopY = Math.Max(268, S * 1.65);
                double minBotMargin = Math.Max(92, S * 0.62);
                double minSideX = Math.Min(_winW * 0.5, 340);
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

        private string CurrentFocusMode()
        {
            var ps = GetDict(_summary, "petState");
            return GetStr(ps, "focusMode", "auto");
        }

        private string CurrentFocusTarget()
        {
            var ps = GetDict(_summary, "petState");
            string t = GetStr(ps, "focusTarget", "");
            if (!string.IsNullOrEmpty(t)) return t;
            var pet = GetDict(_summary, "pet");
            string fp = GetStr(pet, "focusProvider", "auto");
            return fp == "lowest" ? "all" : fp;
        }

        private List<Dictionary<string, object>> VisibleGalaxyPlanets()
        {
            var list = new List<Dictionary<string, object>>();
            var planets = CurrentPlanets();
            if (planets == null) return list;

            string fMode = CurrentFocusMode();
            string fTarget = CurrentFocusTarget();
            if (fMode == "planet")
            {
                foreach (var obj in planets)
                {
                    var d = obj as Dictionary<string, object>;
                    if (d == null) continue;
                    string pid = GetStr(d, "id", GetStr(d, "provider", ""));
                    if (pid == fTarget) { list.Add(d); return list; }
                }
            }
            foreach (var obj in planets)
            {
                var d = obj as Dictionary<string, object>;
                if (d != null) list.Add(d);
            }
            return list;
        }

        private void ClearSolarHitTargets()
        {
            if (_solarHitHost.Children.Count > 0) _solarHitHost.Children.Clear();
            if (_solarHitEls.Count > 0) _solarHitEls.Clear();
            _hoverSolarId = null;
        }

        private void EnsureSolarHitTarget(string key, double cx, double cy, double radius)
        {
            Ellipse el;
            if (!_solarHitEls.TryGetValue(key, out el))
            {
                el = new Ellipse
                {
                    Fill = new SolidColorBrush(Color.FromArgb(2, 0, 0, 0)),
                    Cursor = Cursors.Hand,
                    IsHitTestVisible = true
                };
                string capturedKey = key;
                el.MouseEnter += (s, e) => { _hoverSolarId = capturedKey; };
                el.MouseLeave += (s, e) => { if (_hoverSolarId == capturedKey) _hoverSolarId = null; };
                el.MouseLeftButtonDown += (s, e) =>
                {
                    e.Handled = true;
                    SetFocusProviderAsync(capturedKey == "sun" ? "all" : capturedKey);
                };
                _solarHitEls[key] = el;
                _solarHitHost.Children.Add(el);
            }
            double d = Math.Max(20, radius * 2.0);
            el.Width = d;
            el.Height = d;
            Canvas.SetLeft(el, cx - d * 0.5);
            Canvas.SetTop(el, cy - d * 0.5);
            el.Visibility = Visibility.Visible;
        }

        private string DesiredPoseKey(string mood, double stage2)
        {
            if (_state.DockEdge != "none") return "good";
            if (stage2 >= 0.06) return "brain";
            if (_rechargeActive) return "energetic";
            if (_idleActName != "none")
            {
                if (_idleActName == "read_book" && _state.Skin != "obsidian") return "reading";
                if (_idleActName == "shy_peek") return "good";
                if (_idleActName == "sleep_bubble") return "depleted";
                return "good";
            }
            if ((_clock.Elapsed.TotalSeconds-_demo<7 && !_isOpen) || (mood == "energetic" && _overrideMood == "live")) return "good";
            if (mood == "reading" || mood == "energetic" || mood == "tired" || mood == "low" || mood == "weak" || mood == "depleted") return mood;
            return "good";
        }

        private readonly Queue<string> _sequence = new Queue<string>();
        private string _lastAction = "";
        private double _pauseUntil;
        private readonly Follow _book = new Follow(), _roll = new Follow(), _lift = new Follow(), _side = new Follow();
        private readonly Follow _width = new Follow { X=1 }, _height = new Follow { X=1 }, _lid = new Follow();
        private readonly Follow _leftArm = new Follow(), _rightArm = new Follow(), _leftY = new Follow(), _rightY = new Follow();
        private readonly Follow _leftFoot = new Follow(), _rightFoot = new Follow(), _footY1 = new Follow(), _footY2 = new Follow();
        // 只取书本，捧书和挥手使用同一对手臂。
        private readonly Geometry _bookClip = Geometry.Parse("M191,345 L197,342 201,334 Q234,327 254,352 Q268,332 305,333 L312,342 317,343 308,415 255,434 201,416 Z");
        private void StartIdleAction(string forcedName)
        {
            string mood = CurrentMood();
            if (_isOpen || _dragging || _rechargeActive || _state.DockEdge != "none") return;

            string[] pool;
            if (!string.IsNullOrEmpty(forcedName)) pool = new[] { forcedName };
            else if (mood == "depleted")
                pool = new[] { "sleep_bubble" };
            else if (mood == "weak")
                return;
            else if (mood == "tired")
                pool = new[] { "stretch_yawn", "doze_nod" };
            else if (mood == "low")
                pool = new[] { "shy_peek", "adjust_scarf", "curious_look" };
            else if (mood == "energetic" || mood == "good" || mood == "reading")
                pool = new[] { "read_book", "wave_hello", "curious_look", "fluff_shake", "happy_hop", "adjust_scarf", "chase_firefly", "shy_peek", "stretch_yawn" };
            else
                pool = new[] { "read_book", "wave_hello", "curious_look", "fluff_shake", "happy_hop", "stretch_yawn", "adjust_scarf", "chase_firefly", "doze_nod", "shy_peek" };

            int pick = _rng.Next(pool.Length);
            if (pool.Length>1 && pool[pick]==_lastAction) pick=(pick+1)%pool.Length;
            string name = pool[pick];
            _lastAction=name;
            if (forcedName==null && _rng.NextDouble()<.58) {
                if (name=="read_book") _sequence.Enqueue("stretch_yawn");
                if (name=="curious_look") _sequence.Enqueue("chase_firefly");
                if (name=="stretch_yawn") _sequence.Enqueue("doze_nod");
            }
            _idleActName = name;
            _idleActT = 0;
            _idleActFiredMid = false;
            switch (name)
            {
                case "read_book":
                    _idleActDur = 5.2;
                    break;
                case "wave_hello":
                    _idleActDur = 2.35;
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
            if (dep != null && dep != _solarHitHost && IsChildOf(dep, _solarHitHost)) return;
            if (dep != null && (dep == _bubbleHit || IsChildOf(dep, _bubbleHit))) return;

            bool hitPet = (sender == _petHitArea) || Math.Sqrt(Math.Pow(p.X - _petCenterX, 2) + Math.Pow(p.Y - _petCenterY, 2)) <= _state.PetSize * 0.58;
            if (hitPet)
            {
                e.Handled = true;
                _sequence.Clear();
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
                            _pettingEnergy = Math.Min(1.5, _pettingEnergy + 0.65);
                            SpawnParticle(p.X, _petCenterY - S * 0.48, 0, -28, 6.5, "heart", ColorFromHex("#F472B6"), 1.0);
                        }
                        if (_lastCrownDir == 0) _pettingEnergy = Math.Max(_pettingEnergy, 0.44);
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
                    if (!_state.LowDisturb && !_isOpen) _drop = _clock.Elapsed.TotalSeconds;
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
            _sequence.Clear();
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
                FetchSummaryAsync();
            }
            else
            {
                _cardsHost.Children.Clear();
                ClearSolarHitTargets();
                SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.35, ColorFromHex("#A78BFA"), 8, "star");
            }
        }

        private void TriggerRecharge(Color color)
        {
            _sequence.Clear();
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

        private void BuildGalaxyCards()
        {
            _cardsHost.Children.Clear();
            var planets = VisibleGalaxyPlanets();
            if (planets.Count == 0) return;

            var built = new List<Tuple<Border, double>>();
            foreach (var p in planets)
            {
                var card = CreatePlanetCard(p);
                card.Measure(new Size(244, 480));
                built.Add(Tuple.Create(card, Math.Max(140, card.DesiredSize.Height)));
            }

            double cw = 244;
            double midY = Clamp(_petCenterY - Math.Max(_state.PetSize * 0.80, 108), 110, _winH - 140);
            double sideOffset = Math.Max(304, Math.Min(346, _winW * 0.34));
            double leftX = Clamp(_petCenterX - sideOffset, cw * 0.5 + 8, _winW - cw * 0.5 - 8);
            double rightX = Clamp(_petCenterX + sideOffset, cw * 0.5 + 8, _winW - cw * 0.5 - 8);

            if (built.Count == 1)
            {
                double ch = built[0].Item2;
                Canvas.SetLeft(built[0].Item1, Clamp(rightX - cw * 0.5, 8, _winW - cw - 8));
                Canvas.SetTop(built[0].Item1, Clamp(midY - ch * 0.5, 10, Math.Max(10, _winH - ch - 10)));
                _cardsHost.Children.Add(built[0].Item1);
                return;
            }

            if (built.Count == 2)
            {
                double[] xs = new[] { leftX, rightX };
                for (int i = 0; i < 2; i++)
                {
                    double ch = built[i].Item2;
                    Canvas.SetLeft(built[i].Item1, Clamp(xs[i] - cw * 0.5, 8, _winW - cw - 8));
                    Canvas.SetTop(built[i].Item1, Clamp(midY - ch * 0.5, 10, Math.Max(10, _winH - ch - 10)));
                    _cardsHost.Children.Add(built[i].Item1);
                }
                return;
            }

            // 3+ accounts: greedy height-balanced left/right columns with 12px gap (zero overlap!)
            var sorted = new List<Tuple<Border, double>>(built);
            sorted.Sort((a, b) => b.Item2.CompareTo(a.Item2));
            var leftCol = new List<Tuple<Border, double>>();
            var rightCol = new List<Tuple<Border, double>>();
            double leftSum = 0, rightSum = 0;
            foreach (var it in sorted)
            {
                if (rightSum <= leftSum) { rightCol.Add(it); rightSum += it.Item2; }
                else { leftCol.Add(it); leftSum += it.Item2; }
            }

            Action<List<Tuple<Border, double>>, double> placeCol = (col, centerX) =>
            {
                double gap = 12;
                double totalH = 0;
                foreach (var it in col) totalH += it.Item2;
                totalH += gap * Math.Max(0, col.Count - 1);
                double curTop = Clamp(midY - totalH * 0.5, 10, Math.Max(10, _winH - totalH - 10));
                foreach (var it in col)
                {
                    Canvas.SetLeft(it.Item1, Clamp(centerX - cw * 0.5, 8, _winW - cw - 8));
                    Canvas.SetTop(it.Item1, curTop);
                    _cardsHost.Children.Add(it.Item1);
                    curTop += it.Item2 + gap;
                }
            };
            placeCol(leftCol, leftX);
            placeCol(rightCol, rightX);
        }

        private Border CreatePlanetCard(Dictionary<string, object> planet)
        {
            string pid = GetStr(planet, "id", GetStr(planet, "provider", "codex"));
            string provider = GetStr(planet, "provider", "codex");
            string label = GetStr(planet, "label", provider);
            string colorHex = GetStr(planet, "color", "#A78BFA");
            bool isActiveNow = planet.ContainsKey("isActiveNow") && planet["isActiveNow"] != null && Convert.ToBoolean(planet["isActiveNow"]);
            bool isLocked = CurrentFocusMode() == "planet" && CurrentFocusTarget() == pid;
            var accounts = planet.ContainsKey("accounts") ? planet["accounts"] as ArrayList : null;
            Dictionary<string, object> acc = (accounts != null && accounts.Count > 0) ? accounts[0] as Dictionary<string, object> : null;

            var border = new Border
            {
                Width = 244,
                Background = BrushFromHex("#E81B1E2B"),
                BorderBrush = BrushFromHex(isLocked ? "#70FFFFFF" : "#3AFFFFFF"),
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

            var rightBadges = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (isActiveNow)
            {
                var livePill = new Border
                {
                    Background = BrushFromHex("#2A65E6B5"),
                    BorderBrush = BrushFromHex("#6065E6B5"),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(9),
                    Padding = new Thickness(6, 1, 6, 1),
                    Margin = new Thickness(0, 0, 4, 0)
                };
                livePill.Child = new TextBlock { Text = "活跃", FontSize = 9.5, Foreground = BrushFromHex("#65E6B5") };
                rightBadges.Children.Add(livePill);
            }
            var planPill = new Border
            {
                BorderBrush = BrushFromHex("#30FFFFFF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(7, 1, 7, 1)
            };
            planPill.Child = new TextBlock { Text = GetStr(acc, "planLabel", ""), FontSize = 10.5, Foreground = BrushFromHex("#CBD5E1") };
            rightBadges.Children.Add(planPill);
            DockPanel.SetDock(rightBadges, Dock.Right);
            head.Children.Add(rightBadges);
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

            // Separate 5h, 7d, and Claude reference meters EACH WITH ITS OWN RESET TIMER!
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

            var footBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (provider == "antigravity")
            {
                string aid = GetStr(acc, "id", "");
                var syncBtn = new Button
                {
                    Content = "同步 CLI",
                    FontSize = 10,
                    Padding = new Thickness(6, 2, 6, 2),
                    Margin = new Thickness(0, 0, 4, 0),
                    Background = BrushFromHex("#24A78BFA"),
                    Foreground = BrushFromHex("#DDD6FE"),
                    BorderBrush = BrushFromHex("#55A78BFA"),
                    BorderThickness = new Thickness(1),
                    Cursor = Cursors.Hand
                };
                syncBtn.Click += (s, e) => SyncAgyAccountAsync(aid);
                footBtns.Children.Add(syncBtn);
            }
            string nextFocus = isLocked ? "all" : pid;
            var focusBtn = new Button
            {
                Content = isLocked ? "☀ 全部" : "锁定此星",
                FontSize = 10,
                Padding = new Thickness(6, 2, 6, 2),
                Background = BrushFromHex("#1AFFFFFF"),
                Foreground = BrushFromHex("#F5F5F7"),
                BorderBrush = BrushFromHex("#38FFFFFF"),
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            focusBtn.Click += (s, e) => SetFocusProviderAsync(nextFocus);
            footBtns.Children.Add(focusBtn);
            DockPanel.SetDock(footBtns, Dock.Right);
            foot.Children.Add(footBtns);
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

        // 视线先落定，身体和手臂依次跟随。每次按真实帧间隔积分。
        private sealed class Follow
        {
            public double X, V;
            public double Step(double goal, double speed, double dt)
            {
                for (int i = 0; i < 4; i++) {
                    V += ((goal-X)*speed*speed - 1.64*speed*V)*dt/4;
                    X += V*dt/4;
                }
                return X;
            }
        }
        private readonly Follow _turn = new Follow(), _touch = new Follow(), _arms = new Follow();
        private double _startle = -10, _drop = -10, _approach = -10, _lastDistance = -1, _demo = -20;
        private void OnAnimTick(object sender, EventArgs e)
        {
            double now = _clock.Elapsed.TotalSeconds;
            double dt = Math.Min(0.05, now - _lastSec);
            _lastSec = now;

            NativeWin32.POINT pointer;
            NativeWin32.GetCursorPos(out pointer);
            double scale = GetDpiScale();
            double dxP = pointer.X / scale - Left - _petCenterX, dyP = pointer.Y / scale - Top - _petCenterY;
            double distance = Math.Sqrt(dxP*dxP + dyP*dyP) / _state.PetSize;
            bool awake = !_state.LowDisturb && !_dragging && !_isOpen && _state.DockEdge == "none" && !_rechargeActive;
            if (awake && distance < 1.7 && _lastDistance >= 1.7) _approach = now;
            if (awake && now-_demo>7 && now-_startle>3 && now-_drop>1 && _pettingEnergy<0.03 &&
                distance < 0.55 && _lastDistance >= 0.55 && _lastDistance-distance > Math.Max(.09,dt*7.5) &&
                _idleActName=="none" && (CurrentMood()=="good" || CurrentMood()=="energetic")) {
                _startle = now;
                _nextIdleActSec = now+5;
            }
            _lastDistance = distance;
            if (!awake) { _startle=-10; _demo=-20; _approach=-10; }
            bool activeAnim = (awake && (distance < 1.7 || now-_startle<1.8 || now-_drop<.6 || now-_demo<7 || _touch.X>.01)) || _dragging || _rechargeActive || _idleActName != "none" || _resetBubbleActive || _morphT < 1.0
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
            double wantWave = (_hoveringPet && !_isOpen && !_dragging && _idleActName == "none" && now-_approach>.22 && now-_approach<1.05 && now-_startle>1.6 && _pettingEnergy<.03) ? 1.0 : 0.0;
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

            if (!awake) _sequence.Clear();
            if (awake && _pettingEnergy>.12 && _idleActName!="none") {
                _idleActName="none"; _sequence.Clear(); _nextIdleActSec=now+5;
            }
            if (awake && _idleActName=="none" && now>=_pauseUntil && _touch.X<.05 && now-_demo>7 &&
                now-_startle>1.9 && now-_drop>.5 && _pettingEnergy<.03 &&
                (_sequence.Count>0 || now>=_nextIdleActSec))
            {
                StartIdleAction(_sequence.Count>0 ? _sequence.Dequeue() : null);
                _nextIdleActSec = now + _idleActDur + 6 + _rng.NextDouble() * 6.0;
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
                if (_doubleBlinkQueued)
                {
                    _doubleBlinkQueued = false;
                    _nextBlinkSec = now + (mood == "tired" ? 1.6 : 2.5) + _rng.NextDouble() * 2.4;
                }
                else if (_rng.NextDouble() < 0.28)
                {
                    _doubleBlinkQueued = true;
                    _nextBlinkSec = now + 0.22;
                }
                else
                {
                    _nextBlinkSec = now + (mood == "tired" ? 1.6 : 2.5) + _rng.NextDouble() * 2.4;
                }
            }
            if (_blinkProg > 0) _blinkProg = Math.Max(0, _blinkProg - dt * 6.2);
            if (now >= _nextSaccadeSec)
            {
                if (_rng.NextDouble() < 0.32) { _saccadeX = 0; _saccadeY = 0; }
                else { _saccadeX = (_rng.NextDouble() - 0.5) * 18.0; _saccadeY = (_rng.NextDouble() - 0.5) * 11.0 - 1.0; }
                _nextSaccadeSec = now + 1.1 + _rng.NextDouble() * 1.7;
            }
            if (_pettingEnergy > 0) _pettingEnergy = Math.Max(0, _pettingEnergy - dt * 1.4);
            if (_peekTimer > 0) _peekTimer = Math.Max(0, _peekTimer - dt);

            if (!_state.LowDisturb && !isDocked && !_isOpen)
            {
                double S = _state.PetSize;
                if ((mood == "reading" || _idleActName == "read_book") && _rng.NextDouble() < dt * 1.0)
                    SpawnParticle(_petCenterX + (_rng.NextDouble() - 0.5) * S * 0.45, _petCenterY - S * 0.25, 0, -20, 4.5, "star", _rng.NextDouble() > 0.4 ? ColorFromHex("#FDE047") : Colors.White, 1.3);
                else if (mood == "energetic" && _rng.NextDouble() < dt * 0.9)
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
                if (_idleActName=="read_book" && _state.Skin=="obsidian")
                {
                    double reading=Smoothstep(0,.13,u)*(1-Smoothstep(.76,.86,u));
                    double scan=(_idleActT*.77)%1;
                    hasActLook=true;
                    actLookX=k*reading*(15*Smoothstep(.02,.83,scan)-7);
                    actLookY=k*(reading*15-(1-reading)*4);
                    actTiltDeg=reading*(-3+1.6*Math.Sin(t*2.1));
                    actScY=1-.033*reading;
                }
                else if (_idleActName == "wave_hello")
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
                    hasActLook=true; actLookX=-15*k*env; actLookY=7*k*env;
                    actHandL=-66*env; actHandR=61*env;
                    actHandLY=-65*env; actHandRY=-51*env;
                    actLid=.52*env;
                    actScX = 1 - 0.05 * env; actScY = 1 - 0.04 * env;
                }
                else if (_idleActName == "sleep_bubble")
                {
                    if (u < 0.78) { sleepBubbleR = 4 + 12 * EaseOutCubic(u / 0.78); actScY = 1 + 0.04 * Math.Sin(u * Math.PI); }
                    else if (!_idleActFiredMid) { _idleActFiredMid = true; SpawnBurst(drawCx + S * 0.16, drawCy - S * 0.04, ColorFromHex("#C4B5FD"), 6, "star"); }
                }
                if (_idleActT >= _idleActDur) { _idleActName = "none"; _pauseUntil=t+.19; }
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
                // 1. Solar System Multi-Account Orbits & Clickable Sun/Planets (Stage 3+)
                double wantOrbitSpd = !string.IsNullOrEmpty(_hoverSolarId) ? 0.0 : 1.0;
                _orbitSpeedScale += (wantOrbitSpd - _orbitSpeedScale) * Math.Min(1.0, dt * 8.0);
                _orbitAngle += dt * 0.46 * _orbitSpeedScale;
                _orbitDashPhase += dt * (14.0 * (0.28 + 0.72 * _orbitSpeedScale));

                var allPlanets = CurrentPlanets();
                if (stage3 > 0.01 && allPlanets != null && allPlanets.Count > 0)
                {
                    double gAlpha = EaseOutCubic(stage3);
                    double pEase = EaseOutBack(stage3);
                    double sunX = drawCx;
                    double sunY = Lerp(drawCy - S * 0.14, Math.Max(82.0, drawCy - Math.Max(S * 1.15, 162.0)), EaseOutCubic(stage3));
                    double tiltRad = -0.14;
                    double tiltDegOrbit = tiltRad * 180.0 / Math.PI;

                    string fMode = CurrentFocusMode();
                    string fTarget = CurrentFocusTarget();
                    bool sunSelected = fMode == "all" || fMode == "auto";
                    int lowThresh = (_summary != null && _summary.ContainsKey("lowQuotaThreshold") && _summary["lowQuotaThreshold"] != null)
                        ? Convert.ToInt32(_summary["lowQuotaThreshold"]) : 20;

                    bool multiOrbit = allPlanets.Count >= 3;
                    double[] obRx = multiOrbit ? new[] { 116.0, 170.0 } : new[] { 146.0 };
                    double[] obRy = multiOrbit ? new[] { 43.0, 64.0 } : new[] { 54.0 };
                    double[] obSpd = multiOrbit ? new[] { 1.18, 0.72 } : new[] { 1.0 };
                    double[] obPhase = multiOrbit ? new[] { 0.25, 1.85 } : new[] { 0.35 };
                    double[] obDashDir = multiOrbit ? new[] { -1.0, 1.0 } : new[] { -1.0 };

                    // Dreamy volumetric nebula light plume rising softly from 墨团's opened head (layered radial mist — zero hard edges!)
                    double headMouthY = drawCy - S * 0.14;
                    double[,] plumeSpecs = {
                        { 0.04, 38,  42,  112, 224, 242, 254, 56, 196, 181, 253 },
                        { 0.34, 74,  68,  86,  196, 181, 253, 36, 147, 197, 253 },
                        { 0.68, 112, 88,  56,  167, 139, 250, 24, 245, 194, 231 },
                        { 1.02, 148, 96,  36,  147, 197, 253, 14, 245, 194, 231 }
                    };
                    for (int pi = 0; pi < plumeSpecs.GetLength(0); pi++)
                    {
                        double py = headMouthY + ((sunY - 12.0) - headMouthY) * plumeSpecs[pi, 0];
                        double prx = plumeSpecs[pi, 1], pry = plumeSpecs[pi, 2];
                        var pBr = new RadialGradientBrush
                        {
                            GradientStops = new GradientStopCollection
                            {
                                new GradientStop(Color.FromArgb((byte)(plumeSpecs[pi, 3] * gAlpha), (byte)plumeSpecs[pi, 4], (byte)plumeSpecs[pi, 5], (byte)plumeSpecs[pi, 6]), 0.0),
                                new GradientStop(Color.FromArgb((byte)(plumeSpecs[pi, 7] * gAlpha), (byte)plumeSpecs[pi, 8], (byte)plumeSpecs[pi, 9], (byte)plumeSpecs[pi, 10]), 0.52),
                                new GradientStop(Color.FromArgb(0, 17, 19, 29), 1.0)
                            }
                        };
                        dc.DrawEllipse(pBr, null, new Point(sunX, py), prx, pry);
                    }

                    // Gently floating cream stars & white hearts in the nebula cone
                    double[,] fPts = {
                        { -52, -54, 0, 6.5, 0.4 }, { 44, -64, 0, 5.0, 1.8 }, { 26, -34, 0, 4.4, 2.9 },
                        { -36, 22, 1, 4.8, 1.1 }, { 36, 18, 1, 4.8, 2.4 }, { 66, -22, 1, 5.0, 0.7 },
                        { 78, 8, 2, 5.0, 3.5 }, { -72, -10, 2, 4.2, 2.1 }
                    };
                    for (int fi = 0; fi < fPts.GetLength(0); fi++)
                    {
                        double ph = fPts[fi, 4];
                        double bob = Math.Sin(t * 2.1 + ph) * 4.2;
                        byte twA = (byte)((0.58 + 0.42 * Math.Sin(t * 2.8 + ph * 1.4)) * 255.0 * gAlpha);
                        double mx = sunX + fPts[fi, 0], my = sunY + fPts[fi, 1] + bob;
                        double ms = fPts[fi, 3];
                        int mk = (int)fPts[fi, 2];
                        if (mk == 1) DrawHeart(dc, mx, my, ms, ColorFromHex("#FFF5F7"), twA);
                        else DrawStar(dc, mx, my, ms, mk == 0 ? ColorFromHex("#FEF3C7") : ColorFromHex("#E0F2FE"), twA);
                    }

                    // Concentric animated flowing dashed elliptical orbit rings + orbiting stardust
                    dc.PushTransform(new RotateTransform(tiltDegOrbit, sunX, sunY));
                    for (int oi = 0; oi < obRx.Length; oi++)
                    {
                        byte baseA = (byte)((oi == 0 ? 58 : 38) * gAlpha);
                        dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb(baseA, 186, 206, 255)), 1.1), new Point(sunX, sunY), obRx[oi], obRy[oi]);

                        byte oa = (byte)((oi == 0 ? 118 : 88) * gAlpha);
                        double dOff = _orbitDashPhase * obDashDir[oi] * (oi == 0 ? 1.1 : 0.85);
                        var dashPen = new Pen(new SolidColorBrush(Color.FromArgb(oa, 224, 231, 255)), 1.25)
                        {
                            DashStyle = new DashStyle(new[] { 4.8, 7.2 }, dOff)
                        };
                        dc.DrawEllipse(null, dashPen, new Point(sunX, sunY), obRx[oi], obRy[oi]);

                        for (int di = 0; di < 2; di++)
                        {
                            double da = _orbitAngle * obSpd[oi] * (di == 0 ? 1.35 : -0.9) + obPhase[oi] + di * Math.PI;
                            double dx = sunX + Math.Cos(da) * obRx[oi];
                            double dy = sunY + Math.Sin(da) * obRy[oi];
                            byte sa = (byte)((115 + 90 * Math.Sin(t * 3.0 + di * 2.0 + oi)) * gAlpha);
                            Color sc = oi == 0 ? Color.FromArgb(sa, 224, 242, 254) : Color.FromArgb(sa, 245, 208, 254);
                            dc.DrawEllipse(new SolidColorBrush(sc), null, new Point(dx, dy), 1.8, 1.8);
                        }
                    }
                    dc.Pop();

                    var buckets = new List<List<Dictionary<string, object>>>();
                    for (int oi = 0; oi < obRx.Length; oi++) buckets.Add(new List<Dictionary<string, object>>());
                    for (int i = 0; i < allPlanets.Count; i++)
                    {
                        var pd = allPlanets[i] as Dictionary<string, object>;
                        if (pd == null) continue;
                        int oi = 0;
                        if (multiOrbit)
                        {
                            int rawOi = pd.ContainsKey("orbitIndex") && pd["orbitIndex"] != null ? Convert.ToInt32(pd["orbitIndex"]) : (i % 2);
                            oi = rawOi % obRx.Length;
                        }
                        buckets[oi].Add(pd);
                    }

                    // Depth-sorted nodes: Tuple<isSun, planetDict, x, y, depth, orbitIdx, angle>
                    var drawNodes = new List<Tuple<bool, Dictionary<string, object>, double, double, double, int, double>>();
                    drawNodes.Add(Tuple.Create(true, (Dictionary<string, object>)null, sunX, sunY, 0.0, 0, 0.0));
                    for (int oi = 0; oi < buckets.Count; oi++)
                    {
                        var bkt = buckets[oi];
                        for (int bi = 0; bi < bkt.Count; bi++)
                        {
                            double ang = _orbitAngle * obSpd[oi] + obPhase[oi] + (bi * Math.PI * 2.0) / Math.Max(1, bkt.Count);
                            double lx = Math.Cos(ang) * obRx[oi];
                            double ly = Math.Sin(ang) * obRy[oi];
                            double wx = sunX + (lx * Math.Cos(tiltRad) - ly * Math.Sin(tiltRad)) * pEase;
                            double wy = sunY + (lx * Math.Sin(tiltRad) + ly * Math.Cos(tiltRad)) * pEase;
                            drawNodes.Add(Tuple.Create(false, bkt[bi], wx, wy, Math.Sin(ang), oi, ang));
                        }
                    }

                    // Subtle fading orbital comet trails behind revolving planets
                    foreach (var node in drawNodes)
                    {
                        if (node.Item1) continue;
                        var planet = node.Item2;
                        string pidT = GetStr(planet, "id", GetStr(planet, "provider", ""));
                        bool dimT = fMode == "planet" && fTarget != pidT;
                        Color tc = ColorFromHex(GetStr(planet, "color", "#A78BFA"));
                        int oi = node.Item6;
                        for (int stp = 0; stp < 8; stp++)
                        {
                            double a0 = node.Item7 - stp * 0.05;
                            double a1 = node.Item7 - (stp + 1) * 0.05;
                            double x0 = sunX + (Math.Cos(a0) * obRx[oi] * Math.Cos(tiltRad) - Math.Sin(a0) * obRy[oi] * Math.Sin(tiltRad)) * pEase;
                            double y0 = sunY + (Math.Cos(a0) * obRx[oi] * Math.Sin(tiltRad) + Math.Sin(a0) * obRy[oi] * Math.Cos(tiltRad)) * pEase;
                            double x1 = sunX + (Math.Cos(a1) * obRx[oi] * Math.Cos(tiltRad) - Math.Sin(a1) * obRy[oi] * Math.Sin(tiltRad)) * pEase;
                            double y1 = sunY + (Math.Cos(a1) * obRx[oi] * Math.Sin(tiltRad) + Math.Sin(a1) * obRy[oi] * Math.Cos(tiltRad)) * pEase;
                            double frac = 1.0 - (double)stp / 8.0;
                            byte ta = (byte)((dimT ? 36 : 108) * frac * frac * gAlpha);
                            var tPen = new Pen(new SolidColorBrush(Color.FromArgb(ta, tc.R, tc.G, tc.B)), 2.4 * frac) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                            dc.DrawLine(tPen, new Point(x0, y0), new Point(x1, y1));
                        }
                    }

                    drawNodes.Sort((a, b) => a.Item5.CompareTo(b.Item5));

                    var liveKeys = new HashSet<string>();
                    int nodeOrd = 0;
                    foreach (var node in drawNodes)
                    {
                        nodeOrd++;
                        if (node.Item1)
                        {
                            // Center Iridescent Opal Moonstone Crystal Core (= All Accounts Overview)
                            bool isHover = _hoverSolarId == "sun";
                            double sunR = 23.0 * (isHover ? 1.12 : 1.0) * pEase;
                            var corona = new RadialGradientBrush();
                            corona.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(210 * gAlpha), 224, 242, 254), 0.12));
                            corona.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(112 * gAlpha), 196, 181, 253), 0.46));
                            corona.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(42 * gAlpha), 245, 194, 231), 0.72));
                            corona.GradientStops.Add(new GradientStop(Color.FromArgb(0, 147, 197, 253), 1.0));
                            dc.DrawEllipse(corona, null, new Point(sunX, sunY), sunR * 2.8, sunR * 2.8);

                            if (sunSelected || isHover)
                            {
                                double ringR = sunR + 6.5 + Math.Sin(t * 2.8) * 1.1;
                                Color rc = sunSelected ? Color.FromArgb((byte)(224 * gAlpha), 224, 242, 254) : Color.FromArgb((byte)(145 * gAlpha), 255, 255, 255);
                                dc.PushTransform(new RotateTransform(-t * 26.0, sunX, sunY));
                                var selPen = new Pen(new SolidColorBrush(rc), sunSelected ? 1.8 : 1.2) { DashStyle = new DashStyle(new[] { 6.5, 4.5 }, 0) };
                                dc.DrawEllipse(null, selPen, new Point(sunX, sunY), ringR, ringR);
                                dc.Pop();
                            }

                            var sOrb = new RadialGradientBrush();
                            sOrb.GradientOrigin = new Point(0.32, 0.30);
                            sOrb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * gAlpha), 255, 255, 255), 0.0));
                            sOrb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * gAlpha), 186, 230, 253), 0.34));
                            sOrb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * gAlpha), 196, 181, 253), 0.70));
                            sOrb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * gAlpha), 139, 122, 232), 1.0));
                            dc.DrawEllipse(sOrb, null, new Point(sunX, sunY), sunR, sunR);

                            // Swirling rose-pink & sky-blue aurora inside the opal core!
                            dc.PushClip(new EllipseGeometry(new Point(sunX, sunY), sunR, sunR));
                            double sSpin = (t * 0.42) % 1.0;
                            double fx1 = sunX + Lerp(-sunR * 1.3, sunR * 1.3, sSpin);
                            double fx2 = sunX + Lerp(-sunR * 1.3, sunR * 1.3, (sSpin + 0.52) % 1.0);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(112 * gAlpha), 249, 168, 212)), null, new Point(fx1, sunY + sunR * 0.16), sunR * 0.56, sunR * 0.28);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(132 * gAlpha), 224, 242, 254)), null, new Point(fx2, sunY - sunR * 0.24), sunR * 0.48, sunR * 0.22);
                            dc.Pop();

                            // Crystal rim sheen & upper-left specular highlight
                            dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb((byte)(220 * gAlpha), 240, 249, 255)), 1.4), new Point(sunX, sunY), sunR - 0.7, sunR - 0.7);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(220 * gAlpha), 255, 255, 255)), null, new Point(sunX - sunR * 0.34, sunY - sunR * 0.36), sunR * 0.22, sunR * 0.12);

                            string sunTxt = fMode == "auto" ? "自动总控" : "全部总览";
                            var sft = new FormattedText(sunTxt, System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                                new Typeface("Microsoft YaHei UI, Segoe UI"), 10.2, new SolidColorBrush(Color.FromArgb((byte)(242 * gAlpha), 224, 231, 255)), dpi);
                            sft.SetFontWeight(FontWeights.SemiBold);
                            double sby = sunY + sunR + 14;
                            dc.DrawRoundedRectangle(new SolidColorBrush(Color.FromArgb((byte)(214 * gAlpha), 22, 24, 42)), null,
                                new Rect(sunX - sft.Width * 0.5 - 6.5, sby - 8.5, sft.Width + 13, 17), 8.5, 8.5);
                            dc.DrawText(sft, new Point(sunX - sft.Width * 0.5, sby - sft.Height * 0.5));

                            EnsureSolarHitTarget("sun", sunX, sunY, sunR + 10);
                            liveKeys.Add("sun");
                        }
                        else
                        {
                            var planet = node.Item2;
                            double wx = node.Item3, wy = node.Item4, depth = node.Item5;
                            double spinSeed = node.Item6 * 3.1 + nodeOrd * 1.7;
                            string pid = GetStr(planet, "id", GetStr(planet, "provider", ""));
                            string shortLbl = GetStr(planet, "shortLabel", GetStr(planet, "label", pid));
                            Color pCol = ColorFromHex(GetStr(planet, "color", "#93C5FD"));
                            Color pAcc = ColorFromHex(GetStr(planet, "accent", GetStr(planet, "color", "#8B5CF6")));
                            bool isActiveNow = planet.ContainsKey("isActiveNow") && planet["isActiveNow"] != null && Convert.ToBoolean(planet["isActiveNow"]);
                            bool hasRing = (planet.ContainsKey("hasRing") && planet["hasRing"] != null && Convert.ToBoolean(planet["hasRing"])) || GetStr(planet, "provider", "") == "antigravity";
                            int? rem = (planet.ContainsKey("activeRemainingPercent") && planet["activeRemainingPercent"] != null)
                                ? (int?)Convert.ToInt32(planet["activeRemainingPercent"]) : null;
                            bool isLow = rem.HasValue && rem.Value <= lowThresh;

                            bool isSelected = fMode == "planet" && fTarget == pid;
                            bool isDimmed = fMode == "planet" && !isSelected;
                            bool isHover = _hoverSolarId == pid;
                            double depthScale = Lerp(0.84, 1.14, (depth + 1.0) * 0.5);
                            double pR = 14.8 * depthScale * (isSelected ? 1.18 : (isHover ? 1.12 : 1.0));
                            double alphaMul = gAlpha * (isDimmed ? 0.42 : 1.0);
                            double ringTiltDeg = -18.0 + Math.Sin(t * 1.1 + spinSeed) * 4.0;

                            if (isSelected)
                            {
                                dc.DrawLine(new Pen(new SolidColorBrush(Color.FromArgb((byte)(140 * gAlpha), pCol.R, pCol.G, pCol.B)), 1.4),
                                    new Point(sunX, sunY), new Point(wx, wy));
                            }

                            if (isActiveNow)
                            {
                                double pulse = (t * 0.72) % 1.0;
                                byte pa = (byte)((1.0 - pulse) * (isDimmed ? 64 : 160) * gAlpha);
                                dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb(pa, pCol.R, pCol.G, pCol.B)), 1.4),
                                    new Point(wx, wy), pR + 4.0 + pulse * 13.0, pR + 4.0 + pulse * 13.0);
                            }

                            Color haloC = isLow ? ColorFromHex("#FDA4AF") : pCol;
                            var halo = new RadialGradientBrush(Color.FromArgb((byte)(158 * alphaMul), haloC.R, haloC.G, haloC.B), Color.FromArgb(0, pCol.R, pCol.G, pCol.B));
                            dc.DrawEllipse(halo, null, new Point(wx, wy), pR * 2.3, pR * 2.3);

                            if (isSelected || isHover)
                            {
                                dc.PushTransform(new RotateTransform(t * 48.0, wx, wy));
                                var selPen = new Pen(new SolidColorBrush(Color.FromArgb((byte)(230 * gAlpha), 240, 249, 255)), isSelected ? 1.8 : 1.2);
                                if (isSelected) selPen.DashStyle = new DashStyle(new[] { 5.5, 3.8 }, 0);
                                dc.DrawEllipse(null, selPen, new Point(wx, wy), pR + 6.5, pR + 6.5);
                                dc.Pop();
                            }

                            var orb = new RadialGradientBrush();
                            orb.GradientOrigin = new Point(0.32, 0.30);
                            orb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * alphaMul), 255, 255, 255), 0.0));
                            orb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * alphaMul), pCol.R, pCol.G, pCol.B), 0.34));
                            orb.GradientStops.Add(new GradientStop(Color.FromArgb((byte)(255 * alphaMul), pAcc.R, pAcc.G, pAcc.B), 1.0));
                            dc.DrawEllipse(orb, null, new Point(wx, wy), pR, pR);

                            // Pastel marbled cloud stripes rotating inside the planet sphere
                            dc.PushClip(new EllipseGeometry(new Point(wx, wy), pR, pR));
                            double spin = (t * 0.44 + spinSeed) % 1.0;
                            double bx1 = wx + Lerp(-pR * 1.45, pR * 1.45, spin);
                            double bx2 = wx + Lerp(-pR * 1.45, pR * 1.45, (spin + 0.5) % 1.0);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(108 * alphaMul), 255, 255, 255)), null, new Point(bx1, wy - pR * 0.22), pR * 0.64, pR * 0.19);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(58 * alphaMul), 255, 255, 255)), null, new Point(bx2, wy + pR * 0.28), pR * 0.72, pR * 0.20);
                            dc.Pop();

                            dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb((byte)(108 * alphaMul), 255, 255, 255)), 1.0), new Point(wx, wy), pR - 0.5, pR - 0.5);

                            if (hasRing)
                            {
                                dc.PushTransform(new RotateTransform(ringTiltDeg, wx, wy));
                                dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb((byte)(218 * alphaMul), 238, 242, 255)), 1.7),
                                    new Point(wx, wy), pR * 1.76, pR * 0.45);
                                double ma = t * 2.0 + spinSeed;
                                double mx = wx + Math.Cos(ma) * pR * 1.76;
                                double my = wy + Math.Sin(ma) * pR * 0.45;
                                dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(245 * alphaMul), 255, 255, 255)), null, new Point(mx, my), 1.9, 1.9);
                                dc.Pop();
                            }

                            string pTxt = shortLbl + (rem.HasValue ? (" " + rem.Value + "%") : "");
                            Color txtCol = isLow
                                ? Color.FromArgb((byte)(255 * alphaMul), 253, 164, 175)
                                : Color.FromArgb((byte)(245 * alphaMul), 245, 245, 247);
                            var pft = new FormattedText(pTxt, System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                                new Typeface("Microsoft YaHei UI, Segoe UI"), 10.2, new SolidColorBrush(txtCol), dpi);
                            pft.SetFontWeight(FontWeights.SemiBold);
                            double pby = wy + pR + 13;
                            dc.DrawRoundedRectangle(new SolidColorBrush(Color.FromArgb((byte)(212 * alphaMul), 15, 18, 29)), null,
                                new Rect(wx - pft.Width * 0.5 - 6.5, pby - 8.5, pft.Width + 13, 17), 8.5, 8.5);
                            dc.DrawText(pft, new Point(wx - pft.Width * 0.5, pby - pft.Height * 0.5));

                            EnsureSolarHitTarget(pid, wx, wy, pR + 12);
                            liveKeys.Add(pid);
                        }
                    }

                    // Remove any stale hit targets if accounts changed
                    var staleKeys = new List<string>();
                    foreach (var kEl in _solarHitEls.Keys) if (!liveKeys.Contains(kEl)) staleKeys.Add(kEl);
                    foreach (var sk in staleKeys)
                    {
                        _solarHitHost.Children.Remove(_solarHitEls[sk]);
                        _solarHitEls.Remove(sk);
                    }
                }
                else
                {
                    ClearSolarHitTargets();
                }

                // 2. Pet body transform + Cinema-grade 3D Elastic Spin-Hop Transition + Per-Mood Living Physics!
                string targetPose = DesiredPoseKey(mood, stage2);
                if (_morphCurPose != targetPose)
                {
                    bool isBrainPair = (_morphCurPose == "good" && targetPose == "brain") || (_morphCurPose == "brain" && targetPose == "good");
                    _morphPrevPose = _morphT<.45 ? _morphPrevPose : _morphCurPose;
                    _morphCurPose = targetPose;
                    _morphT = 0.0;
                    _morphKind = _rechargeActive && targetPose=="energetic" ? "spin" : "gentle";
                    _morphDur = _morphKind=="spin" ? .56 : (isBrainPair ? .34 : .40);
                    if (_morphKind=="spin")
                    {
                        Color spCol = ColorFromHex(_state.Skin == "orange" ? "#FDE68A" : "#C4B5FD");
                        for (int si = 0; si < 6; si++)
                        {
                            double ang = (si * Math.PI * 2.0) / 6.0 + _rng.NextDouble() * 0.4;
                            SpawnParticle(drawCx + Math.Cos(ang) * S * 0.22, drawCy + Math.Sin(ang) * S * 0.16,
                                Math.Cos(ang) * (42 + _rng.NextDouble() * 34), Math.Sin(ang) * 28 - 22,
                                4.0 + _rng.NextDouble() * 2.4, si % 3 == 0 ? "heart" : "star", si % 2 == 0 ? Colors.White : spCol, 0.72);
                        }
                    }
                }
                if (_morphT < 1.0) _morphT = Math.Min(1.0, _morphT + dt / _morphDur);

                double mSx = 1.0, mSy = 1.0, mJumpY = 0.0, mTiltDeg = 0.0;
                double prevAlpha = 0.0, curAlpha = 1.0, ribbonAlpha = 0.0, landPulse = 0.0;
                if (_morphT < 1.0 && _morphPrevPose != _morphCurPose)
                {
                    if (_morphKind == "gentle")
                    {
                        double s = Math.Pow(Math.Sin(_morphT * Math.PI),2);
                        mSx = 1+s*.024; mSy = 1-s*.046;
                        actLid=Math.Max(actLid,Smoothstep(.08,.38,_morphT)*(1-Smoothstep(.57,.9,_morphT)));
                        prevAlpha = 1-Smoothstep(.46,.72,_morphT);
                        curAlpha = Smoothstep(.24,.54,_morphT);
                    }
                    else
                    {
                        if (_morphT < 0.16)
                        {
                            double p = EaseInOutCubic(_morphT / 0.16);
                            mSx = Lerp(1.0, 1.18, p); mSy = Lerp(1.0, 0.80, p); mJumpY = Lerp(0, 7, p); mTiltDeg = Lerp(0, -3.5, p);
                        }
                        else if (_morphT < 0.46)
                        {
                            double p = (_morphT - 0.16) / 0.30;
                            double up = EaseOutCubic(p), spinIn = EaseInOutCubic(p);
                            mSx = Lerp(1.18, 0.06, spinIn); mSy = Lerp(0.82, 1.11, up); mJumpY = Lerp(7, -32, up); mTiltDeg = Lerp(-3.5, 7.5, up);
                        }
                        else if (_morphT < 0.78)
                        {
                            double p = (_morphT - 0.46) / 0.32;
                            double unfold = EaseOutBack(p), drop = p * p;
                            mSx = Clamp(Lerp(0.06, 1.04, unfold), 0.06, 1.18); mSy = Lerp(1.11, 0.90, drop); mJumpY = Lerp(-32, 4, drop); mTiltDeg = Lerp(-6.5, 1.0, p);
                        }
                        else
                        {
                            double q = (_morphT - 0.78) / 0.22;
                            double bounce = Math.Sin(q * Math.PI) * (1.0 - q * 0.45);
                            mSx = 1.0 + bounce * 0.16; mSy = 1.0 - bounce * 0.15; mJumpY = bounce * 4.0;
                            landPulse = Math.Sin(q * Math.PI);
                        }
                        prevAlpha = _morphT < 0.46 ? 1.0 : 0.0;
                        curAlpha = _morphT >= 0.46 ? 1.0 : 0.0;
                        ribbonAlpha = Math.Min(Smoothstep(0.10, 0.28, _morphT), 1.0 - Smoothstep(0.68, 0.94, _morphT));
                    }
                }

                double actWeight = _morphKind=="spin" && _morphT < 1.0 ? Smoothstep(0.44, 0.92, _morphT) : 1.0;
                actTiltDeg *= actWeight;
                actHop *= actWeight;
                actShakeX *= actWeight;
                actScX = Lerp(1.0, actScX, actWeight);
                actScY = Lerp(1.0, actScY, actWeight);
                actHandL *= actWeight;
                actHandR *= actWeight;
                actHandLY *= actWeight;
                actHandRY *= actWeight;

                // Smooth live cursor / action / reading / galaxy eye gaze with human-like saccades!
                double wantLookX = 0, wantLookY = 0;
                if (hasActLook)
                {
                    wantLookX = actLookX / Math.Max(0.01, k);
                    wantLookY = actLookY / Math.Max(0.01, k);
                }
                else if (targetPose == "reading")
                {
                    double linePhase = (t * 0.42) % 1.0;
                    wantLookX = Lerp(-8.5, 8.5, EaseInOutCubic(Math.Min(1.0, linePhase / 0.86)));
                    wantLookY = 8.2 + (((int)(t * 0.42) % 2 == 0) ? -1.0 : 1.5);
                }
                else
                {
                    NativeWin32.POINT curPt;
                    NativeWin32.GetCursorPos(out curPt);
                    double mx = curPt.X / dpi - Left;
                    double my = curPt.Y / dpi - Top;
                    double dx = mx - drawCx, dy = my - drawCy;
                    double dist = Math.Sqrt(dx * dx + dy * dy);
                    if (targetPose == "brain")
                    {
                        double dirX = dist > 1 ? dx / dist : 0;
                        double dirY = dist > 1 ? dy / dist : -1;
                        wantLookX = Clamp(dirX * 10.0, -12.0, 12.0);
                        wantLookY = Clamp(-13.0 + dirY * 5.0, -16.0, -5.0);
                    }
                    else if (dist > 1 && dist < 560)
                    {
                        double reach = Clamp(dist / (S * 1.1), 0, 1);
                        wantLookX = (dx / dist) * 13.5 * reach;
                        wantLookY = (dy / dist) * 11.5 * reach;
                    }
                    else
                    {
                        wantLookX = _saccadeX + Math.Sin(t * 1.3) * 1.2;
                        wantLookY = _saccadeY + Math.Cos(t * 1.1) * 0.8;
                    }
                }
                double bookGoal = _idleActName=="read_book" && _state.Skin=="obsidian" && targetPose=="good"
                    ? Smoothstep(.15,.62,_idleActT)*(1-Smoothstep(_idleActDur-.75,_idleActDur-.18,_idleActT)) : 0;
                double book=Clamp(_book.Step(bookGoal,16,dt),0,1);
                bool interactive = targetPose=="good" && !_isOpen && !_dragging && _state.DockEdge=="none" && !_state.LowDisturb && _idleActName=="none";
                double demoTime=t-_demo;
                double reactionTime=demoTime<7 ? demoTime-4.1 : t-_startle;
                double flightPhase=Clamp((reactionTime-.11)/.50,0,1);
                double hop=interactive ? 4*flightPhase*(1-flightPhase) : 0;
                double surprise=interactive ? Smoothstep(0,.09,reactionTime)*(1-Smoothstep(.51,.85,reactionTime)) : 0;
                double settle=interactive ? Smoothstep(.58,.68,reactionTime)*(1-Smoothstep(.68,.90,reactionTime)) : 0;
                double tuck=interactive ? Smoothstep(.95,1.22,reactionTime)*(1-Smoothstep(1.52,1.89,reactionTime)) : 0;
                double stroke=demoTime<7 ? Smoothstep(1.8,2.12,demoTime)*(1-Smoothstep(3.1,3.55,demoTime)) : Clamp(_pettingEnergy*2.8,0,1);
                double affection=_touch.Step(interactive ? stroke : 0,16,dt);
                if (demoTime<7 && interactive) {
                    wantLookX=-15*Smoothstep(0,.25,demoTime)+31*Smoothstep(.86,1.12,demoTime)-16*Smoothstep(1.8,2.1,demoTime);
                    wantLookY=-7;
                }
                if (interactive) {
                    wantLookY=Lerp(wantLookY,-11,surprise);
                    wantLookY=Lerp(wantLookY,13,tuck);
                    wantLookX*=1-tuck;
                }
                double gazeLerp = 1-Math.Exp(-dt * (interactive ? 25 : 13));
                _eyeLookX += (wantLookX - _eyeLookX) * gazeLerp;
                _eyeLookY += (wantLookY - _eyeLookY) * gazeLerp;

                bool isDocked = _state.DockEdge != "none";
                double moodSx = 1.0, moodSy = 1.0, moodBobY = 0.0, moodShiftX = 0.0, moodTiltDeg = 0.0;
                double tiredSighAlpha = 0.0, tiredSighProg = 0.0, sleepBreathPhase = 0.0, weakSoulLift = 0.0;
                double hw = _hoverWave;
                bool isAirDragging = _dragging && _dragMoved;
                double purrAmt = interactive ? affection : Clamp(_pettingEnergy*1.4,0,1);
                double turn=_turn.Step(interactive ? _eyeLookX*.38 + affection*(5+3*Math.Sin(t*6)) - surprise*5 + tuck*5 : 0,11,dt);
                double lag=turn-_arms.Step(turn,8,dt);
                double gazeLeanDeg = interactive ? turn : Clamp(_eyeLookX * 0.19, -3.2, 3.2);
                if (interactive) {
                    actHandL+=lag*2+60*surprise+affection*12;
                    actHandR+=lag*2-57*surprise+tuck*(54+6*Math.Sin(reactionTime*18))-affection*15;
                    actHandRY-=tuck*32;
                    actLid=Math.Max(actLid,Math.Max(affection,.98*settle));
                }

                Func<double, double, double, double, double> limbBurstEnv = (tt, period, activeFrac, phase) =>
                {
                    double cyc = (((tt + phase) % period) + period) % period / period;
                    if (cyc >= activeFrac) return 0.0;
                    double uu = cyc / activeFrac;
                    return Smoothstep(0.0, 0.22, uu) * (1.0 - Smoothstep(0.76, 1.0, uu));
                };

                if (!isDocked && _idleActName == "none")
                {
                    if (isAirDragging)
                    {
                        moodSx = 0.94; moodSy = 1.07; moodBobY = -6.0;
                        moodTiltDeg = Clamp((cursorLocalX - drawCx) * 0.16, -8.0, 8.0);
                    }
                    else if (targetPose == "energetic")
                    {
                        double burst = Math.Max(limbBurstEnv(t, 5.4, 0.45, 0.4), hw);
                        double bCalm = Math.Sin(t * 2.4);
                        double hopRate = 1.65 + hw * 0.55;
                        double cyc = (t * hopRate) % 1.0;
                        double odd = ((int)(t * hopRate) % 2 == 0) ? 1.0 : -1.0;
                        double hSx = 1.0, hSy = 1.0, hBob = 0.0, hTilt = 0.0, hShiftX = 0.0;
                        if (cyc < 0.22)
                        {
                            double sq = Math.Sin((cyc / 0.22) * Math.PI);
                            hSx = 1.0 + sq * (0.11 + hw * 0.04);
                            hSy = 1.0 - sq * (0.12 + hw * 0.04);
                            hBob = 0.0;
                        }
                        else
                        {
                            double air = (cyc - 0.22) / 0.78;
                            double arc = Math.Sin(air * Math.PI);
                            hBob = -arc * (14.5 + hw * 7.0);
                            hSx = 1.0 - arc * 0.06;
                            hSy = 1.0 + arc * 0.08;
                            hTilt = odd * arc * (3.2 + hw * 1.5);
                            hShiftX = odd * arc * 1.8;
                        }
                        moodSx = Lerp(1.0 + bCalm * 0.026, hSx, burst);
                        moodSy = Lerp(1.0 - bCalm * 0.026, hSy, burst);
                        moodBobY = Lerp(0.0, hBob, burst);
                        moodTiltDeg = Lerp(0.0, hTilt, burst);
                        moodShiftX = hShiftX * burst;
                    }
                    else if (targetPose == "good" || targetPose == "brain")
                    {
                        double asymB = Math.Pow((Math.Sin(t * 2.2) + 1.0) * 0.5, 1.45) * 2.0 - 1.0;
                        double burst = limbBurstEnv(t, 6.4, 0.34, 0.8);
                        moodSx = 1.0 + asymB * 0.026 + purrAmt * 0.045;
                        moodSy = 1.0 - asymB * 0.024 - purrAmt * 0.042 + hw * 0.022;
                        moodBobY = -Math.Abs(Math.Sin(t * 4.2)) * 2.6 * burst;
                        moodTiltDeg = gazeLeanDeg + (targetPose == "good" ? hw * -2.6 : 0.0);
                    }
                    else if (targetPose == "reading")
                    {
                        double b = Math.Sin(t * 2.0);
                        moodSx = 1.0 + b * 0.022 + purrAmt * 0.035; moodSy = 1.0 - b * 0.022 - purrAmt * 0.032;
                        moodTiltDeg = gazeLeanDeg * 0.65;
                    }
                    else if (targetPose == "tired")
                    {
                        double nodCyc = (t % 3.2) / 3.2;
                        double nodAmt = 0.0, jolt = 0.0;
                        if (nodCyc < 0.66) nodAmt = EaseInOutCubic(nodCyc / 0.66);
                        else if (nodCyc < 0.84) { double jp = (nodCyc - 0.66) / 0.18; nodAmt = 1.0 - EaseOutCubic(jp); jolt = Math.Sin(jp * Math.PI); }
                        double awakeF = 1.0 - hw * 0.85;
                        double slowB = Math.Sin(t * 1.9);
                        moodSx = 1.0 + slowB * 0.028 + nodAmt * 0.055 * awakeF - jolt * 0.055;
                        moodSy = 1.0 - slowB * 0.028 - nodAmt * 0.075 * awakeF + jolt * 0.09 + hw * 0.04;
                        moodBobY = -jolt * 6.5;
                        moodTiltDeg = nodAmt * 9.8 * awakeF - jolt * 3.0;
                        if (nodCyc > 0.16 && nodCyc < 0.64 && hw < 0.4)
                        {
                            tiredSighProg = (nodCyc - 0.16) / 0.48;
                            tiredSighAlpha = Math.Sin(tiredSighProg * Math.PI) * 0.88;
                        }
                    }
                    else if (targetPose == "low")
                    {
                        double shCyc = (t % 3.8) / 3.8;
                        double shiv = shCyc < 0.22 ? Math.Sin((shCyc / 0.22) * Math.PI) * (1.0 - hw) : 0.0;
                        double b = Math.Sin(t * 2.4);
                        moodShiftX = Math.Sin(t * 54.0) * 3.4 * shiv;
                        moodSx = 1.0 + b * 0.022 - shiv * 0.04 + hw * 0.025;
                        moodSy = 1.0 - b * 0.022 - shiv * 0.03 + hw * 0.025;
                        moodTiltDeg = Math.Sin(t * 38.0) * 1.3 * shiv;
                    }
                    else if (targetPose == "weak")
                    {
                        double wCyc = (t % 3.4) / 3.4;
                        double exhale = wCyc < 0.42 ? EaseInOutCubic(wCyc / 0.42) : (1.0 - EaseInOutCubic((wCyc - 0.42) / 0.58));
                        moodSx = 1.0 + (0.075 - exhale * 0.10);
                        moodSy = 1.0 - (0.085 - exhale * 0.12);
                        moodTiltDeg = hw * Math.Sin(t * 11.0) * 2.6;
                        weakSoulLift = (1.0 - exhale) * 16.0 * (1.0 - hw * 0.78);
                    }
                    else if (targetPose == "depleted")
                    {
                        double sCyc = (t % 4.2) / 4.2;
                        if (sCyc < 0.36) sleepBreathPhase = EaseInOutCubic(sCyc / 0.36);
                        else if (sCyc < 0.46) sleepBreathPhase = 1.0;
                        else sleepBreathPhase = 1.0 - EaseInOutCubic((sCyc - 0.46) / 0.54);
                        moodSx = 1.0 - sleepBreathPhase * 0.032;
                        moodSy = 1.0 + sleepBreathPhase * 0.065;
                        moodTiltDeg = hw * Math.Sin(t * 7.5) * 1.8;
                    }
                }
                else
                {
                    double b = Math.Sin(t * 2.4);
                    moodSx = 1.0 + b * 0.022; moodSy = 1.0 - b * 0.022;
                }

                if (interactive) {
                    double release=t-_drop;
                    double compress=.12*Smoothstep(0,.07,reactionTime)*(1-Smoothstep(.07,.15,reactionTime))-.065*hop+.145*settle;
                    compress+=.11*Math.Sin(22*release)*Math.Exp(-8*release);
                    moodSx+=compress*.60;
                    moodSy-=compress;
                    moodBobY-=S*.23*hop;
                    moodShiftX-=turn*S*.003;
                }
                // 各通道保留上一帧的位置和速度，切换目标时不归零。
                double sx = (_width.Step(moodSx*actScX,37,dt) + stage1 * 0.09) * mSx;
                double sy = (_height.Step(moodSy*actScY,37,dt) - stage1 * 0.11) * mSy;
                double bobY = _lift.Step(moodBobY-actHop,40,dt) - rechargeHop + mJumpY * (S / 148.0);
                double tiltDeg = _roll.Step((isDocked ? 0 : (mood == "confused" ? 5.8 + gazeLeanDeg * 0.6 : moodTiltDeg)) + actTiltDeg,22,dt) + mTiltDeg;
                actShakeX=_side.Step(actShakeX+moodShiftX,35,dt); moodShiftX=0;
                actLid=Clamp(_lid.Step(actLid,38,dt),0,1);

                if (_state.DockEdge == "left") tiltDeg = Lerp(tiltDeg, 33.0, clingAmt);
                else if (_state.DockEdge == "right") tiltDeg = Lerp(tiltDeg, -33.0, clingAmt);
                else if (_state.DockEdge == "top") tiltDeg = Lerp(tiltDeg, 180.0, clingAmt);

                if (_state.DockEdge == "none")
                {
                    double airF = Clamp(-bobY / 58.0 + (isAirDragging ? 0.28 : 0.0), 0, 0.52);
                    double shW = (targetPose == "weak" || targetPose == "depleted" ? 0.43 : 0.33) * (1.0 - airF * 0.42);
                    dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(80 * (1.0 - airF * 0.65)), 0, 0, 0)), null,
                        new Point(drawCx + actShakeX + moodShiftX, drawCy + S * 0.43), S * shW, S * 0.06 * (1.0 - airF * 0.35));
                }

                // Plan A: Grounded Foot-Pivot (y = 466 -> +210*k from center) so feet stay glued to the ground!
                double groundOffY = _state.DockEdge == "none" ? 210.0 * k : 0.0;
                var petTransform = new TransformGroup();
                petTransform.Children.Add(new TranslateTransform(0, -groundOffY));
                petTransform.Children.Add(new ScaleTransform(sx, sy));
                petTransform.Children.Add(new RotateTransform(tiltDeg));
                petTransform.Children.Add(new TranslateTransform(drawCx + actShakeX + moodShiftX, drawCy + bobY + groundOffY));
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
                    bool trimHand = px==352 && py==352 && _state.Skin=="obsidian";
                    if(trimHand) dc.PushClip(new EllipseGeometry(new Point(388*k,365*k),33*k,64*k));
                    dc.DrawImage(img, new Rect(0, 0, 512 * k, 512 * k));
                    if(trimHand) dc.Pop();
                    dc.Pop();
                };

                BitmapSource softFrame=null;
                if (_state.Skin=="obsidian" && !_state.LowDisturb && !_isOpen && !isDocked &&
                    (targetPose=="good" || (_morphPrevPose=="good" && _morphT<1))) {
                    if (_soft==null) _soft=new SoftMotion(GetSkinSprite("good"));
                    softFrame=_soft.Draw(t,dt,(Left+drawCx+actShakeX)/S,(Top+drawCy+bobY)/S,
                        tiltDeg,actScarfDeg+tuck*10,purrAmt);
                } else _soft=null;
                Action<string, double> drawPoseLayer = (poseKey, layerAlpha) =>
                {
                    if (layerAlpha <= 0.01) return;
                    dc.PushOpacity(layerAlpha);

                    if (rechargeFlash > 0.01)
                    {
                        var rf = new RadialGradientBrush(Color.FromArgb((byte)(200 * rechargeFlash), _rechargeColor.R, _rechargeColor.G, _rechargeColor.B), Color.FromArgb(0, _rechargeColor.R, _rechargeColor.G, _rechargeColor.B));
                        dc.DrawEllipse(rf, null, new Point(0, 0), S * 0.65, S * 0.65);
                    }

                    Action<string> drawLiveEyesAndMouth = (pk) =>
                    {
                        bool isObs = _state.Skin == "obsidian";
                        bool isRead = pk == "reading";
                        if (!isRead && pk != "good" && pk != "brain") return;

                        double lcx = isRead ? 215 : (isObs ? 215 : 218);
                        double lcy = isRead ? 230 : (isObs ? 215 : 229);
                        double lrx = isRead ? 36 : (isObs ? 39 : 35);
                        double lry = isRead ? 36 : (isObs ? 42 : 35);
                        double lpx = 235;
                        double lpy = isRead ? 229 : (isObs ? 213 : 230);

                        double rcx = isRead ? 298 : (isObs ? 302 : 300);
                        double rcy = isRead ? 220 : (isObs ? 206 : 218);
                        double rrx = isRead ? 37 : (isObs ? 39 : 35);
                        double rry = isRead ? 37 : (isObs ? 44 : 36);
                        double rpx = isRead ? 280 : (isObs ? 285 : 282);
                        double rpy = isRead ? 224 : (isObs ? 208 : 224);

                        double prBase = (isRead ? 11.4 : (isObs ? 12.2 : 11.4)) * (1.0 + _hoverWave * 0.08 + (pk == "brain" ? 0.06 : 0.0));
                        string lidHex = isObs ? "#1A1B24" : "#E64B08";
                        string lashHex = isObs ? "#E5E7EB" : "#FFF4E6";
                        if (pk=="good" && isObs) {
                            lpx=220; rpx=299; lcy=219; rcy=208;
                            lrx=45; lry=50; rrx=44; rry=52;
                            prBase=17.6+1.7*hw-4*surprise;
                        }
                        bool happyJoy = (interactive ? affection>.84 : _pettingEnergy > 0.16) || (_idleActName == "happy_hop" && _idleActDur > 0.1 && _idleActT / _idleActDur > 0.18 && _idleActT / _idleActDur < 0.78);

                        DrawLiveSingleEye(dc, (lcx - 256) * k, (lcy - 256) * k, lrx * k, lry * k, (lpx - 256 + _eyeLookX) * k, (lpy - 256 + _eyeLookY) * k, prBase * k, k, actLid, happyJoy, lidHex, lashHex);
                        DrawLiveSingleEye(dc, (rcx - 256) * k, (rcy - 256) * k, rrx * k, rry * k, (rpx - 256 + _eyeLookX) * k, (rpy - 256 + _eyeLookY) * k, prBase * k, k, actLid, happyJoy, lidHex, lashHex);

                        if ((actYawn || rechargeMouth) && (pk == "good" || pk == "brain"))
                        {
                            double mx = 0;
                            double my = ((isObs ? 268 : 278) - 256) * k;
                            double rxM = (actYawn ? 11.5 : 8.5) * k;
                            double ryM = (actYawn ? 15.5 : 10.5) * k;
                            dc.DrawEllipse(BrushFromHex("#2B1520"), new Pen(BrushFromHex(lashHex), Math.Max(1.2, 2.2 * k)), new Point(mx, my + 2 * k), rxM, ryM);
                            dc.DrawEllipse(BrushFromHex("#F472B6"), null, new Point(mx, my + ryM * 0.45), rxM * 0.72, ryM * 0.42);
                        }
                    };

                    Action<string> drawLiveFeet = (pk) =>
                    {
                        if (pk == "good" || pk == "brain")
                        {
                            double fLDeg = 0, fRDeg = 0, fLY = 0, fRY = 0;
                            if (isAirDragging)
                            {
                                double dng = Math.Sin(t * 14.0);
                                fLDeg = dng * 15.0; fLY = 5.0;
                                fRDeg = -dng * 15.0; fRY = 5.0;
                            }
                            else if (pk == "brain")
                            {
                                double bEnv = limbBurstEnv(t, 6.8, 0.28, 1.0);
                                double bL = Math.Max(0, Math.Sin(t * 4.6)) * bEnv, bR = Math.Max(0, Math.Sin(t * 4.6 + Math.PI)) * bEnv;
                                fLDeg = -11.5 * bL; fLY = -5.0 * bL;
                                fRDeg = 11.5 * bR;  fRY = -5.0 * bR;
                            }
                            else if (_idleActName != "none")
                            {
                                double u = Clamp(_idleActT / Math.Max(0.1, _idleActDur), 0, 1);
                                double env = Math.Sin(u * Math.PI);
                                if (_idleActName == "happy_hop")
                                {
                                    double kick = Math.Sin(u * Math.PI * 3) * env;
                                    fLDeg = -23.0 * Math.Abs(kick) - 8.0 * kick; fLY = -10.0 * env;
                                    fRDeg = 23.0 * Math.Abs(kick) - 8.0 * kick;  fRY = -10.0 * env;
                                }
                                else if (_idleActName == "wave_hello")
                                {
                                    fLDeg = -19.5 * env; fLY = -8.0 * env;
                                    fRDeg = 4.5 * Math.Sin(u * Math.PI * 6) * env;
                                }
                                else if (_idleActName == "stretch_yawn")
                                {
                                    fLDeg = 12.5 * env; fLY = 4.0 * env;
                                    fRDeg = -12.5 * env; fRY = 4.0 * env;
                                }
                                else if (_idleActName == "chase_firefly")
                                {
                                    double runL = Math.Max(0, Math.Sin(t * 16.0)), runR = Math.Max(0, Math.Sin(t * 16.0 + Math.PI));
                                    fLDeg = -19.5 * runL * env; fLY = -9.0 * runL * env;
                                    fRDeg = 19.5 * runR * env;  fRY = -9.0 * runR * env;
                                }
                                else if (_idleActName == "fluff_shake")
                                {
                                    fLDeg = Math.Sin(t * 30.0) * 16.0 * env; fLY = -5.0 * env;
                                    fRDeg = -Math.Sin(t * 30.0) * 16.0 * env; fRY = -5.0 * env;
                                }
                                else if (_idleActName == "doze_nod")
                                {
                                    double jolt = u > 0.70 ? Math.Sin(((u - 0.70) / 0.30) * Math.PI) : 0.0;
                                    fLDeg = -22.0 * jolt; fLY = -9.0 * jolt;
                                    fRDeg = 22.0 * jolt;  fRY = -9.0 * jolt;
                                }
                                else
                                {
                                    double tapL = Math.Max(0, Math.Sin(t * 7.5)), tapR = Math.Max(0, Math.Sin(t * 7.5 + Math.PI));
                                    fLDeg = -14.0 * tapL * env; fLY = -6.0 * tapL * env;
                                    fRDeg = 14.0 * tapR * env;  fRY = -6.0 * tapR * env;
                                }
                            }
                            else
                            {
                                double bEnv = limbBurstEnv(t, 6.4, 0.33, 0.8);
                                double march = Math.Sin(t * 4.2);
                                double stepL = Math.Max(0, march) * bEnv, stepR = Math.Max(0, -march) * bEnv;
                                fLDeg = -15.0 * stepL - hw * 10.0; fLY = -6.5 * stepL - hw * 3.8;
                                fRDeg = 15.0 * stepR + hw * Math.Sin(t * 9.5) * 8.0; fRY = -6.5 * stepR;
                            }
                            fLDeg=_leftFoot.Step(fLDeg-hop*17,30,dt); fRDeg=_rightFoot.Step(fRDeg+hop*13,30,dt);
                            fLY=_footY1.Step(fLY-hop*8,31,dt); fRY=_footY2.Step(fRY-hop*4,31,dt);
                            drawSprite(GetSkinSprite("footLeft"), 0, fLY, fLDeg, 212, 444, 1, 1);
                            drawSprite(GetSkinSprite("footRight"), 0, fRY, fRDeg, 300, 444, 1, 1);
                        }
                        else if (pk == "energetic")
                        {
                            double bEnv = Math.Max(limbBurstEnv(t, 5.4, 0.45, 0.4), hw);
                            double spd = 7.6 + hw * 3.4;
                            double kick = Math.Sin(t * spd) * bEnv;
                            double pumpL = (Math.Sin(t * spd) * 15.0 - 7.0) * bEnv + Math.Sin(t * 2.4) * 2.2;
                            double pumpR = (Math.Sin(t * spd + Math.PI * 0.85) * 15.0 + 7.0) * bEnv - Math.Sin(t * 2.4) * 2.2;
                            drawSprite(GetSkinSprite("energeticHandL"), -4.0 * bEnv, -Math.Abs(kick) * 5.0, pumpL, 168, 320, 1, 1);
                            drawSprite(GetSkinSprite("energeticHandR"), 4.0 * bEnv, -Math.Abs(kick) * 5.0, pumpR, 346, 304, 1, 1);
                            drawSprite(GetSkinSprite("energeticFootL"), 0, -Math.Max(0, kick) * 8.0, -17.0 * kick, 206, 408, 1, 1);
                            drawSprite(GetSkinSprite("energeticFootR"), 0, -Math.Max(0, -kick) * 8.0, -17.0 * kick, 316, 396, 1, 1);
                        }
                        else if (pk == "low")
                        {
                            double shCyc = (t % 3.8) / 3.8;
                            double shiv = shCyc < 0.22 ? Math.Sin((shCyc / 0.22) * Math.PI) * (1.0 - hw) : 0.0;
                            double pL = Math.Max(0, Math.Sin(t * 24.0)) * shiv;
                            double pR = Math.Max(0, Math.Sin(t * 24.0 + Math.PI)) * shiv;
                            drawSprite(GetSkinSprite("lowFootL"), 0, -6.5 * pL, -15.0 * pL, 212, 446, 1, 1);
                            drawSprite(GetSkinSprite("lowFootR"), 0, -6.5 * pR, 15.0 * pR, 300, 446, 1, 1);
                        }
                    };

                    Action<string> drawLiveArms = (pk) =>
                    {
                        if (pk != "good" && pk != "brain") return;
                        double bEnv = limbBurstEnv(t, 6.4, 0.33, 0.8);
                        double idleSway = Math.Sin(t * 4.2) * 12.6 * bEnv + Math.Sin(t * 1.9) * 1.8;
                        double armL = idleSway + actHandL;
                        double armR = idleSway + actHandR;
                        double ly = Math.Abs(idleSway) * -0.55 + actHandLY;
                        double ry = Math.Abs(idleSway) * -0.55 + actHandRY;

                        if (isAirDragging)
                        {
                            armL = 42.0 + Math.Sin(t * 12.0) * 9.0;
                            armR = -42.0 - Math.Sin(t * 12.0) * 9.0;
                            ly = -8.0; ry = -8.0;
                        }
                        else if (pk == "brain")
                        {
                            double awe = partEase;
                            double bSw = limbBurstEnv(t, 6.8, 0.28, 1.0);
                            armL = 103.0 * awe + (Math.Sin(t * 3.6) * 8.0 * bSw + Math.Sin(t * 1.6) * 1.8) * awe;
                            armR = -103.0 * awe - (Math.Sin(t * 3.6 + 0.7) * 8.0 * bSw + Math.Sin(t * 1.6) * 1.8) * awe;
                            ly = -14.0 * awe;
                            ry = -14.0 * awe;
                        }
                        else if (_hoverWave > 0.02 && _idleActName == "none")
                        {
                            armR = (-119.0 + Math.Sin(t * 12.5) * 20.5) * hw + armR * (1.0 - hw);
                            ry = -18.0 * hw;
                            armL = (16.0 + Math.Sin(t * 5.0) * 6.0) * hw + armL * (1.0 - hw);
                        }

                        armL=_leftArm.Step(Lerp(armL,-68,book),21,dt);
                        armR=_rightArm.Step(Lerp(armR,68,book),21,dt);
                        ly=_leftY.Step(ly-19*book,22,dt); ry=_rightY.Step(ry-19*book,22,dt);
                        double liftL = Clamp(armL / 100.0, 0, 1);
                        double liftR = Clamp(-armR / 100.0, 0, 1);
                        drawSprite(GetSkinSprite("handLeft"), -liftL * 8.0, ly * 0.45 - liftL * 10.0, armL, 160, 352, 1, 1);
                        drawSprite(GetSkinSprite("handRight"), liftR * 8.0, ry * 0.45 - liftR * 10.0, armR, 352, 352, 1, 1);
                    };

                    if (poseKey == "brain")
                    {
                        if (stage2 > 0.01)
                        {
                            double a2 = EaseOutCubic(stage2);
                            var neb = new RadialGradientBrush(Color.FromArgb((byte)(235 * a2), 224, 242, 254), Color.FromArgb(0, 129, 140, 248));
                            dc.DrawEllipse(neb, null, new Point(0, -104 * k), 148 * k, 138 * k);
                            foreach (var st in _microStars)
                            {
                                double tw = 0.4 + 0.6 * Math.Abs(Math.Sin(t * 3 + st[3]));
                                double mx = Math.Cos(st[0]) * st[1] * 68 * k;
                                double my = (-118 + Math.Sin(st[0]) * st[1] * 50) * k;
                                dc.DrawEllipse(new SolidColorBrush(Color.FromArgb((byte)(235 * tw * a2), 255, 255, 255)), null, new Point(mx, my), st[2] * k * 1.7, st[2] * k * 1.7);
                            }
                        }
                        double peelDeg = partEase * 13.0;
                        double peelSpread = partEase * 5;
                        double puff1 = 1 + stage1 * 0.04;
                        drawLiveFeet("brain");
                        drawSprite(GetSkinSprite("brainTopLeft"), -peelSpread, partEase * 2, -peelDeg, 182, 194, puff1, puff1);
                        drawSprite(GetSkinSprite("brainTopRight"), peelSpread, partEase * 2, peelDeg, 330, 194, puff1, puff1);
                        drawSprite(GetSkinSprite("brainLower"), 0, 0, 0, 256, 468, 1, 1);
                        drawLiveEyesAndMouth("brain");
                        drawLiveArms("brain");
                    }
                    else
                    {
                        drawLiveFeet(poseKey);
                        drawSprite(poseKey=="good" && softFrame!=null ? softFrame : GetSkinSprite(poseKey), 0, 0, 0, 256, 468, 1, 1);
                        if (poseKey == "good" || poseKey == "reading") drawLiveEyesAndMouth(poseKey);
                        if (poseKey == "good") {
                            if (book>.005 && _state.Skin=="obsidian") {
                                dc.PushOpacity(Smoothstep(0,.46,book));
                                dc.PushTransform(new TranslateTransform(-256*k,(-256+49*(1-book)+2*Math.Sin(2.2*t))*k));
                                dc.PushTransform(new ScaleTransform(k,k));
                                dc.PushClip(_bookClip);
                                dc.DrawImage(GetSkinSprite("reading"),new Rect(0,0,512,512));
                                dc.Pop();dc.Pop();dc.Pop();dc.Pop();
                            }
                            drawLiveArms("good");
                        }

                        if (purrAmt > 0.12 || poseKey == "energetic" || (poseKey == "low" && (_idleActName == "shy_peek" || hw > 0.15)))
                        {
                            double ba = Math.Max(purrAmt * 0.44, Math.Max(poseKey == "energetic" ? (0.18 + 0.12 * Math.Sin(t * 5.2)) : 0.0,
                                poseKey == "low" ? Math.Max(_idleActName == "shy_peek" ? 0.36 : 0.0, hw * 0.38) : 0.0));
                            var blush = new SolidColorBrush(Color.FromArgb((byte)(ba * 255), 244, 114, 182));
                            dc.DrawEllipse(blush, null, new Point(-78 * k, -16 * k), 20 * k, 11 * k);
                            dc.DrawEllipse(blush, null, new Point(78 * k, -16 * k), 20 * k, 11 * k);
                        }

                        if (poseKey == "tired" && _idleActName == "none")
                        {
                            var dotBr = new SolidColorBrush(Color.FromArgb(215, 245, 245, 247));
                            for (int i = 0; i < 3; i++)
                            {
                                double dy = Math.Sin(t * 3.2 - i * 0.7) * 5 * k;
                                dc.DrawEllipse(dotBr, null, new Point((102 + i * 24) * k, (-198 + dy) * k), 5.2 * k, 5.2 * k);
                            }
                            if (tiredSighAlpha > 0.02)
                            {
                                double sxP = (58 + tiredSighProg * 76) * k, syP = (8 - tiredSighProg * 36) * k, srP = (18 + tiredSighProg * 18) * k;
                                var sighBr = new SolidColorBrush(Color.FromArgb((byte)(tiredSighAlpha * 195), 241, 245, 249));
                                dc.DrawEllipse(sighBr, null, new Point(sxP, syP), srP, srP);
                                dc.DrawEllipse(sighBr, null, new Point(sxP + srP * 0.72, syP - srP * 0.28), srP * 0.74, srP * 0.74);
                                dc.DrawEllipse(sighBr, null, new Point(sxP - srP * 0.52, syP + srP * 0.22), srP * 0.58, srP * 0.58);
                            }
                        }

                        if (poseKey == "low" && _idleActName == "none")
                        {
                            byte ga = (byte)((0.45 + 0.55 * Math.Abs(Math.Sin(t * 5.8))) * (1.0 - hw * 0.6) * 255);
                            DrawStar(dc, -32 * k, -26 * k, 11.5 * k, ColorFromHex("#E0F2FE"), ga);
                            DrawStar(dc, 32 * k, -28 * k, 11.5 * k, ColorFromHex("#E0F2FE"), ga);
                        }

                        if (poseKey == "weak" && _idleActName == "none")
                        {
                            double soulX = (78 + Math.Sin(t * 2.1) * 14) * k;
                            double soulY = (-138 - weakSoulLift * 2.6 + Math.Cos(t * 1.9) * 8) * k;
                            var tetherPen = new Pen(new SolidColorBrush(Color.FromArgb(120, 224, 231, 255)), Math.Max(1.4, 4.4 * k)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                            DrawArcStroke(dc, tetherPen, 28 * k, -34 * k, (52 + Math.Sin(t * 3.5) * 14) * k, (-86 - weakSoulLift) * k, soulX, soulY + 18 * k);
                            var sg = new RadialGradientBrush(Color.FromArgb(230, 241, 245, 255), Color.FromArgb(0, 196, 181, 253));
                            dc.DrawEllipse(sg, null, new Point(soulX, soulY), 44 * k, 44 * k);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(238, 244, 247, 255)), null, new Point(soulX, soulY), 22 * k, 27 * k);
                            var gEye = BrushFromHex("#1E2233");
                            dc.DrawEllipse(gEye, null, new Point(soulX - 7 * k, soulY - 4 * k), 3.2 * k, 3.2 * k);
                            dc.DrawEllipse(gEye, null, new Point(soulX + 7 * k, soulY - 4 * k), 3.2 * k, 3.2 * k);
                            dc.DrawEllipse(gEye, null, new Point(soulX, soulY + 6 * k), 3.0 * k, 4.0 * k);
                            dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb(82, 254, 240, 138)), Math.Max(1.0, 2.2 * k)), new Point(-28 * k, -104 * k), 88 * k, 22 * k);
                            for (int di = 0; di < 3; di++)
                            {
                                double da = t * 2.6 + (di * Math.PI * 2.0) / 3.0;
                                DrawStar(dc, (-28 + Math.Cos(da) * 88) * k, (-104 + Math.Sin(da) * 22) * k, (15.5 + Math.Sin(da) * 3.5) * k, ColorFromHex(di == 0 ? "#FEF08A" : (di == 1 ? "#FDE68A" : "#E9D5FF")), 242);
                            }
                        }

                        if (poseKey == "depleted" && _idleActName == "none")
                        {
                            double br = (14 + (1.0 - sleepBreathPhase) * 24) * k;
                            double bx = 56 * k + br * 0.45, by = 48 * k - br * 0.35;
                            var bBr = new RadialGradientBrush
                            {
                                GradientOrigin = new Point(0.30, 0.30),
                                GradientStops = new GradientStopCollection
                                {
                                    new GradientStop(Color.FromArgb(165, 255, 255, 255), 0.0),
                                    new GradientStop(Color.FromArgb(88, 196, 181, 253), 0.55),
                                    new GradientStop(Color.FromArgb(158, 221, 214, 254), 1.0)
                                }
                            };
                            dc.DrawEllipse(bBr, new Pen(new SolidColorBrush(Color.FromArgb(205, 238, 242, 255)), Math.Max(1.2, 2.2 * k)), new Point(bx, by), br, br);
                            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(230, 255, 255, 255)), null, new Point(bx - br * 0.32, by - br * 0.32), br * 0.24, br * 0.16);
                        }
                    }

                    var ps = GetDict(_summary, "petState");
                    var secAlerts = ps != null && ps.ContainsKey("secondaryAlerts") ? ps["secondaryAlerts"] as ArrayList : null;
                    string scarfDotHex = null;
                    if (isDocked && (mood == "depleted" || mood == "weak")) scarfDotHex = "#FF7979";
                    else if (isDocked && (mood == "low" || mood == "tired")) scarfDotHex = "#F8D778";
                    else if ((poseKey == "low" || poseKey == "weak") && _idleActName == "none") scarfDotHex = poseKey == "weak" ? "#FF7979" : "#F8D778";
                    else if (secAlerts != null && secAlerts.Count > 0 && poseKey != "depleted") scarfDotHex = GetStr(secAlerts[0] as Dictionary<string, object>, "color", "#65E6B5");
                    if (!string.IsNullOrEmpty(scarfDotHex))
                    {
                        Color dCol = ColorFromHex(scarfDotHex);
                        byte pa = (byte)(140 + 115 * Math.Sin(t * 4.2));
                        double dy = poseKey == "weak" ? 142 * k : 82 * k;
                        var dg = new RadialGradientBrush(Color.FromArgb(pa, dCol.R, dCol.G, dCol.B), Color.FromArgb(0, dCol.R, dCol.G, dCol.B));
                        dc.DrawEllipse(dg, null, new Point(0, dy), 20 * k, 20 * k);
                        dc.DrawEllipse(Brushes.White, null, new Point(0, dy), 3.8 * k, 3.8 * k);
                    }

                    if (stage2 < 0.15 && mood == "confused")
                    {
                        var ft = new FormattedText("?", System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                            new Typeface("Segoe UI"), Math.Max(14, 48 * k), BrushFromHex("#F8D778"), dpi);
                        ft.SetFontWeight(FontWeights.Bold);
                        dc.DrawText(ft, new Point(-ft.Width * 0.5, (-262 + Math.Sin(t * 2.8) * 6) * k));
                    }
                    dc.Pop();
                };

                if (_morphT < 1.0 && _morphPrevPose != _morphCurPose)
                {
                    if (prevAlpha > 0.01) drawPoseLayer(_morphPrevPose, prevAlpha);
                    if (curAlpha > 0.01) drawPoseLayer(_morphCurPose, curAlpha);
                }
                else
                {
                    drawPoseLayer(_morphCurPose, 1.0);
                }
                dc.Pop(); // end petTransform

                // Un-squashed 3D Spin-Hop stardust ribbons & landing shockwave around the pet!
                if (_morphT < 1.0 && _morphKind == "spin")
                {
                    dc.PushTransform(new TranslateTransform(drawCx + actShakeX + moodShiftX, drawCy + bobY));
                    DrawMagicSpinRibbon(dc, k, _morphT, ribbonAlpha, landPulse, t, _state.Skin == "orange");
                    dc.Pop();
                }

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

        private void DrawLiveSingleEye(DrawingContext dc, double ex, double ey, double rx, double ry, double rawPx, double rawPy, double pr, double k, double actLid, bool happyJoy, string lidHex, string lashHex)
        {
            double lid = Clamp(Math.Max(actLid, _blinkProg > 0 ? Math.Sin(_blinkProg * Math.PI) : 0), 0, 1);
            var clip = new EllipseGeometry(new Point(ex, ey), rx, ry);
            dc.PushClip(clip);

            if (happyJoy)
            {
                dc.DrawRectangle(BrushFromHex(lidHex), null, new Rect(ex - rx - 3, ey - ry - 3, rx * 2 + 6, ry * 2 + 6));
                var joyPen = new Pen(BrushFromHex(lashHex), Math.Max(2.0, 5.0 * k)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                DrawArcStroke(dc, joyPen, ex - rx * 0.56, ey + ry * 0.14, ex, ey - ry * 0.42, ex + rx * 0.56, ey + ry * 0.14);
                dc.Pop();
                return;
            }

            if (lid >= 0.86)
            {
                dc.DrawRectangle(BrushFromHex(lidHex), null, new Rect(ex - rx - 3, ey - ry - 3, rx * 2 + 6, ry * 2 + 6));
                var blinkPen = new Pen(BrushFromHex(lashHex), Math.Max(1.8, 4.4 * k)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
                DrawArcStroke(dc, blinkPen, ex - rx * 0.56, ey + ry * 0.05, ex, ey + ry * 0.30, ex + rx * 0.56, ey + ry * 0.05);
                dc.Pop();
                return;
            }

            double dxE = (rawPx - ex) / Math.Max(1.0, rx - pr * 1.15);
            double dyE = (rawPy - ey) / Math.Max(1.0, ry - pr * 1.15);
            double normD = Math.Sqrt(dxE * dxE + dyE * dyE);
            double px = normD > 1.0 ? ex + (rawPx - ex) / normD : rawPx;
            double py = normD > 1.0 ? ey + (rawPy - ey) / normD : rawPy;

            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(56, 20, 18, 28)), null, new Point(px, py + pr * 0.10), pr * 1.08, pr * 1.05);
            var beadBr = new RadialGradientBrush
            {
                GradientOrigin = new Point(0.32, 0.30),
                GradientStops = new GradientStopCollection
                {
                    new GradientStop(ColorFromHex("#3C3D4E"), 0.0),
                    new GradientStop(ColorFromHex("#13141C"), 0.45),
                    new GradientStop(ColorFromHex("#06060A"), 1.0)
                }
            };
            dc.DrawEllipse(beadBr, null, new Point(px, py), pr, pr);
            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(245, 255, 255, 255)), null, new Point(px - pr * 0.30, py - pr * 0.32), pr * 0.30, pr * 0.25);
            dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(142, 224, 242, 254)), null, new Point(px + pr * 0.30, py + pr * 0.30), pr * 0.12, pr * 0.12);

            if (lid > 0.02)
            {
                double lidBot = ey - ry + (ry * 2.08) * lid;
                dc.DrawRectangle(BrushFromHex(lidHex), null, new Rect(ex - rx - 4, ey - ry - 4, rx * 2 + 8, Math.Max(0, lidBot - (ey - ry - 4))));
                var lashPen = new Pen(new SolidColorBrush(Color.FromArgb(72, 255, 255, 255)), Math.Max(1.2, 2.4 * k));
                DrawArcStroke(dc, lashPen, ex - rx, lidBot, ex, lidBot + 5 * k, ex + rx, lidBot);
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

        private static void DrawMagicSpinRibbon(DrawingContext dc, double k, double m, double ribbonAlpha, double landPulse, double t, bool isOrange)
        {
            if (ribbonAlpha <= 0.01 && landPulse <= 0.01) return;
            Color c1 = ColorFromHex(isOrange ? "#FDE68A" : "#C4B5FD");
            Color c2 = ColorFromHex(isOrange ? "#FDBA74" : "#BAE6FD");
            if (ribbonAlpha > 0.01)
            {
                double spinAng = m * Math.PI * 2.8;
                for (int r = 0; r < 2; r++)
                {
                    Color rc = r == 0 ? c1 : c2;
                    byte ra = (byte)((r == 0 ? 205 : 155) * ribbonAlpha);
                    double rx = (162 - r * 22) * k, ry = (44 - r * 8) * k, oy = (r == 0 ? -18 : 26) * k;
                    double startA = spinAng + r * Math.PI;
                    var fig = new PathFigure();
                    for (int s = 0; s <= 12; s++)
                    {
                        double a = startA + (s / 12.0) * Math.PI * 0.85;
                        Point pt = new Point(Math.Cos(a) * rx, oy + Math.Sin(a) * ry);
                        if (s == 0) fig.StartPoint = pt;
                        else fig.Segments.Add(new LineSegment(pt, true));
                    }
                    dc.PushTransform(new RotateTransform((r == 0 ? -14 : 12) + Math.Sin(spinAng) * 8));
                    dc.DrawGeometry(null, new Pen(new SolidColorBrush(Color.FromArgb(ra, rc.R, rc.G, rc.B)), (r == 0 ? 4.0 : 2.6) * k) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round }, new PathGeometry(new[] { fig }));
                    dc.Pop();
                }
                for (int i = 0; i < 6; i++)
                {
                    double a = spinAng * 1.15 + (i * Math.PI * 2.0) / 6.0;
                    double sx = Math.Cos(a) * (128 + (i % 2) * 34) * k;
                    double sy = Math.Sin(a) * (56 + (i % 3) * 18) * k - 10 * k;
                    double sz = (4.2 + (i % 3) * 1.8) * k * (0.7 + 0.3 * Math.Sin(t * 14 + i));
                    DrawStar(dc, sx, sy, sz, i % 2 == 0 ? Colors.White : c1, (byte)(240 * ribbonAlpha));
                }
            }
            if (landPulse > 0.02)
            {
                double prog = Clamp((m - 0.78) / 0.22, 0, 1);
                byte la = (byte)((1.0 - prog) * 148);
                dc.DrawEllipse(null, new Pen(new SolidColorBrush(Color.FromArgb(la, c1.R, c1.G, c1.B)), 2.5 * k * (1.0 - prog * 0.5)),
                    new Point(0, 214 * k), (95 + prog * 115) * k, (22 + prog * 20) * k);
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
            string focusCur = CurrentFocusTarget();
            var planetOpts = new List<Tuple<string, string>>();
            var curPlanets = CurrentPlanets();
            if (curPlanets != null)
            {
                foreach (var obj in curPlanets)
                {
                    var d = obj as Dictionary<string, object>;
                    if (d == null) continue;
                    string pid = GetStr(d, "id", GetStr(d, "provider", ""));
                    string sl = GetStr(d, "shortLabel", GetStr(d, "label", pid));
                    planetOpts.Add(Tuple.Create(sl, pid));
                }
            }

            var win = new AppleMenuWindow(this, wa, sx, sy, statusBadge, focusCur, planetOpts);
            win.Closed += (s2, e2) => { if (_appleMenu == win) _appleMenu = null; };
            _appleMenu = win;
            win.Show();
            win.Activate();
        }

        private static string MoodLabelCn(string m)
        {
            if (m == "reading") return "专注阅读";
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
        internal void MenuSetSkin(string sk)
        {
            _state.Skin = (sk == "obsidian") ? "obsidian" : "orange";
            SaveState();
            SpawnBurst(_petCenterX, _petCenterY - _state.PetSize * 0.25, ColorFromHex(_state.Skin == "orange" ? "#FB923C" : "#A78BFA"), 8, "star");
            Task.Run(() =>
            {
                try
                {
                    using (var wc = new WebClient { Encoding = Encoding.UTF8 })
                    {
                        wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                        wc.UploadString(_serverUrl + "/api/config?t=" + DateTime.UtcNow.Ticks, "PUT", "{\"pet\":{\"skin\":\"" + _state.Skin + "\"}}");
                    }
                }
                catch { }
            });
        }
        internal void MenuDockEdge(string edge) { DockToEdge(edge); }
        internal void MenuPlayAction(string name) {
            if (_isOpen) SetOpen(false);
            _sequence.Clear();
            if (name=="soft") {
                _demo=-20;
                _sequence.Enqueue("happy_hop");
                _sequence.Enqueue("fluff_shake");
                _sequence.Enqueue("adjust_scarf");
                StartIdleAction("curious_look");
                _nextIdleActSec=_clock.Elapsed.TotalSeconds+14;
                return;
            }
            if (name=="flow") {
                _demo=-20;
                _sequence.Enqueue("wave_hello");
                _sequence.Enqueue("shy_peek");
                StartIdleAction("read_book");
                _nextIdleActSec=_clock.Elapsed.TotalSeconds+15;
                return;
            }
            if (name=="live_preview") {
                _idleActName="none";
                _demo=_clock.Elapsed.TotalSeconds;
                _nextIdleActSec=_demo+9;
                return;
            }
            _demo=-20;
            StartIdleAction(name);
        }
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
            menu.Items.Add("毛发与围巾", null, (s, e) => Dispatcher.Invoke(() => MenuPlayAction("soft")));
            menu.Items.Add("连续动作", null, (s, e) => Dispatcher.Invoke(() => MenuPlayAction("flow")));
            menu.Items.Add("灵动演示", null, (s, e) => Dispatcher.Invoke(() => MenuPlayAction("live_preview")));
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

        private int _refreshId, _appliedRefreshId;
        private void FetchSummaryAsync()
        {
            int requestId = Interlocked.Increment(ref _refreshId);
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
                        Dispatcher.Invoke(() =>
                        {
                            if (requestId <= _appliedRefreshId) return;
                            _appliedRefreshId = requestId;
                            OnSummaryReceived(parsed);
                        });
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
                    string key = GetStr(p, "id", GetStr(p, "provider", ""));
                    string label = GetStr(p, "shortLabel", GetStr(p, "label", key));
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
                        }
                    }
                }
            }
            _summary = parsed;
            var petCfg = GetDict(parsed, "pet");
            string srvSkin = GetStr(petCfg, "skin", "");
            if (srvSkin == "orange" || srvSkin == "obsidian") _state.Skin = srvSkin;
            if (_isOpen) BuildGalaxyCards();
        }

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);

        private static string ForegroundProvider()
        {
            int pid;
            if (GetWindowThreadProcessId(GetForegroundWindow(), out pid) == 0) return null;
            try
            {
                using (var proc = Process.GetProcessById(pid))
                {
                    switch (proc.ProcessName.ToLowerInvariant())
                    {
                        case "antigravity": return "antigravity";
                        case "codex": return "codex";
                        case "chatgpt":
                            if (proc.MainModule.FileName.IndexOf(@"\OpenAI.Codex_", StringComparison.OrdinalIgnoreCase) >= 0)
                                return "codex";
                            break;
                    }
                }
            }
            catch (Exception) { return null; }
            return null;
        }

        internal void ToggleFollow()
        {
            _state.FollowApp = !_state.FollowApp;
            SaveState();
        }

        private string _pendingFocus;
        private bool _writingFocus;
        private DateTime _retryAfter;

        private DateTime _loginStamp;
        private string _lastLogin;

        private string ReadAgyLogin()
        {
            string path = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "Antigravity", "app_storage.json");
            try
            {
                DateTime stamp = File.GetLastWriteTimeUtc(path);
                if (stamp == _loginStamp) return _lastLogin;
                using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(file))
                {
                    var storage = new JavaScriptSerializer { MaxJsonLength = 16777216 }
                        .Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                    _lastLogin = GetStr(storage, "agy.onboarding.lastLoginUsername", "").Trim();
                    _loginStamp = stamp;
                    return _lastLogin;
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            return null;
        }

        private static string FindAgyPlanet(ArrayList planets, string login)
        {
            if (string.IsNullOrWhiteSpace(login)) return null;
            foreach (var item in planets)
            {
                var p = item as Dictionary<string, object>;
                if (GetStr(p, "provider", "") != "antigravity" || !p.ContainsKey("accounts")) continue;
                var accounts = p["accounts"] as ArrayList;
                if (accounts == null) continue;
                foreach (var account in accounts)
                {
                    string email = GetStr(account as Dictionary<string, object>, "fullName", "").Trim();
                    if (string.Equals(email, login.Trim(), StringComparison.OrdinalIgnoreCase))
                        return GetStr(p, "id", null);
                }
            }
            return null;
        }

        private void FollowForeground()
        {
            if (!_state.FollowApp || _writingFocus || _summary == null || DateTime.UtcNow < _retryAfter) return;
            var planets = CurrentPlanets();
            if (planets == null) return;
            string provider = ForegroundProvider();
            if (provider == null) return;
            string current = CurrentFocusTarget(), best = null;
            if (provider == "antigravity")
            {
                best = FindAgyPlanet(planets, ReadAgyLogin());
                if (best != null && best != current) SetFocusProviderAsync(best, true);
                return;
            }
            int score = -1;
            foreach (var item in planets)
            {
                var p = item as Dictionary<string, object>;
                if (p == null || GetStr(p, "provider", "") != provider) continue;
                string id = GetStr(p, "id", "");
                bool active = p.ContainsKey("isActiveNow") && object.Equals(true, p["isActiveNow"]);
                int rank = (active ? 2 : 0) + (id == current ? 1 : 0);
                if (id.Length > 0 && rank > score) { best = id; score = rank; }
            }
            if (best != null && best != current) SetFocusProviderAsync(best, true);
        }

        private async void SetFocusProviderAsync(string focus, bool automatic = false)
        {
            if (!automatic && _state.FollowApp) ToggleFollow();
            _overrideMood = "live";
            _pendingFocus = focus;
            if (_writingFocus) return;
            _writingFocus = true;
            try
            {
                while (_pendingFocus != null)
                {
                    string body = _json.Serialize(new { pet = new { focusProvider = _pendingFocus } });
                    _pendingFocus = null;
                    try
                    {
                        using (var wc = new WebClient { Encoding = Encoding.UTF8 })
                        {
                            wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                            await wc.UploadStringTaskAsync(new Uri(_serverUrl + "/api/config"), "PUT", body);
                        }
                    }
                    catch (WebException) { }
                }
            }
            finally
            {
                _writingFocus = false;
                _retryAfter = DateTime.UtcNow.AddSeconds(2);
                FetchSummaryAsync();
            }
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
        private readonly List<Tuple<string, string>> _planetOpts;
        private bool _actionsExpanded;
        private bool _moodsExpanded;
        private readonly StackPanel _body = new StackPanel();
        private readonly ScaleTransform _popScale = new ScaleTransform(0.93, 0.93);
        private bool _closing;

        public AppleMenuWindow(PetWindow owner, Rect workArea, double sx, double sy, string statusBadge, string focusCur, List<Tuple<string, string>> planetOpts)
        {
            _owner = owner;
            _workArea = workArea;
            _anchorX = sx;
            _anchorY = sy;
            _statusBadge = statusBadge;
            _focusCur = focusCur;
            _planetOpts = planetOpts ?? new List<Tuple<string, string>>();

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
            AddSectionLabel("毛色外观");
            _body.Children.Add(MakeSegmented(new[]
            {
                Tuple.Create("🍊 活力橘", "orange"),
                Tuple.Create("🖤 曜石黑", "obsidian")
            }, st.Skin, v => { _owner.MenuSetSkin(v); RebuildContent(); }));

            AddSectionLabel("边缘扒屏", 8);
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

            _body.Children.Add(MakeAppleToggleRow("自动跟随前台应用", st.FollowApp, () => { _owner.ToggleFollow(); RebuildContent(); }));
            AddSectionLabel("关注星体（太阳 / 账号行星）", 8);
            _body.Children.Add(MakeSegmented(new[]
            {
                Tuple.Create("按活跃度", "auto"),
                Tuple.Create("☀ 全部", "all")
            }, _focusCur, v => { _focusCur = v; _owner.MenuSetFocus(v); RebuildContent(); }));
            if (_planetOpts.Count > 0)
            {
                var pg = new System.Windows.Controls.Primitives.UniformGrid { Columns = 2, Margin = new Thickness(0, 4, 0, 0) };
                foreach (var po in _planetOpts)
                {
                    string key = po.Item2;
                    pg.Children.Add(MakeMiniPill(po.Item1, string.Equals(_focusCur, key, StringComparison.OrdinalIgnoreCase), () =>
                    {
                        _focusCur = key;
                        _owner.MenuSetFocus(key);
                        RebuildContent();
                    }, HorizontalAlignment.Center));
                }
                _body.Children.Add(pg);
            }

            // Inline Apple Disclosure Accordions (mutually exclusive & balanced 2-col 12 pills!)
            AddDivider();
            _body.Children.Add(MakeDisclosureHeader("趣味动作与提醒", _actionsExpanded, () => { _actionsExpanded = !_actionsExpanded; if (_actionsExpanded) _moodsExpanded = false; RebuildContent(); }));
            if (_actionsExpanded)
            {
                var ag = new System.Windows.Controls.Primitives.UniformGrid { Columns = 3, Margin = new Thickness(0, 4, 0, 4) };
                var acts = new[]
                {
                    Tuple.Create("毛发与围巾", "soft"),
                    Tuple.Create("连续动作", "flow"),
                    Tuple.Create("灵动演示", "live_preview"),
                    Tuple.Create("📖 捧书", "read_book"),
                    Tuple.Create("欢呼招呼", "wave_hello"),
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
                    Tuple.Create("📖 专注阅读", "reading"),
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
