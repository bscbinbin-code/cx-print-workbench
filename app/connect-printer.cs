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
        private const int StaticText = 41;
        private const int PushButton = 43;
        private const int ButtonMenu = 57;
        private const int Unavailable = 0x1;
        private const int Invisible = 0x8000;
        private const string DropdownSuffix = " chevron_down";

        public static string Select(string filePath, string fileName, string printerName)
        {
            IAccessible window = WaitFor(ConnectWindow);
            if (window == null) return "window-unavailable";

            IAccessible import = WaitFor(() => Named(window, Dialog, "导入文件", "Import file"));
            if (import == null) return "import-dialog-unavailable";
            if (Find(import, element => Name(element) == filePath) == null) return "import-file-unconfirmed";
            if (!Invoke(Named(import, PushButton, "confirm", "导入Gcode 3MF文件", "Import Gcode 3MF")))
                return "import-button-unavailable";

            IAccessible preview = WaitFor(() => Named(window, ButtonMenu, fileName + DropdownSuffix));
            if (preview == null) return "preview-file-unconfirmed";
            if (!Invoke(Named(window, PushButton, "打印", "Print"))) return "preview-unavailable";

            IAccessible dialog = WaitFor(() => Named(window, Dialog, "发送打印任务至", "Send to print"));
            if (dialog == null) return "send-dialog-unavailable";
            IAccessible dropdown = Find(dialog, element =>
                Role(element) == Grouping && Name(element).EndsWith(DropdownSuffix, StringComparison.Ordinal));
            if (dropdown == null) return "dropdown-unavailable";
            string initialSelection = Name(dropdown);
            if (!Invoke(dropdown))
                return "dropdown-unavailable";

            IAccessible menu = WaitFor(() => PrinterMenu(window));
            if (menu == null) return "menu-unavailable";
            IAccessible[] candidates = Descendants(menu)
                .Where(element => Role(element) == MenuItem && IsVisible(element) && Name(element).Length > 0)
                .ToArray();
            IAccessible[] devices = candidates.Where(element => SameName(Name(element), printerName)).ToArray();
            if (devices.Length > 1) return "ambiguous";
            if (devices.Length == 0)
                return "device-unavailable" + string.Concat(candidates.Select(Name).Distinct().Select(name => "\u001f" + name));

            string actualName = Name(devices[0]);
            if (initialSelection == actualName + DropdownSuffix)
            {
                // Keep the existing device and its supply mapping when it is already correct.
                if (!Invoke(dropdown)) return "dropdown-unavailable";
            }
            else if (!ClickMenuItem(menu, devices[0], actualName))
            {
                return "device-selection-unavailable";
            }

            IAccessible selected = WaitFor(() => {
                IAccessible current = Unique(window, Dialog, "发送打印任务至", "Send to print");
                return current != null && PrinterMenu(window) == null
                    ? Unique(current, Grouping, actualName + DropdownSuffix) : null;
            });
            return selected == null ? "selection-unconfirmed" : "selected\u001f" + actualName;
        }

        public static string SendPrepared(string fileName, string printerName, bool confirmed)
        {
            IAccessible window = ConnectWindow();
            if (window == null) return "window-unavailable";
            IAccessible dialog = Unique(window, Dialog, "发送打印任务至", "Send to print");
            if (dialog == null) return "send-dialog-unavailable";
            if (Unique(window, ButtonMenu, fileName + DropdownSuffix) == null) return "preview-file-unconfirmed";
            if (Unique(dialog, Grouping, printerName + DropdownSuffix) == null) return "selection-unconfirmed";

            IAccessible[] buttons = Descendants(dialog).Where(element => Role(element) == PushButton && IsVisible(element)
                && (Name(element) == "发送" || Name(element) == "Send"
                    || (Name(element) == "confirm" && Named(element, StaticText, "发送", "Send") != null))).Take(2).ToArray();
            if (buttons.Length != 1) return "send-button-unconfirmed";
            IAccessible button = buttons[0];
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
                IntPtr[] windows = processes.Where(process => process.MainWindowTitle == "Bambu Connect (Beta)"
                    || process.MainWindowTitle == "Bambu Connect").Select(process => process.MainWindowHandle).ToArray();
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

        private static bool ClickMenuItem(IAccessible menu, IAccessible item, string printerName)
        {
            // Connect closes the menu after accDoDefaultAction without applying the selection.
            if ((State(item) & (Unavailable | Invisible)) != 0) return false;
            IntPtr itemWindow;
            if (WindowFromAccessibleObject(item, out itemWindow) < 0) return false;
            IntPtr window = GetAncestor(itemWindow, 2);
            if (window == IntPtr.Zero) return false;
            if (GetForegroundWindow() != window) SetForegroundWindow(window);
            if (GetForegroundWindow() != window) return false;

            int left, top, width, height;
            item.accLocation(out left, out top, out width, out height, Self);
            if (width <= 0 || height <= 0) return false;
            Point point = new Point { X = left + width / 2, Y = top + height / 2 };
            if (GetAncestor(WindowFromPoint(point), 2) != window || !IsMenuItemAt(menu, point, printerName)) return false;

            Point cursor;
            if (!GetCursorPos(out cursor) || !SetCursorPos(point.X, point.Y)) return false;
            mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
            mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
            SetCursorPos(cursor.X, cursor.Y);
            return true;
        }

        private static bool IsMenuItemAt(IAccessible menu, Point point, string printerName)
        {
            object target = menu.accHitTest(point.X, point.Y);
            if (target is int)
                return Object.Equals(menu.get_accRole(target), MenuItem) && menu.get_accName(target) == printerName;
            IAccessible hit = target as IAccessible;
            while (hit != null && Role(hit) != MenuPopup)
            {
                if (Role(hit) == MenuItem) return Name(hit) == printerName;
                hit = hit.accParent as IAccessible;
            }
            return false;
        }

        private static IAccessible WaitFor(Func<IAccessible> find)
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
            } while (timer.ElapsedMilliseconds < 8000);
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
        private static extern bool SetForegroundWindow(IntPtr window);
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
