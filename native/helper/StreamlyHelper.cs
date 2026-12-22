// StreamlyHelper: небольшой помощник Streamly для того, чего нет в Electron.
//  - громкость трансляции (сессия звука процесса Moonlight);
//  - курсор на другой монитор, фокус и положение окна Moonlight;
//  - маршрутизация звука хоста: Discord мимо трансляции (как «Echo Cancelling» в Parsec);
//  - горячие клавиши Streamly (перехват клавиатуры, который работает и когда Moonlight захватил клавиши);
//  - окна Streamly поверх игры;
//  - геймпады так, как их видит Moonlight (SDL3), и сырые кнопки для мастера раскладки;
//  - какие кодеки видеокарта декодирует аппаратно (выбор H.264, HEVC или AV1).
//
// Собирается компилятором C# из .NET Framework 4 (есть в каждой Windows 10/11): scripts/build-helper.mjs.
// Протокол: по строке JSON на команду в stdin, по строке JSON на ответ или событие в stdout.
// Когда stdin закрывается (Streamly завершился), помощник возвращает маршрутизацию звука и выходит.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Streamly
{
    static class Program
    {
        static readonly object OutLock = new object();
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        static readonly KeyHook Keys = new KeyHook();
        /** Команды, которые выполняются в своём потоке. */
        static readonly string[] Slow = { "moveToScreen", "setFullscreen", "gpus", "decoders", "pads", "padState", "padClose" };

        public static void Emit(Dictionary<string, object> msg)
        {
            lock (OutLock)
            {
                string line = Json.Serialize(msg);
                Console.Out.WriteLine(line);
                Console.Out.Flush();
            }
        }

        public static void Log(string text)
        {
            var m = new Dictionary<string, object>();
            m["event"] = "log";
            m["text"] = text;
            Emit(m);
        }

        [MTAThread]
        static int Main(string[] args)
        {
            Native.MakeDpiAware();
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            var router = new AudioRouter();
            var ready = new Dictionary<string, object>();
            ready["event"] = "ready";
            ready["version"] = 1;
            Emit(ready);

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                line = line.Trim().TrimStart((char)0xFEFF);
                if (line.Length == 0) continue;
                object id = null;
                var reply = new Dictionary<string, object>();
                try
                {
                    var cmd = Json.Deserialize<Dictionary<string, object>>(line);
                    cmd.TryGetValue("id", out id);
                    string name = Str(cmd, "cmd");
                    if (Array.IndexOf(Slow, name) >= 0)
                    {
                        // Перенос и смена вида окна ждут Moonlight несколько секунд, WMI, SDL и Direct3D тоже бывают
                        // долгими: в своём потоке, чтобы громкость и меню поверх игры не стояли за ними в очереди.
                        object asyncId = id;
                        var t = new Thread(() =>
                        {
                            var r = new Dictionary<string, object>();
                            try
                            {
                                r["result"] = Handle(cmd, router);
                                r["ok"] = true;
                            }
                            catch (Exception e)
                            {
                                r["ok"] = false;
                                r["error"] = e.Message;
                            }
                            r["id"] = asyncId;
                            Emit(r);
                        });
                        t.IsBackground = true;
                        t.Start();
                        continue;
                    }
                    reply["result"] = Handle(cmd, router);
                    reply["ok"] = true;
                }
                catch (Exception e)
                {
                    reply["ok"] = false;
                    reply["error"] = e.Message;
                }
                reply["id"] = id;
                Emit(reply);
            }
            router.Shutdown();
            return 0;
        }

        static object Handle(Dictionary<string, object> c, AudioRouter router)
        {
            string cmd = Str(c, "cmd");
            switch (cmd)
            {
                case "ping":
                    return "pong";
                case "volume":
                    return CoreAudio.SetProcessVolume(Int(c, "pid"), (float)Num(c, "level"));
                case "windowRect":
                    {
                        IntPtr h = Native.MainWindow(Int(c, "pid"));
                        if (h == IntPtr.Zero) return null;
                        Native.RECT r;
                        Native.GetWindowRect(h, out r);
                        return Rect(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
                    }
                case "focus":
                    {
                        IntPtr h = Native.MainWindow(Int(c, "pid"));
                        return h != IntPtr.Zero && Native.Activate(h);
                    }
                case "cursorToOtherScreen":
                    return CursorToOtherScreen(Int(c, "pid"));
                case "windowInfo":
                    {
                        // Окно трансляции: где оно и закрывает ли свой монитор целиком (полный экран или «без рамки»).
                        IntPtr h = Native.MainWindow(Int(c, "pid"));
                        return h == IntPtr.Zero ? null : WindowInfo(h);
                    }
                case "moveToScreen":
                    lock (WindowOp) return MoveToScreen(Int(c, "pid"), new Rectangle(Int(c, "x"), Int(c, "y"), Int(c, "width"), Int(c, "height")));
                case "setFullscreen":
                    lock (WindowOp)
                    {
                        // Окно ↔ полный экран сочетанием Moonlight (Ctrl+Alt+Shift+X), без перезапуска трансляции.
                        IntPtr h = Native.MainWindow(Int(c, "pid"));
                        if (h == IntPtr.Zero) return null;
                        ToggleFull(Int(c, "pid"), Bool(c, "full"));
                        h = Native.MainWindow(Int(c, "pid"));
                        return h == IntPtr.Zero ? null : WindowInfo(h);
                    }
                case "screens":
                    {
                        var list = new List<object>();
                        foreach (Screen s in Screen.AllScreens)
                        {
                            var d = Rect(s.Bounds.X, s.Bounds.Y, s.Bounds.Width, s.Bounds.Height);
                            d["name"] = s.DeviceName;
                            d["primary"] = s.Primary;
                            list.Add(d);
                        }
                        return list;
                    }
                case "devices":
                    return CoreAudio.ListRenderDevices();
                case "netInfo":
                    return NetInfo();
                case "gpus":
                    {
                        // Видеокарты ПК: чтобы заметить, что видео кодирует встроенная графика, а не дискретная.
                        var names = new List<object>();
                        using (var q = new System.Management.ManagementObjectSearcher("SELECT Name FROM Win32_VideoController"))
                        {
                            foreach (System.Management.ManagementObject o in q.Get())
                            {
                                object n = o["Name"];
                                if (n != null) names.Add(n.ToString());
                                o.Dispose();
                            }
                        }
                        return names;
                    }
                case "sendKeys":
                    {
                        // Сочетание клавиш окну процесса (например, статистика Moonlight: Ctrl+Alt+Shift+S).
                        IntPtr h = Native.MainWindow(Int(c, "pid"));
                        if (h == IntPtr.Zero || !Native.Activate(h)) return false;
                        Thread.Sleep(120);
                        return Native.SendCombo(Strings(c, "keys"));
                    }
                case "xinput":
                    // Геймпады XInput на этом ПК (у хоста — в том числе виртуальные геймпады игроков): номер слота,
                    // подключён ли и нажато ли сейчас что-нибудь (для «какой геймпад мой»).
                    return Native.XInputSlots();
                case "hung":
                    {
                        // Окно процесса не отвечает (Windows считает окно зависшим через 5 с без обработки сообщений).
                        // Видимость не проверяем: зависшее окно Windows прячет за «призраком».
                        return Native.AnyHungWindow(Int(c, "pid"));
                    }
                case "hotkeys":
                    // Сочетания «id:vk:mods» (mods: 1 Ctrl, 2 Alt, 4 Shift, 8 Win); пустой список снимает перехват.
                    Keys.Set(Strings(c, "combos"));
                    return true;
                case "raise":
                    return Native.Raise(new IntPtr((long)Num(c, "hwnd")), Bool(c, "activate"));
                case "pads":
                    return SdlPads.List(Str(c, "sdl"), Str(c, "db"), Strings(c, "mappings"));
                case "padState":
                    return SdlPads.State(Str(c, "sdl"), Str(c, "db"), Str(c, "guid"));
                case "padClose":
                    return SdlPads.Close();
                case "decoders":
                    return VideoDecoders.Query();
                case "router":
                    router.Configure(Bool(c, "enabled"), Bool(c, "monitor"), Bool(c, "excludeChat"), Strings(c, "chatApps"), Strings(c, "virtualNames"));
                    return router.Snapshot();
                case "routerState":
                    return router.Snapshot();
                case "appDevice":
                    {
                        // Для диагностики: закрепить вывод процесса за устройством (пустой device — сбросить).
                        string device = Str(c, "device");
                        int hr;
                        string err = PolicyConfig.SetAppDevice(Int(c, "pid"), device.Length > 0 ? device : null, out hr);
                        if (err != null) throw new Exception(err);
                        return true;
                    }
                default:
                    throw new ArgumentException("unknown command: " + cmd);
            }
        }

        /** Сетевые адаптеры: тип (Wi-Fi или кабель), адреса, шлюз и счётчики байт. */
        static object NetInfo()
        {
            var list = new List<object>();
            foreach (System.Net.NetworkInformation.NetworkInterface ni in System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != System.Net.NetworkInformation.OperationalStatus.Up) continue;
                if (ni.NetworkInterfaceType == System.Net.NetworkInformation.NetworkInterfaceType.Loopback) continue;
                var props = ni.GetIPProperties();
                var addrs = new List<object>();
                foreach (var a in props.UnicastAddresses)
                {
                    if (a.Address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork) addrs.Add(a.Address.ToString());
                }
                bool gateway = false;
                foreach (var g in props.GatewayAddresses)
                {
                    if (g.Address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork && !g.Address.Equals(System.Net.IPAddress.Any)) gateway = true;
                }
                var stats = ni.GetIPStatistics();
                var d = new Dictionary<string, object>();
                d["name"] = ni.Name;
                d["description"] = ni.Description;
                d["wifi"] = ni.NetworkInterfaceType == System.Net.NetworkInformation.NetworkInterfaceType.Wireless80211;
                d["addresses"] = addrs;
                d["gateway"] = gateway;
                d["speedMbps"] = ni.Speed > 0 ? ni.Speed / 1000000 : 0;
                d["sent"] = stats.BytesSent;
                d["received"] = stats.BytesReceived;
                list.Add(d);
            }
            return list;
        }

        /** Курсор в центр другого монитора; фокус — окну под курсором, чтобы Moonlight отпустил мышь. */
        static object CursorToOtherScreen(int pid)
        {
            Screen[] all = Screen.AllScreens;
            if (all.Length < 2) return false;
            Screen current = Screen.PrimaryScreen;
            IntPtr h = Native.MainWindow(pid);
            if (h != IntPtr.Zero)
            {
                Native.RECT r;
                Native.GetWindowRect(h, out r);
                current = Screen.FromRectangle(new Rectangle(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top));
            }
            Screen target = null;
            foreach (Screen s in all)
            {
                if (s.DeviceName == current.DeviceName) continue;
                if (target == null || s.Primary) target = s;
            }
            if (target == null) return false;
            int x = target.Bounds.X + target.Bounds.Width / 2;
            int y = target.Bounds.Y + target.Bounds.Height / 2;
            Native.SetCursorPos(x, y);
            IntPtr under = Native.WindowUnder(x, y);
            if (under == IntPtr.Zero || Native.ProcessOf(under) == pid) under = Native.GetShellWindow();
            if (under != IntPtr.Zero) Native.Activate(under);
            return true;
        }

        /** Окно закрывает монитор целиком (с точностью до пары пикселей): полный экран или «без рамки». */
        static bool Covers(Native.RECT r, Rectangle m)
        {
            return Math.Abs(r.Left - m.Left) <= 2 && Math.Abs(r.Top - m.Top) <= 2 && Math.Abs(r.Right - m.Right) <= 2 && Math.Abs(r.Bottom - m.Bottom) <= 2;
        }

        static bool IsFull(IntPtr h)
        {
            if (Native.IsIconic(h)) return false;
            Native.RECT r;
            Native.GetWindowRect(h, out r);
            return Covers(r, Screen.FromHandle(h).Bounds);
        }

        static Dictionary<string, object> WindowInfo(IntPtr h)
        {
            Native.RECT r;
            Native.GetWindowRect(h, out r);
            var d = Rect(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
            d["full"] = IsFull(h);
            d["iconic"] = Native.IsIconic(h);
            Rectangle m = Screen.FromHandle(h).Bounds;
            d["screen"] = Rect(m.X, m.Y, m.Width, m.Height);
            return d;
        }

        /**
         * Окно трансляции в полный экран или в окно: Moonlight переключает это сочетанием Ctrl+Alt+Shift+X
         * (в тот полный экран, с которым запущен: эксклюзивный или «без рамки»). Ждём, пока окно сменит вид.
         */
        static bool ToggleFull(int pid, bool wantFull)
        {
            IntPtr h = Native.MainWindow(pid);
            if (h == IntPtr.Zero) return false;
            if (Native.IsIconic(h)) Native.Restore(h);
            if (IsFull(h) == wantFull) return true;
            Native.RECT before;
            Native.GetWindowRect(h, out before);
            for (int attempt = 0; attempt < 2; attempt++)
            {
                if (!Native.Activate(h))
                {
                    Thread.Sleep(80);
                    Native.Activate(h);
                }
                Thread.Sleep(120);
                Native.SendCombo(new[] { "ctrl", "alt", "shift", "x" });
                // Эксклюзивный полный экран переключает режим монитора: это бывает и дольше 2 секунд. Повторяем
                // сочетание, только если окно за полторы секунды совсем не сдвинулось (нажатие не дошло): иначе
                // второе нажатие вернуло бы первое.
                bool moved = false;
                for (int i = 0; i < 120; i++)
                {
                    Thread.Sleep(50);
                    h = Native.MainWindow(pid);
                    if (h == IntPtr.Zero) return false;
                    if (IsFull(h) == wantFull)
                    {
                        // Moonlight после смены вида пересоздаёт вывод картинки: даём ему закончить.
                        Thread.Sleep(200);
                        return true;
                    }
                    Native.RECT now;
                    Native.GetWindowRect(h, out now);
                    if (now.Left != before.Left || now.Top != before.Top || now.Right != before.Right || now.Bottom != before.Bottom || Native.IsIconic(h)) moved = true;
                    if (!moved && i == 30) break;
                }
                if (moved) return IsFull(h) == wantFull;
            }
            return false;
        }

        /** Перенос и смена вида окна — по одной за раз: два потока не нажимают сочетания одному окну. */
        static readonly object WindowOp = new object();

        /**
         * Перенос окна трансляции на другой монитор. В полном экране окно нельзя просто сдвинуть: SDL держит его
         * на своём мониторе. Поэтому: в окно (сочетанием Moonlight), сдвинуть на середину нужного монитора,
         * снова в полный экран — SDL разворачивает окно на том мониторе, где оно сейчас.
         */
        static object MoveToScreen(int pid, Rectangle target)
        {
            IntPtr h = Native.MainWindow(pid);
            if (h == IntPtr.Zero) return null;
            if (Native.IsIconic(h)) Native.Restore(h);
            Screen to = Screen.FromRectangle(target);
            if (Screen.FromHandle(h).DeviceName == to.DeviceName) return WindowInfo(h);
            bool full = IsFull(h);
            bool windowed = !full || ToggleFull(pid, false);
            h = Native.MainWindow(pid);
            if (h == IntPtr.Zero) return null;
            if (windowed)
            {
                Native.RECT r;
                Native.GetWindowRect(h, out r);
                Rectangle wa = to.WorkingArea;
                int w = Math.Min(r.Right - r.Left, wa.Width);
                int hh = Math.Min(r.Bottom - r.Top, wa.Height);
                Native.Place(h, wa.X + (wa.Width - w) / 2, wa.Y + (wa.Height - hh) / 2, w, hh);
                Thread.Sleep(250);
                if (full) ToggleFull(pid, true);
            }
            else
            {
                // Сочетание не сработало: двигаем окно «без рамки» прямо на весь нужный монитор.
                Native.Place(h, to.Bounds.X, to.Bounds.Y, to.Bounds.Width, to.Bounds.Height);
                Thread.Sleep(250);
            }
            h = Native.MainWindow(pid);
            return h == IntPtr.Zero ? null : WindowInfo(h);
        }

        static Dictionary<string, object> Rect(int x, int y, int w, int h)
        {
            var d = new Dictionary<string, object>();
            d["x"] = x;
            d["y"] = y;
            d["width"] = w;
            d["height"] = h;
            return d;
        }

        static string Str(Dictionary<string, object> c, string k)
        {
            object v;
            return c.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : "";
        }

        static int Int(Dictionary<string, object> c, string k)
        {
            object v;
            if (!c.TryGetValue(k, out v) || v == null) throw new ArgumentException("missing " + k);
            return Convert.ToInt32(v);
        }

        static double Num(Dictionary<string, object> c, string k)
        {
            object v;
            if (!c.TryGetValue(k, out v) || v == null) throw new ArgumentException("missing " + k);
            return Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture);
        }

        static bool Bool(Dictionary<string, object> c, string k)
        {
            object v;
            return c.TryGetValue(k, out v) && v is bool && (bool)v;
        }

        static string[] Strings(Dictionary<string, object> c, string k)
        {
            object v;
            var list = new List<string>();
            if (c.TryGetValue(k, out v) && v is System.Collections.ArrayList)
            {
                foreach (object o in (System.Collections.ArrayList)v)
                {
                    if (o is string) list.Add((string)o);
                }
            }
            return list.ToArray();
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Маршрутизация звука хоста.
    //
    // Apollo захватывает звук целиком с одного устройства. Чтобы друзья не слышали в трансляции
    // голосовой чат (и собственный голос), Streamly просит Moonlight не оставлять звук на хосте:
    // Apollo делает устройством по умолчанию виртуальные колонки (Steam Streaming Speakers) и
    // захватывает их. Помощник:
    //  - закрепляет Discord за настоящими колонками хоста (настройка Windows «звук приложения»),
    //    поэтому Discord не попадает в трансляцию, а хост его слышит. Закрепление ставится заранее,
    //    пока хостинг включён и об этом просит хоть один игрок, и снимается, когда хостинг выключен;
    //  - на время трансляции повторяет звук виртуальных колонок на настоящие (monitor), чтобы хост слышал игру.
    // Когда трансляция заканчивается, Apollo возвращает устройство по умолчанию, и повтор останавливается.
    // ---------------------------------------------------------------------------------------------
    sealed class AudioRouter
    {
        readonly object sync = new object();
        bool enabled, monitor, excludeChat;
        string[] chatApps = new string[0];
        string[] virtualNames = new string[0];
        Thread thread;
        volatile bool stopping;

        string physicalId, virtualId, lastError;
        /** Ошибка перенаправления Discord: своя, чтобы успешная попытка её снимала. */
        string chatError;
        bool active, monitoring;
        readonly Dictionary<int, bool> routedPids = new Dictionary<int, bool>();
        /** Устройство, за которым закреплён Discord: сменились настоящие колонки — закрепляем заново. */
        string routedDevice;
        LoopbackBridge bridge;
        /** Повтор звука не запускается (колонки заняты другой программой): следующая попытка с растущей паузой. */
        int bridgeFails;
        bool bridgeFailed;
        DateTime bridgeStarted = DateTime.MinValue;
        DateTime nextBridge = DateTime.MinValue;
        readonly AutoResetEvent wake = new AutoResetEvent(false);
        string lastSnapshot = "";
        DateTime nextDeviceScan = DateTime.MinValue;
        DateTime nextProcessScan = DateTime.MinValue;

        public void Configure(bool enabled, bool monitor, bool excludeChat, string[] chatApps, string[] virtualNames)
        {
            lock (sync)
            {
                this.enabled = enabled;
                this.monitor = monitor;
                this.excludeChat = excludeChat;
                this.chatApps = chatApps;
                if (virtualNames.Length > 0) this.virtualNames = virtualNames;
                // Сразу ищем виртуальные колонки, чтобы ответ на команду уже говорил, доступна ли маршрутизация.
                try
                {
                    virtualId = CoreAudio.FindRenderDevice(this.virtualNames);
                }
                catch (Exception e)
                {
                    lastError = e.Message;
                }
                nextDeviceScan = DateTime.UtcNow.AddSeconds(5);
                nextProcessScan = DateTime.MinValue;
                if (thread == null)
                {
                    // Закрепления от прошлого запуска (если Streamly упал) больше не нужны.
                    ClearChatRouting(true);
                    thread = new Thread(Loop);
                    thread.IsBackground = true;
                    thread.Start();
                }
                wake.Set();
            }
        }

        public Dictionary<string, object> Snapshot()
        {
            lock (sync)
            {
                var d = new Dictionary<string, object>();
                d["enabled"] = enabled;
                d["virtualFound"] = virtualId != null;
                d["virtualName"] = virtualId != null ? CoreAudio.FriendlyName(virtualId) : null;
                d["active"] = active;
                d["monitoring"] = monitoring;
                d["chatExcluded"] = routedPids.Count > 0;
                d["error"] = chatError ?? lastError;
                return d;
            }
        }

        void Loop()
        {
            while (!stopping)
            {
                try
                {
                    Tick();
                }
                catch (Exception e)
                {
                    lock (sync) lastError = e.Message;
                }
                bool idle;
                try
                {
                    PublishIfChanged();
                }
                catch (Exception e)
                {
                    Program.Log("router: " + e.Message);
                }
                // Хостинг выключен — следить не за чем: новая команда разбудит раньше.
                lock (sync) idle = !enabled && bridge == null && routedPids.Count == 0;
                wake.WaitOne(idle ? 5000 : 400);
            }
        }

        void Tick()
        {
            bool en, mon, ex;
            lock (sync)
            {
                en = enabled;
                mon = monitor;
                ex = excludeChat;
            }
            if (DateTime.UtcNow >= nextDeviceScan)
            {
                string found = CoreAudio.FindRenderDevice(virtualNames);
                lock (sync) virtualId = found;
                nextDeviceScan = DateTime.UtcNow.AddSeconds(5);
            }
            string def = CoreAudio.DefaultRenderId();
            bool isVirtual = def != null && def == virtualId;
            if (def != null && !isVirtual) physicalId = def;
            if (isVirtual && physicalId == null) physicalId = CoreAudio.FirstRenderDeviceExcept(virtualId);

            bool nowActive = en && isVirtual && physicalId != null;
            lock (sync) active = nowActive;

            // Повтор виртуальных колонок на настоящие.
            bool wantMonitor = nowActive && mon;
            DateTime now = DateTime.UtcNow;
            bool otherDevice = bridge != null && (bridge.Source != virtualId || bridge.Target != physicalId);
            if (wantMonitor && (bridge == null || otherDevice || (bridge.Finished && now >= nextBridge)))
            {
                if (bridge != null) bridge.Stop();
                if (otherDevice) bridgeFails = 0;
                bridge = new LoopbackBridge(virtualId, physicalId);
                bridge.Start();
                bridgeStarted = now;
                bridgeFailed = false;
            }
            else if (!wantMonitor && bridge != null)
            {
                bridge.Stop();
                bridge = null;
                bridgeFails = 0;
            }
            bool running = bridge != null && !bridge.Finished;
            if (bridge != null && bridge.Finished && !bridgeFailed)
            {
                // 1, 2, 4 … 30 с: колонки, занятые другой программой, не заставляют пробовать несколько раз в секунду.
                bridgeFailed = true;
                nextBridge = now.AddSeconds(Math.Min(30, 1 << Math.Min(bridgeFails, 5)));
                bridgeFails++;
            }
            bool steady = running && (now - bridgeStarted).TotalSeconds > 3;
            if (steady) bridgeFails = 0;
            lock (sync)
            {
                monitoring = running;
                if (bridge != null && bridge.Error != null) lastError = bridge.Error;
                // Снова всё в порядке (вернули наушники, выбрали другие колонки): прошлая ошибка больше не показывается.
                else if (bridge == null || steady) lastError = null;
            }

            // Голосовой чат мимо трансляции. Закрепляем заранее, пока звук ещё на настоящих колонках: Discord
            // выбирает устройство в момент, когда Apollo переключает звук на виртуальные колонки, а закрепление,
            // сделанное после, заметил бы только в следующем звонке. Пока трансляции нет, закрепление на слух ничего не меняет.
            bool wantRoute = en && ex && physicalId != null;
            if (wantRoute)
            {
                if (DateTime.UtcNow >= nextProcessScan)
                {
                    RouteChat(physicalId);
                    nextProcessScan = DateTime.UtcNow.AddSeconds(2);
                }
            }
            else if (routedPids.Count > 0)
            {
                ClearChatRouting(false);
            }
        }

        /**
         * Закрепляет Discord за настоящими колонками. У Discord много процессов, а звук выводит один-два из них:
         * Windows принимает закрепление только для процесса со звуковой сессией (остальным отвечает E_INVALIDARG),
         * поэтому берём процессы, у которых сессия есть. Процесс, который заговорит позже, подхватит следующий проход.
         */
        void RouteChat(string deviceId)
        {
            if (deviceId != routedDevice)
            {
                lock (sync) routedPids.Clear();
                routedDevice = deviceId;
            }
            var withSound = CoreAudio.SessionPids();
            string err = null;
            foreach (int pid in ChatPids())
            {
                if (routedPids.ContainsKey(pid) || !withSound.Contains(pid)) continue;
                int hr;
                string e = PolicyConfig.SetAppDevice(pid, deviceId, out hr);
                // Процесс успел закрыть звук между проверкой и вызовом: не ошибка, повторим.
                if (e != null && hr == PolicyConfig.E_INVALIDARG) continue;
                lock (sync)
                {
                    if (e == null) routedPids[pid] = true;
                }
                if (e != null) err = e;
            }
            if (err != null && err != chatError) Program.Log("chat routing: " + err);
            lock (sync) chatError = err;
        }

        void ClearChatRouting(bool all)
        {
            var pids = new List<int>(routedPids.Keys);
            if (all) pids.AddRange(ChatPids());
            int hr;
            foreach (int pid in pids) PolicyConfig.SetAppDevice(pid, null, out hr);
            lock (sync)
            {
                routedPids.Clear();
                chatError = null;
            }
            routedDevice = null;
        }

        List<int> ChatPids()
        {
            var list = new List<int>();
            foreach (string name in chatApps)
            {
                foreach (Process p in Process.GetProcessesByName(name))
                {
                    list.Add(p.Id);
                    p.Dispose();
                }
            }
            // Закрытые процессы больше не держим: их номера Windows может выдать другим программам.
            lock (sync)
            {
                foreach (int pid in new List<int>(routedPids.Keys))
                {
                    if (!list.Contains(pid)) routedPids.Remove(pid);
                }
            }
            return list;
        }

        void PublishIfChanged()
        {
            var snap = Snapshot();
            string text = new JavaScriptSerializer().Serialize(snap);
            if (text == lastSnapshot) return;
            lastSnapshot = text;
            var m = new Dictionary<string, object>();
            m["event"] = "router";
            m["state"] = snap;
            Program.Emit(m);
        }

        public void Shutdown()
        {
            stopping = true;
            wake.Set();
            if (thread != null) thread.Join(2000);
            if (bridge != null) bridge.Stop();
            try
            {
                ClearChatRouting(false);
            }
            catch
            {
            }
        }
    }

    /** Повтор звука одного устройства (loopback) на другое с небольшой задержкой. */
    sealed class LoopbackBridge
    {
        public readonly string Source, Target;
        public volatile bool Finished;
        public volatile string Error;
        volatile bool stop;
        Thread thread;

        public LoopbackBridge(string source, string target)
        {
            Source = source;
            Target = target;
        }

        public void Start()
        {
            thread = new Thread(Run);
            thread.IsBackground = true;
            thread.Priority = ThreadPriority.AboveNormal;
            thread.Start();
        }

        public void Stop()
        {
            stop = true;
            if (thread != null) thread.Join(1500);
        }

        void Run()
        {
            IAudioClient cap = null, ren = null;
            IAudioCaptureClient capture = null;
            IAudioRenderClient render = null;
            IntPtr format = IntPtr.Zero;
            try
            {
                cap = CoreAudio.ActivateClient(Source);
                ren = CoreAudio.ActivateClient(Target);
                Check(cap.GetMixFormat(out format), "GetMixFormat");
                int channels = Marshal.ReadInt16(format, 2);
                int rate = Marshal.ReadInt32(format, 4);
                int block = Marshal.ReadInt16(format, 12);
                Check(cap.Initialize(0, CoreAudio.AUDCLNT_STREAMFLAGS_LOOPBACK, 1000000, 0, format, IntPtr.Zero), "capture Initialize");
                Check(ren.Initialize(0, CoreAudio.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | CoreAudio.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 500000, 0, format, IntPtr.Zero), "render Initialize");
                object o;
                Guid iidCap = typeof(IAudioCaptureClient).GUID, iidRen = typeof(IAudioRenderClient).GUID;
                Check(cap.GetService(ref iidCap, out o), "capture service");
                capture = (IAudioCaptureClient)o;
                Check(ren.GetService(ref iidRen, out o), "render service");
                render = (IAudioRenderClient)o;
                uint renFrames;
                Check(ren.GetBufferSize(out renFrames), "GetBufferSize");

                // Кольцевой буфер на секунду. Держим около 30 мс: меньше — щелчки, больше — заметная задержка.
                var ring = new ByteRing(rate * block);
                int target = rate * 30 / 1000;
                int maxQueued = rate * 90 / 1000;
                var tmp = new byte[rate * block / 5];
                Check(cap.Start(), "capture Start");
                Check(ren.Start(), "render Start");
                Program.Log("monitor started: " + channels + "ch " + rate + "Hz");

                while (!stop)
                {
                    Thread.Sleep(3);
                    uint packet;
                    while (true)
                    {
                        Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
                        if (packet == 0) break;
                        IntPtr data;
                        uint frames, flags;
                        ulong pos, qpc;
                        Check(capture.GetBuffer(out data, out frames, out flags, out pos, out qpc), "capture GetBuffer");
                        int bytes = (int)frames * block;
                        if (bytes > tmp.Length) tmp = new byte[bytes];
                        if ((flags & 2) != 0) Array.Clear(tmp, 0, bytes);
                        else Marshal.Copy(data, tmp, 0, bytes);
                        capture.ReleaseBuffer(frames);
                        ring.Write(tmp, bytes);
                    }
                    // Часы виртуальных и настоящих колонок немного расходятся: лишнее выбрасываем.
                    if (ring.Count / block > maxQueued) ring.Skip(ring.Count - target * block);

                    uint padding;
                    Check(ren.GetCurrentPadding(out padding), "GetCurrentPadding");
                    int room = Math.Min((int)(renFrames - padding), Math.Max(0, target - (int)padding + rate / 100));
                    int frameCount = Math.Min(room, ring.Count / block);
                    if (frameCount <= 0) continue;
                    IntPtr dst;
                    Check(render.GetBuffer((uint)frameCount, out dst), "render GetBuffer");
                    int n = frameCount * block;
                    if (n > tmp.Length) tmp = new byte[n];
                    ring.Read(tmp, n);
                    Marshal.Copy(tmp, 0, dst, n);
                    render.ReleaseBuffer((uint)frameCount, 0);
                }
            }
            catch (Exception e)
            {
                Error = "monitor: " + e.Message;
                Program.Log(Error);
            }
            finally
            {
                try
                {
                    if (cap != null) cap.Stop();
                    if (ren != null) ren.Stop();
                }
                catch
                {
                }
                if (format != IntPtr.Zero) Marshal.FreeCoTaskMem(format);
                Release(capture);
                Release(render);
                Release(cap);
                Release(ren);
                Finished = true;
            }
        }

        static void Check(int hr, string what)
        {
            if (hr < 0) throw new Exception(what + " 0x" + hr.ToString("X8"));
        }

        static void Release(object o)
        {
            if (o != null) Marshal.ReleaseComObject(o);
        }
    }

    sealed class ByteRing
    {
        readonly byte[] buf;
        int head, count;

        public ByteRing(int size)
        {
            buf = new byte[size];
        }

        public int Count
        {
            get { return count; }
        }

        public void Write(byte[] src, int n)
        {
            if (n > buf.Length)
            {
                Skip(count);
                n = buf.Length;
            }
            if (count + n > buf.Length) Skip(count + n - buf.Length);
            int tail = (head + count) % buf.Length;
            int first = Math.Min(n, buf.Length - tail);
            Buffer.BlockCopy(src, 0, buf, tail, first);
            Buffer.BlockCopy(src, first, buf, 0, n - first);
            count += n;
        }

        public void Read(byte[] dst, int n)
        {
            int first = Math.Min(n, buf.Length - head);
            Buffer.BlockCopy(buf, head, dst, 0, first);
            Buffer.BlockCopy(buf, 0, dst, first, n - first);
            Skip(n);
        }

        public void Skip(int n)
        {
            n = Math.Min(n, count);
            head = (head + n) % buf.Length;
            count -= n;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Устройство вывода для отдельного приложения (как «Параметры звука → Громкость приложений»).
    // Внутренний интерфейс Windows, тот же, что использует EarTrumpet.
    // ---------------------------------------------------------------------------------------------
    static class PolicyConfig
    {
        [DllImport("combase.dll", PreserveSig = true)]
        static extern int RoGetActivationFactory(IntPtr activatableClassId, ref Guid iid, out IntPtr factory);

        [DllImport("combase.dll", PreserveSig = true)]
        static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string s, int length, out IntPtr hstring);

        [DllImport("combase.dll", PreserveSig = true)]
        static extern int WindowsDeleteString(IntPtr hstring);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int SetPersistedFn(IntPtr self, uint pid, int flow, int role, IntPtr deviceId);

        static IntPtr factory = IntPtr.Zero;

        static readonly Guid[] Iids =
        {
            new Guid("ab3d4648-e242-459f-b02f-541c70306324"), // Windows 10 21H2 и новее
            new Guid("2a59116d-6c4f-45e0-a74f-707e3fef9258")  // более ранние
        };

        static IntPtr Factory()
        {
            if (factory != IntPtr.Zero) return factory;
            IntPtr name;
            const string cls = "Windows.Media.Internal.AudioPolicyConfig";
            int hr = WindowsCreateString(cls, cls.Length, out name);
            if (hr < 0) throw new Exception("WindowsCreateString 0x" + hr.ToString("X8"));
            try
            {
                foreach (Guid g in Iids)
                {
                    Guid iid = g;
                    IntPtr f;
                    if (RoGetActivationFactory(name, ref iid, out f) >= 0 && f != IntPtr.Zero)
                    {
                        factory = f;
                        return f;
                    }
                }
            }
            finally
            {
                WindowsDeleteString(name);
            }
            throw new Exception("AudioPolicyConfig is not available");
        }

        public const int E_INVALIDARG = unchecked((int)0x80070057);

        /** Закрепляет вывод приложения за устройством (null — снова «по умолчанию»). Возвращает текст ошибки или null. */
        public static string SetAppDevice(int pid, string mmDeviceId, out int hr)
        {
            hr = 0;
            try
            {
                IntPtr f = Factory();
                // IUnknown (3) + IInspectable (3) + 19 других методов: SetPersistedDefaultAudioEndpoint — 26-й в таблице.
                IntPtr vtbl = Marshal.ReadIntPtr(f);
                var set = (SetPersistedFn)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vtbl, 25 * IntPtr.Size), typeof(SetPersistedFn));
                IntPtr hs = IntPtr.Zero;
                if (mmDeviceId != null)
                {
                    string full = @"\\?\SWD#MMDEVAPI#" + mmDeviceId + "#{e6327cad-dcec-4949-ae8a-991e976a79d2}";
                    WindowsCreateString(full, full.Length, out hs);
                }
                try
                {
                    // eRender; роли eConsole и eMultimedia (так делает и окно настроек Windows).
                    int hr1 = set(f, (uint)pid, 0, 0, hs);
                    int hr2 = set(f, (uint)pid, 0, 1, hs);
                    // eCommunications: голосовые чаты могут выводить звук на «устройство связи по умолчанию».
                    // Не на всех сборках Windows эта роль принимается, поэтому её ошибку не считаем.
                    set(f, (uint)pid, 0, 2, hs);
                    hr = hr1 < 0 ? hr1 : hr2;
                    if (hr < 0) return "SetPersistedDefaultAudioEndpoint 0x" + hr.ToString("X8");
                }
                finally
                {
                    if (hs != IntPtr.Zero) WindowsDeleteString(hs);
                }
                return null;
            }
            catch (Exception e)
            {
                return e.Message;
            }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Core Audio (MMDevice API, WASAPI).
    // ---------------------------------------------------------------------------------------------
    static class CoreAudio
    {
        public const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        public const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
        public const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
        const int DEVICE_STATE_ACTIVE = 1;
        const int CLSCTX_ALL = 23;

        static IMMDeviceEnumerator Enumerator()
        {
            return (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
        }

        static string Id(IMMDevice d)
        {
            string id;
            return d.GetId(out id) >= 0 ? id : null;
        }

        static List<IMMDevice> ActiveRender(IMMDeviceEnumerator en)
        {
            var list = new List<IMMDevice>();
            IMMDeviceCollection col;
            if (en.EnumAudioEndpoints(0, DEVICE_STATE_ACTIVE, out col) < 0) return list;
            int n;
            col.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                IMMDevice d;
                if (col.Item(i, out d) >= 0) list.Add(d);
            }
            Marshal.ReleaseComObject(col);
            return list;
        }

        public static string FriendlyName(string id)
        {
            var en = Enumerator();
            IMMDevice d;
            if (en.GetDevice(id, out d) < 0) return null;
            string name = FriendlyName(d);
            Marshal.ReleaseComObject(d);
            return name;
        }

        static string FriendlyName(IMMDevice d)
        {
            IPropertyStore props;
            if (d.OpenPropertyStore(0, out props) < 0) return null;
            try
            {
                var key = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
                PROPVARIANT v;
                if (props.GetValue(ref key, out v) < 0) return null;
                string s = v.vt == 31 ? Marshal.PtrToStringUni(v.p) : null;
                PropVariantClear(ref v);
                return s;
            }
            finally
            {
                Marshal.ReleaseComObject(props);
            }
        }

        [DllImport("ole32.dll")]
        static extern int PropVariantClear(ref PROPVARIANT pvar);

        public static List<object> ListRenderDevices()
        {
            var en = Enumerator();
            string def = DefaultRenderId();
            var list = new List<object>();
            foreach (IMMDevice d in ActiveRender(en))
            {
                var m = new Dictionary<string, object>();
                m["id"] = Id(d);
                m["name"] = FriendlyName(d);
                m["default"] = Id(d) == def;
                list.Add(m);
                Marshal.ReleaseComObject(d);
            }
            return list;
        }

        public static string DefaultRenderId()
        {
            var en = Enumerator();
            IMMDevice d;
            if (en.GetDefaultAudioEndpoint(0, 1, out d) < 0 || d == null) return null;
            string id = Id(d);
            Marshal.ReleaseComObject(d);
            return id;
        }

        /** Активное устройство вывода, имя которого содержит одну из строк. */
        public static string FindRenderDevice(string[] names)
        {
            var en = Enumerator();
            string found = null;
            foreach (IMMDevice d in ActiveRender(en))
            {
                string name = FriendlyName(d) ?? "";
                if (found == null)
                {
                    foreach (string n in names)
                    {
                        if (n.Length > 0 && name.IndexOf(n, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            found = Id(d);
                            break;
                        }
                    }
                }
                Marshal.ReleaseComObject(d);
            }
            return found;
        }

        public static string FirstRenderDeviceExcept(string except)
        {
            var en = Enumerator();
            string found = null;
            foreach (IMMDevice d in ActiveRender(en))
            {
                string id = Id(d);
                if (found == null && id != except) found = id;
                Marshal.ReleaseComObject(d);
            }
            return found;
        }

        public static IAudioClient ActivateClient(string id)
        {
            var en = Enumerator();
            IMMDevice d;
            int hr = en.GetDevice(id, out d);
            if (hr < 0) throw new Exception("GetDevice 0x" + hr.ToString("X8"));
            try
            {
                Guid iid = typeof(IAudioClient).GUID;
                object o;
                hr = d.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o);
                if (hr < 0) throw new Exception("Activate 0x" + hr.ToString("X8"));
                return (IAudioClient)o;
            }
            finally
            {
                Marshal.ReleaseComObject(d);
            }
        }

        /** Процессы, у которых есть звуковая сессия на любом из устройств вывода. */
        public static HashSet<int> SessionPids()
        {
            var set = new HashSet<int>();
            var en = Enumerator();
            foreach (IMMDevice d in ActiveRender(en))
            {
                try
                {
                    Guid iid = typeof(IAudioSessionManager2).GUID;
                    object o;
                    if (d.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o) < 0) continue;
                    var mgr = (IAudioSessionManager2)o;
                    IAudioSessionEnumerator sessions;
                    if (mgr.GetSessionEnumerator(out sessions) >= 0)
                    {
                        int n;
                        sessions.GetCount(out n);
                        for (int i = 0; i < n; i++)
                        {
                            object so;
                            if (sessions.GetSession(i, out so) < 0) continue;
                            uint sp;
                            if (((IAudioSessionControl2)so).GetProcessId(out sp) >= 0 && sp != 0) set.Add((int)sp);
                            Marshal.ReleaseComObject(so);
                        }
                        Marshal.ReleaseComObject(sessions);
                    }
                    Marshal.ReleaseComObject(mgr);
                }
                finally
                {
                    Marshal.ReleaseComObject(d);
                }
            }
            return set;
        }

        /** Громкость всех звуковых сессий процесса на всех устройствах. Возвращает число найденных сессий. */
        public static int SetProcessVolume(int pid, float level)
        {
            level = Math.Max(0f, Math.Min(1f, level));
            var en = Enumerator();
            int found = 0;
            Guid ctx = Guid.Empty;
            foreach (IMMDevice d in ActiveRender(en))
            {
                try
                {
                    Guid iid = typeof(IAudioSessionManager2).GUID;
                    object o;
                    if (d.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o) < 0) continue;
                    var mgr = (IAudioSessionManager2)o;
                    IAudioSessionEnumerator sessions;
                    if (mgr.GetSessionEnumerator(out sessions) >= 0)
                    {
                        int n;
                        sessions.GetCount(out n);
                        for (int i = 0; i < n; i++)
                        {
                            object so;
                            if (sessions.GetSession(i, out so) < 0) continue;
                            var ctl = (IAudioSessionControl2)so;
                            uint sp;
                            if (ctl.GetProcessId(out sp) >= 0 && sp == (uint)pid)
                            {
                                var vol = (ISimpleAudioVolume)so;
                                vol.SetMasterVolume(level, ref ctx);
                                found++;
                            }
                            Marshal.ReleaseComObject(so);
                        }
                        Marshal.ReleaseComObject(sessions);
                    }
                    Marshal.ReleaseComObject(mgr);
                }
                finally
                {
                    Marshal.ReleaseComObject(d);
                }
            }
            return found;
        }
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject
    {
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROPERTYKEY
    {
        public Guid fmtid;
        public int pid;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROPVARIANT
    {
        public ushort vt;
        public ushort r1, r2, r3;
        public IntPtr p;
        public IntPtr p2;
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int Item(int index, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetAt(int index, out PROPERTYKEY key);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
        [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
        [PreserveSig] int Commit();
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioRenderClient
    {
        [PreserveSig] int GetBuffer(uint frames, out IntPtr data);
        [PreserveSig] int ReleaseBuffer(uint frames, uint flags);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, int flags, out IntPtr control);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, int flags, out IntPtr volume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
        [PreserveSig] int RegisterSessionNotification(IntPtr notification);
        [PreserveSig] int UnregisterSessionNotification(IntPtr notification);
        [PreserveSig] int RegisterDuckNotification(IntPtr sessionId, IntPtr notification);
        [PreserveSig] int UnregisterDuckNotification(IntPtr notification);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr name, IntPtr ctx);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr path, IntPtr ctx);
        [PreserveSig] int GetGroupingParam(out Guid grouping);
        [PreserveSig] int SetGroupingParam(IntPtr grouping, IntPtr ctx);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr notification);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr notification);
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint pid);
        [PreserveSig] int IsSystemSoundsSession();
        [PreserveSig] int SetDuckingPreference(bool optOut);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISimpleAudioVolume
    {
        [PreserveSig] int SetMasterVolume(float level, ref Guid ctx);
        [PreserveSig] int GetMasterVolume(out float level);
        [PreserveSig] int SetMute(int mute, ref Guid ctx);
        [PreserveSig] int GetMute(out int mute);
    }

    // ---------------------------------------------------------------------------------------------
    // Окна и курсор.
    // ---------------------------------------------------------------------------------------------
    // ---------------------------------------------------------------------------------------------
    // Горячие клавиши Streamly через низкоуровневый перехват клавиатуры (WH_KEYBOARD_LL).
    //
    // Почему не RegisterHotKey (globalShortcut Electron): Moonlight во время игры захватывает клавиатуру
    // своим перехватчиком (SDL) и съедает Alt, Ctrl, Win, Tab и Esc. Сочетание до Windows не доходит,
    // а Moonlight отправляет его хосту. Windows вызывает перехватчики начиная с последнего поставленного,
    // а SDL ставит свой заново каждый раз, когда окно Moonlight получает фокус. Поэтому наш перехватчик
    // переставляется после смены активного окна (и для надёжности раз в несколько секунд).
    // Сработавшее сочетание съедается: оно не уходит ни в игру, ни хосту.
    // Внедрённый программно ввод не считается: у хоста так приходят клавиши игроков от Apollo,
    // и игрок не должен открывать меню хоста или забирать управление.
    // ---------------------------------------------------------------------------------------------
    sealed class KeyHook
    {
        const int MOD_CTRL = 1, MOD_ALT = 2, MOD_SHIFT = 4, MOD_WIN = 8;
        const uint LLKHF_INJECTED = 0x10;

        sealed class Combo
        {
            public string Id;
            public int Vk;
            public int Mods;
            /** Срабатывает, только когда активно окно этих процессов или одно из этих окон (пусто — всегда). */
            public HashSet<int> FgPids;
            public HashSet<long> FgHwnds;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct KBDLLHOOKSTRUCT
        {
            public uint vkCode, scanCode, flags, time;
            public IntPtr dwExtraInfo;
        }

        delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
        delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);

        [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
        [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc fn, uint pid, uint tid, uint flags);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

        readonly object sync = new object();
        Combo[] combos = new Combo[0];
        readonly bool[] down = new bool[256];
        /** Клавиши сработавших сочетаний: их автоповтор и отпускание тоже съедаем. */
        readonly HashSet<int> swallowed = new HashSet<int>();
        IntPtr hook = IntPtr.Zero;
        HookProc proc;
        WinEventProc fgProc;
        WinEventProc desktopProc;
        Thread thread;
        DateTime lastInstall = DateTime.MinValue;
        readonly List<DateTime> reinstallAt = new List<DateTime>();

        /**
         * Сочетания в виде «id:vk:mods» или «id:vk:mods:p123,h456» — только когда активно окно процесса 123
         * или окно 456 (Alt+F4 отключает от трансляции только в её окне и в меню, а не в любой программе).
         * Пустой список — перехватчик снимается.
         */
        public void Set(string[] list)
        {
            var next = new List<Combo>();
            foreach (string s in list)
            {
                string[] p = s.Split(':');
                if (p.Length != 3 && p.Length != 4) continue;
                int vk, mods;
                if (!int.TryParse(p[1], out vk) || !int.TryParse(p[2], out mods) || vk <= 0 || vk > 255) continue;
                var combo = new Combo { Id = p[0], Vk = vk, Mods = mods };
                if (p.Length == 4)
                {
                    combo.FgPids = new HashSet<int>();
                    combo.FgHwnds = new HashSet<long>();
                    foreach (string t in p[3].Split(','))
                    {
                        int pid;
                        long hwnd;
                        if (t.StartsWith("p") && int.TryParse(t.Substring(1), out pid)) combo.FgPids.Add(pid);
                        else if (t.StartsWith("h") && long.TryParse(t.Substring(1), out hwnd)) combo.FgHwnds.Add(hwnd);
                    }
                    // Окна не заданы (трансляция ещё не открылась): сочетание пока не действует.
                    if (combo.FgPids.Count == 0 && combo.FgHwnds.Count == 0) continue;
                }
                next.Add(combo);
            }
            lock (sync) combos = next.ToArray();
            if (thread == null && next.Count > 0)
            {
                thread = new Thread(Run);
                thread.IsBackground = true;
                thread.SetApartmentState(ApartmentState.STA);
                thread.Start();
            }
        }

        void Run()
        {
            proc = Proc;
            fgProc = OnForeground;
            // EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT: вызывается в этом потоке через его очередь сообщений.
            SetWinEventHook(3, 3, IntPtr.Zero, fgProc, 0, 0, 0);
            // EVENT_SYSTEM_DESKTOPSWITCH: блокировка (Win+L), Ctrl+Alt+Del, окно UAC.
            desktopProc = OnDesktopSwitch;
            SetWinEventHook(0x20, 0x20, IntPtr.Zero, desktopProc, 0, 0, 0);
            var timer = new System.Windows.Forms.Timer();
            timer.Interval = 100;
            timer.Tick += (s, e) => Tick();
            timer.Start();
            Tick();
            Application.Run();
        }

        void OnForeground(IntPtr h, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
        {
            // SDL ставит свой перехватчик, обработав получение фокуса: переставляем свой чуть позже, несколько раз.
            DateTime now = DateTime.UtcNow;
            reinstallAt.Add(now.AddMilliseconds(150));
            reinstallAt.Add(now.AddMilliseconds(600));
            reinstallAt.Add(now.AddMilliseconds(1500));
        }

        /**
         * Отпускание клавиш на защищённом рабочем столе до перехватчика не доходит: после Win+L клавиша Win
         * считалась бы зажатой, и ни одно сочетание не срабатывало бы, пока её не нажмут ещё раз.
         */
        void OnDesktopSwitch(IntPtr h, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
        {
            Array.Clear(down, 0, down.Length);
            swallowed.Clear();
        }

        void Tick()
        {
            bool want;
            lock (sync) want = combos.Length > 0;
            if (!want)
            {
                if (hook != IntPtr.Zero)
                {
                    UnhookWindowsHookEx(hook);
                    hook = IntPtr.Zero;
                }
                reinstallAt.Clear();
                return;
            }
            DateTime now = DateTime.UtcNow;
            bool due = hook == IntPtr.Zero || (now - lastInstall).TotalSeconds >= 3;
            for (int i = reinstallAt.Count - 1; i >= 0; i--)
            {
                if (reinstallAt[i] <= now)
                {
                    due = true;
                    reinstallAt.RemoveAt(i);
                }
            }
            if (due) Install();
        }

        void Install()
        {
            bool fresh = hook == IntPtr.Zero;
            if (fresh)
            {
                // Перехватчика не было: какие модификаторы сейчас зажаты, узнаём у Windows.
                foreach (int vk in new[] { 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C }) down[vk] = (GetAsyncKeyState(vk) & 0x8000) != 0;
                swallowed.Clear();
            }
            // Новый ставим раньше, чем снимаем старый: ни одно нажатие не проскакивает между ними.
            IntPtr next = SetWindowsHookEx(13, proc, GetModuleHandle(null), 0);
            if (next == IntPtr.Zero) return;
            if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
            hook = next;
            lastInstall = DateTime.UtcNow;
        }

        static int ModOf(int vk)
        {
            switch (vk)
            {
                case 0x10:
                case 0xA0:
                case 0xA1:
                    return MOD_SHIFT;
                case 0x11:
                case 0xA2:
                case 0xA3:
                    return MOD_CTRL;
                case 0x12:
                case 0xA4:
                case 0xA5:
                    return MOD_ALT;
                case 0x5B:
                case 0x5C:
                    return MOD_WIN;
                default:
                    return 0;
            }
        }

        int Mods()
        {
            int m = 0;
            if (down[0xA2] || down[0xA3]) m |= MOD_CTRL;
            if (down[0xA4] || down[0xA5]) m |= MOD_ALT;
            if (down[0xA0] || down[0xA1]) m |= MOD_SHIFT;
            if (down[0x5B] || down[0x5C]) m |= MOD_WIN;
            return m;
        }

        bool ForegroundOk(Combo c)
        {
            if (c.FgPids == null) return true;
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            if (c.FgHwnds.Contains(fg.ToInt64())) return true;
            uint pid;
            GetWindowThreadProcessId(fg, out pid);
            return c.FgPids.Contains((int)pid);
        }

        IntPtr Proc(int n, IntPtr w, IntPtr l)
        {
            if (n >= 0)
            {
                var k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(KBDLLHOOKSTRUCT));
                int msg = w.ToInt32();
                bool isDown = msg == 0x100 || msg == 0x104;
                bool isUp = msg == 0x101 || msg == 0x105;
                int vk = (int)(k.vkCode & 0xFF);
                if ((k.flags & LLKHF_INJECTED) == 0 && (isDown || isUp))
                {
                    if (ModOf(vk) != 0)
                    {
                        down[vk] = isDown;
                    }
                    else if (isDown)
                    {
                        if (swallowed.Contains(vk)) return (IntPtr)1;
                        Combo hit = null;
                        int mods = Mods();
                        lock (sync)
                        {
                            foreach (Combo c in combos)
                            {
                                if (c.Vk == vk && c.Mods == mods && ForegroundOk(c))
                                {
                                    hit = c;
                                    break;
                                }
                            }
                        }
                        if (hit != null)
                        {
                            swallowed.Add(vk);
                            // Alt или Win, отпущенные без другой клавиши, открыли бы меню окна или «Пуск»:
                            // «нажимаем» пустую клавишу (её никто не обрабатывает).
                            if ((hit.Mods & (MOD_ALT | MOD_WIN)) != 0) Native.TapDummyKey();
                            string id = hit.Id;
                            ThreadPool.QueueUserWorkItem(_ =>
                            {
                                var m = new Dictionary<string, object>();
                                m["event"] = "hotkey";
                                m["id"] = id;
                                Program.Emit(m);
                            });
                            return (IntPtr)1;
                        }
                    }
                    else if (swallowed.Remove(vk))
                    {
                        return (IntPtr)1;
                    }
                }
            }
            return CallNextHookEx(IntPtr.Zero, n, w, l);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Геймпады глазами Moonlight. Используется тот же SDL3.dll, что у Moonlight (его SDL2.dll — обёртка
    // над SDL3), и та же база раскладок (gamecontrollerdb.txt рядом с Moonlight): GUID, номера кнопок,
    // осей и крестовин совпадают с тем, что видит Moonlight. Геймпад без раскладки SDL не считает
    // геймпадом, и Moonlight его не передаёт хосту (так бывает со старыми DirectInput-геймпадами).
    // Раскладку для него Streamly собирает по нажатиям (мастер в настройках) и передаёт Moonlight
    // через переменную окружения SDL_GAMECONTROLLERCONFIG.
    // SDL работает в отдельном потоке, который регулярно обрабатывает его сообщения; через минуту без
    // запросов SDL закрывается и отпускает устройства.
    // ---------------------------------------------------------------------------------------------
    static class SdlPads
    {
        [StructLayout(LayoutKind.Sequential)]
        struct SDL_GUID
        {
            public ulong a, b;
        }

        const string Dll = "SDL3.dll";
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryW(string path);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] static extern bool SDL_Init(uint flags);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern void SDL_Quit();
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] static extern bool SDL_SetHint(byte[] name, byte[] value);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern IntPtr SDL_GetError();
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern void SDL_PumpEvents();
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern void SDL_free(IntPtr p);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern IntPtr SDL_GetJoysticks(out int count);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern IntPtr SDL_GetJoystickNameForID(uint id);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern SDL_GUID SDL_GetJoystickGUIDForID(uint id);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern void SDL_GUIDToString(SDL_GUID guid, byte[] buf, int len);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern ushort SDL_GetJoystickVendorForID(uint id);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern ushort SDL_GetJoystickProductForID(uint id);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] static extern bool SDL_IsGamepad(uint id);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern IntPtr SDL_OpenJoystick(uint id);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern void SDL_CloseJoystick(IntPtr j);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] static extern bool SDL_JoystickConnected(IntPtr j);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern int SDL_GetNumJoystickButtons(IntPtr j);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern int SDL_GetNumJoystickAxes(IntPtr j);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern int SDL_GetNumJoystickHats(IntPtr j);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern void SDL_UpdateJoysticks();
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] static extern bool SDL_GetJoystickButton(IntPtr j, int i);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern short SDL_GetJoystickAxis(IntPtr j, int i);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern byte SDL_GetJoystickHat(IntPtr j, int i);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern int SDL_AddGamepadMapping(byte[] mapping);
        [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] static extern int SDL_AddGamepadMappingsFromFile(byte[] file);

        const uint SDL_INIT_GAMEPAD = 0x2000;

        static readonly System.Collections.Concurrent.BlockingCollection<Action> queue = new System.Collections.Concurrent.BlockingCollection<Action>();
        static Thread thread;
        static string loadedFrom;
        static bool inited;
        static DateTime lastUse;
        static IntPtr openJoy = IntPtr.Zero;
        static string openGuid;
        static readonly HashSet<string> added = new HashSet<string>();

        static byte[] Utf8(string s)
        {
            return Encoding.UTF8.GetBytes(s + "\0");
        }

        static string FromUtf8(IntPtr p)
        {
            if (p == IntPtr.Zero) return "";
            int len = 0;
            while (Marshal.ReadByte(p, len) != 0) len++;
            var buf = new byte[len];
            Marshal.Copy(p, buf, 0, len);
            return Encoding.UTF8.GetString(buf);
        }

        /** Выполнить в потоке SDL и дождаться результата. */
        static object Run(Func<object> fn)
        {
            lock (queue)
            {
                if (thread == null)
                {
                    thread = new Thread(Loop);
                    thread.IsBackground = true;
                    thread.Start();
                }
            }
            object result = null;
            Exception error = null;
            var done = new ManualResetEventSlim(false);
            queue.Add(() =>
            {
                try
                {
                    result = fn();
                }
                catch (Exception e)
                {
                    error = e;
                }
                done.Set();
            });
            if (!done.Wait(5000)) throw new Exception("sdl: timeout");
            if (error != null) throw error;
            return result;
        }

        static void Loop()
        {
            while (true)
            {
                Action a;
                if (queue.TryTake(out a, 50))
                {
                    lastUse = DateTime.UtcNow;
                    a();
                }
                if (!inited) continue;
                SDL_PumpEvents();
                if ((DateTime.UtcNow - lastUse).TotalSeconds > 60) Shutdown();
            }
        }

        static void Shutdown()
        {
            if (openJoy != IntPtr.Zero) SDL_CloseJoystick(openJoy);
            openJoy = IntPtr.Zero;
            openGuid = null;
            SDL_Quit();
            inited = false;
            added.Clear();
        }

        static void Ensure(string sdlPath, string dbPath, string[] mappings)
        {
            if (loadedFrom == null)
            {
                if (LoadLibraryW(sdlPath) == IntPtr.Zero) throw new Exception("SDL3 not found: " + sdlPath);
                loadedFrom = sdlPath;
            }
            if (!inited)
            {
                // Помощник без окна: события геймпадов нужны и в фоне.
                SDL_SetHint(Utf8("SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS"), Utf8("1"));
                if (!SDL_Init(SDL_INIT_GAMEPAD)) throw new Exception("SDL_Init: " + FromUtf8(SDL_GetError()));
                inited = true;
                if (dbPath.Length > 0 && System.IO.File.Exists(dbPath)) SDL_AddGamepadMappingsFromFile(Utf8(dbPath));
            }
            foreach (string m in mappings)
            {
                if (added.Add(m)) SDL_AddGamepadMapping(Utf8(m));
            }
            SDL_PumpEvents();
            SDL_UpdateJoysticks();
        }

        static List<uint> Ids()
        {
            int count;
            IntPtr p = SDL_GetJoysticks(out count);
            var ids = new List<uint>();
            if (p == IntPtr.Zero) return ids;
            for (int i = 0; i < count; i++) ids.Add((uint)Marshal.ReadInt32(p, i * 4));
            SDL_free(p);
            return ids;
        }

        static string GuidOf(uint id)
        {
            var buf = new byte[33];
            SDL_GUIDToString(SDL_GetJoystickGUIDForID(id), buf, buf.Length);
            return Encoding.ASCII.GetString(buf, 0, 32);
        }

        /** Геймпады и джойстики этого ПК так, как их увидит Moonlight. */
        public static object List(string sdlPath, string dbPath, string[] mappings)
        {
            return Run(() =>
            {
                // Раскладку сбросили: SDL помнит её до перезапуска, и список показывал бы «работает».
                foreach (string m in added)
                {
                    if (Array.IndexOf(mappings, m) >= 0) continue;
                    Shutdown();
                    break;
                }
                Ensure(sdlPath, dbPath, mappings);
                var list = new List<object>();
                foreach (uint id in Ids())
                {
                    var d = new Dictionary<string, object>();
                    d["guid"] = GuidOf(id);
                    d["name"] = FromUtf8(SDL_GetJoystickNameForID(id));
                    d["vendor"] = (int)SDL_GetJoystickVendorForID(id);
                    d["product"] = (int)SDL_GetJoystickProductForID(id);
                    d["gamepad"] = SDL_IsGamepad(id);
                    list.Add(d);
                }
                return list;
            });
        }

        /** Сырые кнопки, оси и крестовины устройства (для мастера раскладки). null — устройство не найдено. */
        public static object State(string sdlPath, string dbPath, string guid)
        {
            return Run(() =>
            {
                Ensure(sdlPath, dbPath, new string[0]);
                // Геймпад отключили: закрываем, а после подключения открываем заново (у него новый номер).
                if (openJoy != IntPtr.Zero && !SDL_JoystickConnected(openJoy))
                {
                    SDL_CloseJoystick(openJoy);
                    openJoy = IntPtr.Zero;
                    openGuid = null;
                }
                if (openJoy == IntPtr.Zero || openGuid != guid)
                {
                    if (openJoy != IntPtr.Zero) SDL_CloseJoystick(openJoy);
                    openJoy = IntPtr.Zero;
                    openGuid = null;
                    foreach (uint id in Ids())
                    {
                        if (GuidOf(id) != guid) continue;
                        openJoy = SDL_OpenJoystick(id);
                        openGuid = guid;
                        break;
                    }
                    if (openJoy == IntPtr.Zero) return null;
                }
                SDL_UpdateJoysticks();
                var d = new Dictionary<string, object>();
                int nb = SDL_GetNumJoystickButtons(openJoy), na = SDL_GetNumJoystickAxes(openJoy), nh = SDL_GetNumJoystickHats(openJoy);
                var b = new List<object>();
                for (int i = 0; i < nb; i++) b.Add(SDL_GetJoystickButton(openJoy, i));
                var a = new List<object>();
                for (int i = 0; i < na; i++) a.Add((int)SDL_GetJoystickAxis(openJoy, i));
                var h = new List<object>();
                for (int i = 0; i < nh; i++) h.Add((int)SDL_GetJoystickHat(openJoy, i));
                d["buttons"] = b;
                d["axes"] = a;
                d["hats"] = h;
                return d;
            });
        }

        public static object Close()
        {
            if (thread == null) return true;
            return Run(() =>
            {
                if (openJoy != IntPtr.Zero) SDL_CloseJoystick(openJoy);
                openJoy = IntPtr.Zero;
                openGuid = null;
                return true;
            });
        }
    }

    /// <summary>
    /// Какие кодеки видеокарта декодирует аппаратно (D3D11 Video, как у Moonlight): по профилям декодера
    /// адаптера по умолчанию. Без видеокарты (Microsoft Basic Render Driver) список пустой.
    /// </summary>
    static class VideoDecoders
    {
        [DllImport("d3d11.dll")]
        static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint numLevels, uint sdk, out IntPtr device, out int level, out IntPtr context);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate uint ProfileCountFn(IntPtr self);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int ProfileFn(IntPtr self, uint index, out Guid profile);

        static readonly Guid IID_ID3D11VideoDevice = new Guid("10EC4D5B-975A-4689-B9E4-D0AAC30FE333");
        static readonly Guid H264 = new Guid("1b81be68-a0c7-11d3-b984-00c04f2e73c5");
        static readonly Guid HEVC = new Guid("5b11d51b-2f4c-4452-bcc3-09f2a1160cc0");
        static readonly Guid HEVC10 = new Guid("107af0e0-ef1a-4d19-aba8-67a163073d13");
        static readonly Guid AV1 = new Guid("b8be4ccb-cf53-46ba-8d59-d6b8a6da5d2a");

        public static object Query()
        {
            var r = new Dictionary<string, object>();
            r["h264"] = false;
            r["hevc"] = false;
            r["av1"] = false;
            IntPtr device, context, video = IntPtr.Zero;
            int level;
            // D3D_DRIVER_TYPE_HARDWARE, D3D11_SDK_VERSION = 7.
            if (D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0, IntPtr.Zero, 0, 7, out device, out level, out context) < 0) return r;
            try
            {
                Guid iid = IID_ID3D11VideoDevice;
                if (Marshal.QueryInterface(device, ref iid, out video) < 0 || video == IntPtr.Zero) return r;
                // ID3D11VideoDevice: IUnknown (3 метода), 8 методов Create*, затем GetVideoDecoderProfileCount (11) и GetVideoDecoderProfile (12).
                IntPtr vtbl = Marshal.ReadIntPtr(video);
                var count = (ProfileCountFn)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vtbl, 11 * IntPtr.Size), typeof(ProfileCountFn));
                var get = (ProfileFn)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vtbl, 12 * IntPtr.Size), typeof(ProfileFn));
                uint n = count(video);
                for (uint i = 0; i < n && i < 256; i++)
                {
                    Guid g;
                    if (get(video, i, out g) < 0) continue;
                    if (g == H264) r["h264"] = true;
                    else if (g == HEVC || g == HEVC10) r["hevc"] = true;
                    else if (g == AV1) r["av1"] = true;
                }
                return r;
            }
            finally
            {
                if (video != IntPtr.Zero) Marshal.Release(video);
                if (context != IntPtr.Zero) Marshal.Release(context);
                if (device != IntPtr.Zero) Marshal.Release(device);
            }
        }
    }

    static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left, Top, Right, Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X, Y;
        }

        delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hwnd);

        [StructLayout(LayoutKind.Sequential)]
        struct XINPUT_STATE
        {
            public uint dwPacketNumber;
            public ushort wButtons;
            public byte bLeftTrigger;
            public byte bRightTrigger;
            public short sThumbLX, sThumbLY, sThumbRX, sThumbRY;
        }

        [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] static extern uint XInputGetState14(uint index, out XINPUT_STATE state);
        [DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")] static extern uint XInputGetState910(uint index, out XINPUT_STATE state);
        static bool? xinput14;

        static uint GetState(uint i, out XINPUT_STATE st)
        {
            if (xinput14 != false)
            {
                try
                {
                    uint r = XInputGetState14(i, out st);
                    xinput14 = true;
                    return r;
                }
                catch (DllNotFoundException)
                {
                    xinput14 = false;
                }
            }
            return XInputGetState910(i, out st);
        }

        static bool Moved(short v)
        {
            return v > 16000 || v < -16000;
        }

        /** Четыре слота XInput: подключён ли геймпад, номер пакета и нажато ли что-нибудь. */
        public static List<object> XInputSlots()
        {
            var list = new List<object>();
            for (uint i = 0; i < 4; i++)
            {
                XINPUT_STATE st;
                bool on = GetState(i, out st) == 0;
                bool active = on && (st.wButtons != 0 || st.bLeftTrigger > 60 || st.bRightTrigger > 60 || Moved(st.sThumbLX) || Moved(st.sThumbLY) || Moved(st.sThumbRX) || Moved(st.sThumbRY));
                var d = new Dictionary<string, object>();
                d["index"] = (int)i;
                d["connected"] = on;
                d["packet"] = on ? (double)st.dwPacketNumber : 0.0;
                d["active"] = active;
                list.Add(d);
            }
            return list;
        }

        public static void MakeDpiAware()
        {
            try
            {
                // PER_MONITOR_AWARE_V2: координаты окон, мониторов и курсора в настоящих пикселях.
                if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
            }
            catch (EntryPointNotFoundException)
            {
            }
            SetProcessDPIAware();
        }

        /** Самое большое видимое окно процесса. */
        public static IntPtr MainWindow(int pid)
        {
            IntPtr best = IntPtr.Zero;
            long bestArea = 0;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                uint p;
                GetWindowThreadProcessId(h, out p);
                if (p != (uint)pid || !IsWindowVisible(h)) return true;
                RECT r;
                GetWindowRect(h, out r);
                long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
                if (area > bestArea)
                {
                    bestArea = area;
                    best = h;
                }
                return true;
            }, IntPtr.Zero);
            return best;
        }

        /** Есть ли у процесса окно, которое Windows считает зависшим (видимое или нет). */
        public static bool AnyHungWindow(int pid)
        {
            bool hung = false;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                uint p;
                GetWindowThreadProcessId(h, out p);
                if (p == (uint)pid && IsHungAppWindow(h))
                {
                    hung = true;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            return hung;
        }

        public static int ProcessOf(IntPtr h)
        {
            uint p;
            GetWindowThreadProcessId(h, out p);
            return (int)p;
        }

        public static IntPtr WindowUnder(int x, int y)
        {
            var pt = new POINT { X = x, Y = y };
            IntPtr h = WindowFromPoint(pt);
            return h == IntPtr.Zero ? h : GetAncestor(h, 2);
        }

        [StructLayout(LayoutKind.Sequential)]
        struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        // INPUT для клавиатуры; union дополнен до размера MOUSEINPUT (32 байта на x64).
        [StructLayout(LayoutKind.Sequential)]
        struct INPUT
        {
            public uint type;
            public KEYBDINPUT ki;
            public uint pad1, pad2;
        }

        [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);

        static ushort Vk(string key)
        {
            switch (key.ToLowerInvariant())
            {
                case "ctrl": return 0x11;
                case "alt": return 0x12;
                case "shift": return 0x10;
                default:
                    if (key.Length == 1) return (ushort)char.ToUpperInvariant(key[0]);
                    throw new ArgumentException("unknown key " + key);
            }
        }

        [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);

        static KEYBDINPUT Key(string k, bool up)
        {
            ushort vk = Vk(k);
            // Скан-код обязателен: SDL в Moonlight узнаёт сочетание по скан-коду, а символ клавиши зависит от раскладки
            // (на русской X — это «Ч», и Ctrl+Alt+Shift+X без скан-кода Moonlight не замечал).
            return new KEYBDINPUT { wVk = vk, wScan = (ushort)MapVirtualKey(vk, 0), dwFlags = up ? 2u : 0u };
        }

        /** Нажимает клавиши по порядку и отпускает в обратном (как сочетание). */
        public static bool SendCombo(string[] keys)
        {
            if (keys.Length == 0) return false;
            var inputs = new List<INPUT>();
            foreach (string k in keys) inputs.Add(new INPUT { type = 1, ki = Key(k, false) });
            for (int i = keys.Length - 1; i >= 0; i--) inputs.Add(new INPUT { type = 1, ki = Key(keys[i], true) });
            INPUT[] arr = inputs.ToArray();
            return SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT))) == arr.Length;
        }

        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);

        /** Свёрнутое окно — обратно на экран (SW_RESTORE). */
        public static void Restore(IntPtr h)
        {
            ShowWindow(h, 9);
            for (int i = 0; i < 20 && IsIconic(h); i++) Thread.Sleep(50);
        }

        /** Сдвинуть и задать размер, не меняя порядок окон и фокус. */
        public static void Place(IntPtr h, int x, int y, int w, int hh)
        {
            const uint NOZORDER = 0x4, NOACTIVATE = 0x10;
            SetWindowPos(h, IntPtr.Zero, x, y, w, hh, NOZORDER | NOACTIVATE);
        }

        /** Пустая клавиша (0xFF): её никто не обрабатывает, но Windows больше не считает Alt или Win нажатыми «в одиночку». */
        public static void TapDummyKey()
        {
            var arr = new[] { new INPUT { type = 1, ki = new KEYBDINPUT { wVk = 0xFF } }, new INPUT { type = 1, ki = new KEYBDINPUT { wVk = 0xFF, dwFlags = 2 } } };
            SendInput(2, arr, Marshal.SizeOf(typeof(INPUT)));
        }

        /**
         * Окно Streamly поверх всех, в том числе поверх игры в окне «без рамки» (она тоже бывает «поверх всех»).
         * activate — ещё и сделать активным. Windows отдаёт фокус только процессу, от которого пришёл последний ввод:
         * сначала «нажимаем» пустую клавишу от имени помощника, затем запасной путь через поток ввода активного окна.
         */
        public static bool Raise(IntPtr h, bool activate)
        {
            const uint NOSIZE = 0x1, NOMOVE = 0x2, NOACTIVATE = 0x10;
            // Команда могла ждать в очереди, а меню уже закрыли: спрятанное окно не показываем.
            if (!IsWindowVisible(h)) return false;
            SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, NOSIZE | NOMOVE | (activate ? 0 : NOACTIVATE));
            if (!activate || GetForegroundWindow() == h) return true;
            TapDummyKey();
            if (SetForegroundWindow(h) && GetForegroundWindow() == h) return true;
            Activate(h);
            return GetForegroundWindow() == h;
        }

        /** Делает окно активным. Если Windows запрещает (окно другого процесса), подключаемся к его потоку ввода. */
        public static bool Activate(IntPtr h)
        {
            if (SetForegroundWindow(h)) return true;
            uint dummy;
            uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out dummy);
            uint me = GetCurrentThreadId();
            bool attached = fg != 0 && fg != me && AttachThreadInput(me, fg, true);
            BringWindowToTop(h);
            bool ok = SetForegroundWindow(h);
            if (attached) AttachThreadInput(me, fg, false);
            return ok;
        }
    }
}
