// packages/daemon/native/scripts/windows-paste-target.cs

using System;
using System.Runtime.InteropServices;

public static class SimpleSttPaste {
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  // This is an explicit operator Ctrl+V, not an editable-field search.
  // Match Factory: fence only the foreground window for the transaction.
  public static IntPtr Capture() {
    return GetForegroundWindow();
  }

  public static void AssertTarget(IntPtr expected) {
    if (GetForegroundWindow() != expected)
      throw new InvalidOperationException("target_changed");
  }

  public static void DispatchPaste(IntPtr target) {
    AssertTarget(target);
    try {
      System.Windows.Forms.SendKeys.SendWait("^v");
    } catch (Exception) {
      // SendWait can throw after submitting input; never replay it.
      throw new InvalidOperationException("input_unconfirmed");
    }
  }
}
