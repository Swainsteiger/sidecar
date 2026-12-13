# Opens Apple Music and plays the whole library (Library > Songs) with shuffle on.
# Apple Music for Windows has no command line or URL for this, and its song rows ignore UI Automation's
# Invoke and the Enter key, so: open Songs, double-click a random song (the rest of the library is
# queued after it; if nothing was loaded yet, select it and press Play), then turn Shuffle on.
# Shuffle goes last: Apple Music turns it off when a new list starts. The double-click needs the
# window in front; afterwards the window that was in front before gets the focus back, and the mouse
# goes back to where it was.
# Prints one JSON line: {"ok":true} or {"ok":false,"error":"..."}.

$ErrorActionPreference = 'Stop'
$AUMID = 'AppleInc.AppleMusicWin_nzyj5cx40ttqa!App'

function Done($ok, $err) {
  $r = @{ ok = $ok }
  if ($err) { $r.error = $err }
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress))
  exit 0
}

try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  Add-Type -Namespace Sidecar -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
public struct POINT { public int X; public int Y; }
'@
  # UI Automation reports physical pixels; the mouse must use the same.
  [void][Sidecar.Win]::SetProcessDPIAware()
  $A = [System.Windows.Automation.AutomationElement]
  $TS = [System.Windows.Automation.TreeScope]

  function Find-Window {
    $p = Get-Process AppleMusic -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($p) { return $A::FromHandle($p.MainWindowHandle) }
    return $null
  }
  function ById($root, $id) {
    $root.FindFirst($TS::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::AutomationIdProperty, $id)))
  }
  # Wait until $test returns something, up to $seconds.
  function Wait-For($seconds, [scriptblock]$test) {
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until) {
      try { $r = & $test; if ($r) { return $r } } catch { }
      Start-Sleep -Milliseconds 300
    }
    return $null
  }
  # Windows lets a background program bring a window to the front only right after a key press:
  # tap Alt first.
  function To-Front($h) {
    [Sidecar.Win]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [Sidecar.Win]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][Sidecar.Win]::SetForegroundWindow($h)
  }

  $prevFront = [Sidecar.Win]::GetForegroundWindow()
  $win = Find-Window
  $wasMinimized = $false
  if (-not $win) {
    # Started through explorer so it runs as the user, not elevated like Sidecar.
    Start-Process explorer.exe "shell:AppsFolder\$AUMID"
    $win = Wait-For 30 { $w = Find-Window; if ($w -and (ById $w 'Sidebar_Library_Songs')) { $w } }
    if (-not $win) { Done $false 'Apple Music did not open' }
  }
  $hwnd = [IntPtr]$win.Current.NativeWindowHandle
  if ([Sidecar.Win]::IsIconic($hwnd)) {
    $wasMinimized = $true
    [void][Sidecar.Win]::ShowWindow($hwnd, 9)
  }
  To-Front $hwnd

  # Apple Music shows its window before it can play: its volume button turns on once it can.
  if (-not (Wait-For 30 { $v = ById $win 'VolumeButton'; $v -and $v.Current.IsEnabled })) { Done $false 'Apple Music is not ready to play' }

  $songs = Wait-For 10 { ById $win 'Sidebar_Library_Songs' }
  if (-not $songs) { Done $false 'Apple Music has no Songs list' }
  $songs.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()

  $isListItem = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
  # Up to three tries: right after Apple Music opens it can ignore the first click.
  $playing = $null
  for ($try = 0; $try -lt 3 -and -not $playing; $try++) {
    $item = Wait-For 10 {
      $title = ById $win 'PageHeaderTitle'
      if ($title -and $title.Current.Name -eq 'Songs') {
        $list = ById $win 'DataGridListView'
        if ($list) {
          # The list holds more rows than it shows: pick one that is fully on screen.
          $box = $list.Current.BoundingRectangle
          $all = @($list.FindAll($TS::Children, $isListItem) | Where-Object {
              $r = $_.Current.BoundingRectangle
              -not $_.Current.IsOffscreen -and $r.Height -gt 0 -and $r.Top -ge $box.Top -and $r.Bottom -le $box.Bottom
            })
          if ($all.Count) { $all[(Get-Random -Maximum $all.Count)] }
        }
      }
    }
    if (-not $item) { Done $false 'Your library has no songs' }

    $before = (ById $win 'LCD').Current.Name
    $r = $item.Current.BoundingRectangle
    # Left of the middle of the row: the album column, clear of the row's "..." button.
    $x = [int]($r.Left + $r.Width * 0.4)
    $y = [int]($r.Top + $r.Height / 2)
    $old = New-Object Sidecar.Win+POINT
    [void][Sidecar.Win]::GetCursorPos([ref]$old)
    # A window that just opened can lose the focus while it settles: bring it back before clicking.
    if (-not (Wait-For 3 { if ([Sidecar.Win]::GetForegroundWindow() -ne $hwnd) { To-Front $hwnd; $false } else { $true } })) { continue }
    [void][Sidecar.Win]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 80
    foreach ($i in 1, 2) {
      [Sidecar.Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero) # left down
      [Sidecar.Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) # left up
      Start-Sleep -Milliseconds 60
    }
    [void][Sidecar.Win]::SetCursorPos($old.X, $old.Y)

    $started = {
      $b = ById $win 'TransportControl_PlayPauseStop'
      $lcd = ById $win 'LCD'
      if ($b -and $b.Current.Name -eq 'Pause' -and $lcd -and $lcd.Current.Name -ne $before) { $true }
    }
    $playing = Wait-For 3 $started
    if (-not $playing) {
      # With nothing loaded yet (just opened), a double-click only selects the row; the Play button
      # then plays the selected song, with the rest of the list after it.
      $b = ById $win 'TransportControl_PlayPauseStop'
      if ($b -and $b.Current.Name -eq 'Play') {
        $item.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $playing = Wait-For 4 $started
      }
    }
  }
  if (-not $playing) { Done $false 'Apple Music did not start playing' }

  $shuffle = Wait-For 5 { ById $win 'ShuffleButton' }
  if ($shuffle) {
    $tp = $shuffle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ([string]$tp.Current.ToggleState -ne 'On') { $tp.Toggle() }
  }

  # Put things back the way they were.
  if ($wasMinimized) { [void][Sidecar.Win]::ShowWindow($hwnd, 6) }
  if ($prevFront -ne [IntPtr]::Zero -and $prevFront -ne $hwnd) { To-Front $prevFront }
  Done $true $null
} catch {
  Done $false $_.Exception.Message
}
