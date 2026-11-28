using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using Accessibility;

namespace CxPrint
{
    public static class ConnectPrinter
    {
        private const int Self = 0;
        private const uint ClientObject = 0xfffffffc;
        private const int MenuPopup = 11;
        private const int MenuItem = 12;
        private const int ToolTip = 13;
        private const int Dialog = 18;
        private const int Grouping = 20;
        private const int List = 33;
        private const int ListItem = 34;
        private const int StaticText = 41;
        private const int PushButton = 43;
        private const int ButtonMenu = 57;
        private const int Unavailable = 0x1;
        private const int Invisible = 0x8000;
        private const int SwRestore = 9;
        private const int SwShow = 5;
        private const string DropdownSuffix = " chevron_down";

        public static string Select(string filePath, string fileName, string printerName)
        {
            return Select(filePath, fileName, printerName, "");
        }

        public static string Select(string filePath, string fileName, string printerName, string expectedMaterials)
        {
            IAccessible window = WaitFor(ConnectWindow, 25000);
            if (window == null) return "window-unavailable";

            IAccessible import = WaitFor(() => Unique(window, Dialog, "导入文件", "Import file"), 15000);
            if (import == null) return "import-dialog-unavailable";
            if (WaitFor(() => Find(import, element => SamePath(Name(element), filePath)), 4000) == null)
                return "import-file-unconfirmed";
            IAccessible importButton = WaitFor(() => Named(import, PushButton, "confirm", "导入Gcode 3MF文件", "Import Gcode 3MF"), 4000);
            if (!Invoke(importButton))
                return "import-button-unavailable";

            IAccessible preview = WaitFor(() => Unique(window, ButtonMenu, fileName + DropdownSuffix), 12000);
            if (preview == null) return "preview-file-unconfirmed";
            IAccessible printButton = WaitFor(() => Named(window, PushButton, "打印", "Print"), 5000);
            if (!Invoke(printButton)) return "preview-unavailable";

            IAccessible dialog = WaitFor(() => Unique(window, Dialog, "发送打印任务至", "Send to print"), 12000);
            if (dialog == null) return "send-dialog-unavailable";
            IAccessible dropdown = WaitFor(() => Find(dialog, element =>
                Role(element) == Grouping && Name(element).EndsWith(DropdownSuffix, StringComparison.Ordinal)), 5000);
            if (dropdown == null) return "dropdown-unavailable";
            string initialSelection = Name(dropdown);
            string initialBase = initialSelection.EndsWith(DropdownSuffix, StringComparison.Ordinal)
                ? initialSelection.Substring(0, initialSelection.Length - DropdownSuffix.Length)
                : initialSelection;
            string actualName = initialBase;

            {
                if (!Invoke(dropdown)) return "dropdown-unavailable";

                IAccessible menu = WaitFor(() => PrinterMenu(window));
                if (menu == null) return "menu-unavailable";
                IAccessible[] candidates = Descendants(menu)
                    .Where(element => Role(element) == MenuItem && IsVisible(element) && Name(element).Length > 0)
                    .ToArray();
                IAccessible[] devices = candidates.Where(element => SameName(Name(element), printerName)).ToArray();
                if (devices.Length > 1)
                {
                    if (PrinterMenu(window) != null) Invoke(dropdown);
                    return "ambiguous";
                }
                if (devices.Length == 0)
                {
                    if (PrinterMenu(window) != null) Invoke(dropdown);
                    return "device-unavailable" + string.Concat(candidates.Select(Name).Distinct().Select(name => "\u001f" + name));
                }

                actualName = Name(devices[0]);
                if (SameName(initialBase, printerName))
                {
                    if (!Invoke(dropdown)) return "dropdown-unavailable";
                }
                else
                {
                    string clickFailure = ClickMenuItem(menu, devices[0], actualName, restoreMinimized: true);
                    if (clickFailure != null)
                    {
                        if (PrinterMenu(window) != null) Invoke(dropdown);
                        return clickFailure;
                    }
                }

                IAccessible selected = WaitFor(() => {
                    IAccessible current = Unique(window, Dialog, "发送打印任务至", "Send to print");
                    return current != null && PrinterMenu(window) == null
                        ? FindDropdownByName(current, actualName) : null;
                });
                if (selected == null) return "selection-unconfirmed";
            }
            IAccessible activeDialog = Unique(window, Dialog, "发送打印任务至", "Send to print");
            string sendState = activeDialog != null ? InspectSendButtonState(activeDialog) : "unknown";
            string supplySummary = activeDialog != null ? InspectSupplySummary(activeDialog, actualName) : "";
            string[] required = string.IsNullOrWhiteSpace(expectedMaterials)
                ? new string[0]
                : expectedMaterials.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(item => item.Trim()).Where(item => item.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            string supplyState = "unverified";
            string supplyChoices = "";
            if (activeDialog != null)
            {
                if (sendState == "ready")
                {
                    supplyState = HasSupplyConflict(supplySummary, required) ? "mismatch" : "unverified";
                }
                else if (required.Length > 0)
                {
                    var matchResult = TryMatchSupply(window, activeDialog, actualName, required);
                    supplyState = matchResult.Item1;
                    supplyChoices = matchResult.Item2;
                    activeDialog = Unique(window, Dialog, "发送打印任务至", "Send to print");
                    if (activeDialog != null)
                    {
                        sendState = InspectSendButtonState(activeDialog);
                        supplySummary = InspectSupplySummary(activeDialog, actualName);
                    }
                }
            }
            return string.Join("\u001f", new[] { "selected", actualName, sendState, supplySummary, supplyState, supplyChoices });
        }

        public static string SendPrepared(string fileName, string printerName, bool confirmed)
        {
            IAccessible window = ConnectWindow();
            if (window == null) return "window-unavailable";
            IAccessible dialog = Unique(window, Dialog, "发送打印任务至", "Send to print");
            if (dialog == null) return "send-dialog-unavailable";
            if (Unique(window, ButtonMenu, fileName + DropdownSuffix) == null) return "preview-file-unconfirmed";
            if (FindDropdownByName(dialog, printerName) == null) return "selection-unconfirmed";

            IAccessible button = FindSendButton(dialog);
            if (button == null) return "send-button-unconfirmed";
            if ((State(button) & Unavailable) != 0) return "send-button-disabled";
            if (String.IsNullOrEmpty(button.get_accDefaultAction(Self))) return "send-action-unavailable";
            if (!confirmed) return "ready";

            if (!Invoke(button)) return "send-button-disabled";
            IAccessible receipt = WaitFor(() => {
                IAccessible current = ConnectWindow();
                return current != null && Named(current, Dialog, "发送打印任务至", "Send to print") == null ? current : null;
            });
            return receipt == null ? "uncertain" : "clicked";
        }

        private static IAccessible FindDropdownByName(IAccessible dialog, string printerName)
        {
            IAccessible[] matches = Descendants(dialog).Where(element =>
            {
                if (Role(element) != Grouping || !IsVisible(element)) return false;
                string name = Name(element);
                if (!name.EndsWith(DropdownSuffix, StringComparison.Ordinal)) return false;
                return SameName(name.Substring(0, name.Length - DropdownSuffix.Length), printerName);
            }).Take(2).ToArray();
            return matches.Length == 1 ? matches[0] : null;
        }

        private static IAccessible FindSendButton(IAccessible dialog)
        {
            IAccessible[] buttons = Descendants(dialog).Where(element => Role(element) == PushButton && IsVisible(element)
                && (Name(element) == "发送" || Name(element) == "Send"
                    || (Name(element) == "confirm" && Named(element, StaticText, "发送", "Send") != null))).Take(2).ToArray();
            return buttons.Length == 1 ? buttons[0] : null;
        }

        private static string InspectSendButtonState(IAccessible dialog)
        {
            IAccessible button = FindSendButton(dialog);
            if (button == null) return "unknown";
            return (State(button) & Unavailable) != 0 ? "disabled" : "ready";
        }

        private static string InspectSupplySummary(IAccessible dialog, string printerName)
        {
            var tokens = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (IAccessible element in Descendants(dialog))
            {
                if (!IsVisible(element)) continue;
                int role = Role(element);
                if (role != StaticText && role != ButtonMenu && role != Grouping) continue;
                string raw = Name(element).Replace(DropdownSuffix, "").Trim();
                if (raw.Length == 0 || raw.Length > 48) continue;
                if (SameName(raw, printerName)) continue;
                if (raw == "发送" || raw == "Send" || raw == "取消" || raw == "Cancel" || raw == "confirm") continue;
                bool relevant = raw == "?"
                    || raw.IndexOf("Ext", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("AMS", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("PLA", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("PETG", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("ABS", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("ASA", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("TPU", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("PA", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("PC", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("耗材", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("外置", StringComparison.OrdinalIgnoreCase) >= 0
                    || raw.IndexOf("喷嘴", StringComparison.OrdinalIgnoreCase) >= 0;
                if (relevant && seen.Add(raw))
                {
                    tokens.Add(raw);
                    if (tokens.Count >= 6) break;
                }
            }
            return string.Join(" / ", tokens).Replace("\u001f", " ").Replace("\r", " ").Replace("\n", " ");
        }

        private static bool IsSupplyIndicator(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return false;
            string raw = text.Trim();
            if (raw == "?") return true;
            string[] indicators = {
                "Ext", "AMS", "外置", "耗材", "料槽",
                "PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PVA", "HIPS", "Support",
            };
            return indicators.Any(token => raw.IndexOf(token, StringComparison.OrdinalIgnoreCase) >= 0);
        }

        private static bool HasSupplyConflict(string supplySummary, string[] required)
        {
            if (required == null || required.Length == 0 || string.IsNullOrWhiteSpace(supplySummary)) return false;
            string[] knownFamilies = { "PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PVA", "HIPS" };
            bool mentionsAnyKnown = knownFamilies.Any(fam => MatchesMaterialToken(supplySummary, fam));
            if (!mentionsAnyKnown) return false;
            return required.Any(req => !MatchesMaterialToken(supplySummary, req));
        }

        private static Tuple<string, string> TryMatchSupply(IAccessible window, IAccessible dialog, string printerName, string[] requiredMaterials)
        {
            IAccessible[] slotDropdowns = Descendants(dialog).Where(element =>
            {
                if (!IsVisible(element)) return false;
                int role = Role(element);
                if (role != Grouping && role != ButtonMenu) return false;
                string name = Name(element);
                if (!name.EndsWith(DropdownSuffix, StringComparison.Ordinal)) return false;
                string baseName = name.Substring(0, name.Length - DropdownSuffix.Length).Trim();
                return baseName.Length > 0 && !SameName(baseName, printerName) && IsSupplyIndicator(baseName);
            }).ToArray();

            if (slotDropdowns.Length == 0) return Tuple.Create("unverified", "");
            if (requiredMaterials.Length > 1 && slotDropdowns.Length < requiredMaterials.Length)
            {
                return Tuple.Create("unverified", "");
            }

            var allChoices = new List<string>();
            bool matchedAny = false;
            for (int i = 0; i < Math.Min(slotDropdowns.Length, requiredMaterials.Length); i++)
            {
                IAccessible dropdown = slotDropdowns[i];
                string targetMaterial = requiredMaterials[i];
                if (!Invoke(dropdown)) return Tuple.Create("unverified", string.Join(" | ", allChoices));
                IAccessible menu = WaitFor(() => AnyPopupMenu(window), 3500);
                if (menu == null)
                {
                    Invoke(dropdown);
                    return Tuple.Create("unverified", string.Join(" | ", allChoices));
                }
                IAccessible[] candidates = Descendants(menu)
                    .Where(element => (Role(element) == MenuItem || Role(element) == ListItem) && IsVisible(element) && Name(element).Length > 0)
                    .ToArray();
                foreach (string choice in candidates.Select(Name).Distinct())
                {
                    if (!allChoices.Contains(choice)) allChoices.Add(choice);
                }
                IAccessible[] matching = candidates.Where(element => MatchesMaterialToken(Name(element), targetMaterial)).ToArray();
                if (matching.Length == 0)
                {
                    if (AnyPopupMenu(window) != null) Invoke(dropdown);
                    return Tuple.Create("mismatch", string.Join(" | ", allChoices));
                }
                if (matching.Length > 1)
                {
                    if (AnyPopupMenu(window) != null) Invoke(dropdown);
                    return Tuple.Create("ambiguous", string.Join(" | ", allChoices));
                }
                string chosenName = Name(matching[0]);
                string clickFailure = ClickMenuItem(menu, matching[0], chosenName, restoreMinimized: true);
                if (clickFailure != null)
                {
                    if (AnyPopupMenu(window) != null) Invoke(dropdown);
                    return Tuple.Create("unverified", string.Join(" | ", allChoices));
                }
                matchedAny = true;
                WaitFor(() => AnyPopupMenu(window) == null ? window : null, 4000);
            }
            return Tuple.Create(matchedAny ? "matched" : "unverified", string.Join(" | ", allChoices));
        }

        private static bool MatchesMaterialToken(string candidateText, string requiredMaterial)
        {
            if (string.IsNullOrWhiteSpace(candidateText) || string.IsNullOrWhiteSpace(requiredMaterial)) return false;
            string hay = candidateText.Trim();
            string needle = requiredMaterial.Trim();
            int index = hay.IndexOf(needle, StringComparison.OrdinalIgnoreCase);
            while (index >= 0)
            {
                bool leftOk = index == 0 || !IsTokenChar(hay[index - 1]);
                int end = index + needle.Length;
                bool rightOk = end == hay.Length || !IsTokenChar(hay[end]);
                if (leftOk && rightOk) return true;
                index = hay.IndexOf(needle, index + 1, StringComparison.OrdinalIgnoreCase);
            }
            return false;
        }

        private static bool IsTokenChar(char ch)
        {
            return char.IsLetterOrDigit(ch) || ch == '-';
        }

        private static IAccessible AnyPopupMenu(IAccessible window)
        {
            IAccessible tooltipMenu = PrinterMenu(window);
            if (tooltipMenu != null) return tooltipMenu;
            IAccessible[] menus = Descendants(window).Where(element =>
            {
                if (!IsVisible(element)) return false;
                int role = Role(element);
                if (role != MenuPopup && role != List) return false;
                return Descendants(element).Any(child =>
                    IsVisible(child) && (Role(child) == MenuItem || Role(child) == ListItem) && Name(child).Length > 0);
            }).Take(2).ToArray();
            return menus.Length == 1 ? menus[0] : null;
        }

        public static string DumpDialog()
        {
            IAccessible window = ConnectWindow();
            if (window == null) return "window-unavailable";
            var lines = new List<string>();
            foreach (IAccessible element in Descendants(window))
            {
                if (!IsVisible(element)) continue;
                int role = Role(element);
                if (role != Dialog && role != ButtonMenu && role != Grouping && role != PushButton
                    && role != StaticText && role != MenuPopup && role != MenuItem && role != List && role != ListItem)
                {
                    continue;
                }
                string name = Name(element).Replace("\r", " ").Replace("\n", " ");
                if (name.Length == 0 && role != Dialog && role != MenuPopup && role != List) continue;
                int state = State(element);
                bool disabled = (state & Unavailable) != 0;
                lines.Add(string.Format("role={0} disabled={1} name={2}", role, disabled ? 1 : 0, name));
                if (lines.Count >= 180) break;
            }
            return string.Join("\n", lines);
        }

        private static IAccessible PrinterMenu(IAccessible window)
        {
            // Connect exposes the popup outside the send dialog, under a tooltip container.
            IAccessible[] menus = Descendants(window).Where(element => {
                if (Role(element) != MenuPopup || !IsVisible(element)) return false;
                IAccessible container = element.accParent as IAccessible;
                return container != null && Role(container) == ToolTip;
            }).Take(2).ToArray();
            return menus.Length == 1 ? menus[0] : null;
        }

        private static IAccessible ConnectWindow()
        {
            Process[] processes = Process.GetProcessesByName("Bambu Connect");
            try
            {
                IntPtr[] windows = processes.Where(process => process.MainWindowHandle != IntPtr.Zero
                    && (process.MainWindowTitle == "Bambu Connect (Beta)" || process.MainWindowTitle == "Bambu Connect"))
                    .Select(process => process.MainWindowHandle).ToArray();
                if (windows.Length != 1) return null;

                IAccessible root;
                Guid interfaceId = typeof(IAccessible).GUID;
                return AccessibleObjectFromWindow(windows[0], ClientObject, ref interfaceId, out root) == 0 ? root : null;
            }
            finally
            {
                foreach (Process process in processes) process.Dispose();
            }
        }

        private static IAccessible Named(IAccessible root, int role, params string[] names)
        {
            return Find(root, element => names.Contains(Name(element), StringComparer.Ordinal) && Role(element) == role);
        }

        private static bool SamePath(string left, string right)
        {
            string a = (left ?? "").Trim().Replace('/', '\\');
            string b = (right ?? "").Trim().Replace('/', '\\');
            return a.Length > 0 && string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        }

        private static bool SameName(string left, string right)
        {
            char[] spaces = { ' ', '\t', '\u00a0' };
            string normalizedLeft = string.Join(" ", left.Split(spaces, StringSplitOptions.RemoveEmptyEntries));
            string normalizedRight = string.Join(" ", right.Split(spaces, StringSplitOptions.RemoveEmptyEntries));
            return normalizedLeft.Length > 0 && string.Equals(normalizedLeft, normalizedRight, StringComparison.OrdinalIgnoreCase);
        }

        private static IAccessible Unique(IAccessible root, int role, params string[] names)
        {
            IAccessible[] matches = Descendants(root).Where(element => Role(element) == role && IsVisible(element)
                && names.Contains(Name(element), StringComparer.Ordinal)).Take(2).ToArray();
            return matches.Length == 1 ? matches[0] : null;
        }

        private static IAccessible Find(IAccessible root, Func<IAccessible, bool> matches)
        {
            return Descendants(root).FirstOrDefault(matches);
        }

        private static IEnumerable<IAccessible> Descendants(IAccessible root)
        {
            int count = root.accChildCount;
            if (count == 0) yield break;
            object[] children = new object[count];
            int obtained;
            if (AccessibleChildren(root, 0, count, children, out obtained) < 0) yield break;

            foreach (IAccessible child in children.Take(obtained).OfType<IAccessible>())
            {
                yield return child;
                foreach (IAccessible descendant in Descendants(child)) yield return descendant;
            }
        }

        private static string Name(IAccessible element)
        {
            return element.get_accName(Self) ?? "";
        }

        private static int Role(IAccessible element)
        {
            object role = element.get_accRole(Self);
            return role is int ? (int)role : 0;
        }

        private static int State(IAccessible element)
        {
            object state = element.get_accState(Self);
            return state is int ? (int)state : Invisible;
        }

        private static bool IsVisible(IAccessible element)
        {
            return (State(element) & Invisible) == 0;
        }

        private static bool Invoke(IAccessible element)
        {
            if (element == null || (State(element) & (Unavailable | Invisible)) != 0
                || String.IsNullOrEmpty(element.get_accDefaultAction(Self))) return false;
            element.accDoDefaultAction(Self);
            return true;
        }

        private static string BringWindowToFront(IntPtr window, bool restoreMinimized)
        {
            if (IsIconic(window))
            {
                if (!restoreMinimized) return "window-minimized";
                ShowWindow(window, SwRestore);
                Thread.Sleep(150);
                if (IsIconic(window)) return "window-minimized";
            }
            if (GetForegroundWindow() == window) return null;

            uint curThread = GetCurrentThreadId();
            for (int attempt = 0; attempt < 3; attempt++)
            {
                IntPtr fg = GetForegroundWindow();
                uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, IntPtr.Zero) : 0;
                bool attached = fgThread != 0 && fgThread != curThread && AttachThreadInput(curThread, fgThread, true);
                try
                {
                    ShowWindow(window, SwShow);
                    BringWindowToTop(window);
                    SetForegroundWindow(window);
                }
                finally
                {
                    if (attached) AttachThreadInput(curThread, fgThread, false);
                }
                if (GetForegroundWindow() == window) return null;
                Thread.Sleep(100);
            }
            return "foreground-unavailable";
        }

        private static string ClickMenuItem(IAccessible menu, IAccessible item, string itemName, bool restoreMinimized = true)
        {
            // Connect closes the menu after accDoDefaultAction without applying the selection.
            if ((State(item) & (Unavailable | Invisible)) != 0) return "device-selection-unavailable";
            IntPtr itemWindow;
            if (WindowFromAccessibleObject(item, out itemWindow) < 0) return "device-selection-unavailable";
            IntPtr window = GetAncestor(itemWindow, 2);
            if (window == IntPtr.Zero) return "device-selection-unavailable";
            string frontError = BringWindowToFront(window, restoreMinimized);
            if (frontError != null) return frontError;

            int left, top, width, height;
            item.accLocation(out left, out top, out width, out height, Self);
            if (width <= 0 || height <= 0) return "device-selection-unavailable";
            Point point = new Point { X = left + width / 2, Y = top + height / 2 };
            if (GetAncestor(WindowFromPoint(point), 2) != window || !IsMenuItemAt(menu, point, itemName)) return "device-selection-unavailable";

            Point cursor;
            if (!GetCursorPos(out cursor) || !SetCursorPos(point.X, point.Y)) return "device-selection-unavailable";
            mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
            mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
            SetCursorPos(cursor.X, cursor.Y);
            return null;
        }

        private static bool IsMenuItemAt(IAccessible menu, Point point, string itemName)
        {
            object target = menu.accHitTest(point.X, point.Y);
            if (target is int)
            {
                object role = menu.get_accRole(target);
                return (Object.Equals(role, MenuItem) || Object.Equals(role, ListItem))
                    && string.Equals(menu.get_accName(target), itemName, StringComparison.Ordinal);
            }
            IAccessible hit = target as IAccessible;
            while (hit != null && Role(hit) != MenuPopup && Role(hit) != List)
            {
                int role = Role(hit);
                if (role == MenuItem || role == ListItem) return string.Equals(Name(hit), itemName, StringComparison.Ordinal);
                hit = hit.accParent as IAccessible;
            }
            return false;
        }

        private static IAccessible WaitFor(Func<IAccessible> find, int timeoutMs = 8000)
        {
            Stopwatch timer = Stopwatch.StartNew();
            do
            {
                try
                {
                    IAccessible element = find();
                    if (element != null) return element;
                }
                catch (COMException)
                {
                    // Connect replaces its accessibility tree while opening a dialog.
                }
                Thread.Sleep(200);
            } while (timer.ElapsedMilliseconds < timeoutMs);
            return null;
        }

        [DllImport("oleacc.dll")]
        private static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId, ref Guid interfaceId,
            [MarshalAs(UnmanagedType.Interface)] out IAccessible element);

        [DllImport("oleacc.dll")]
        private static extern int AccessibleChildren(IAccessible container, int start, int count,
            [Out, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.Struct)] object[] children, out int obtained);

        [DllImport("oleacc.dll")]
        private static extern int WindowFromAccessibleObject(IAccessible element, out IntPtr window);

        [StructLayout(LayoutKind.Sequential)]
        private struct Point
        {
            public int X;
            public int Y;
        }

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr window, int cmdShow);
        [DllImport("user32.dll")]
        private static extern bool BringWindowToTop(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);
        [DllImport("user32.dll")]
        private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")]
        private static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr window, uint flag);
        [DllImport("user32.dll")]
        private static extern bool GetCursorPos(out Point point);
        [DllImport("user32.dll")]
        private static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")]
        private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
    }
}
