# Sidecar Windows helper: one long-running PowerShell process.
# Every second it prints a JSON line with now-playing info (Windows media controls), mic/speaker mute,
# volume and network byte counters. It reads commands on stdin, one per line: "<id> <command> [arg]",
# and answers {"ack":id,"ok":true|false,...}. Commands: playpause next prev micmute mute volup voldown vol <0-100>
# shuffle musicup musicdown (the playing app's own volume in the Volume Mixer, not the PC's)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p);
  int GetChannelCount(out uint c); int SetMasterVolumeLevel(float l, ref Guid g);
  int SetMasterVolumeLevelScalar(float l, ref Guid g); int GetMasterVolumeLevel(out float l);
  int GetMasterVolumeLevelScalar(out float l); int SetChannelVolumeLevel(uint c, float l, ref Guid g);
  int SetChannelVolumeLevelScalar(uint c, float l, ref Guid g); int GetChannelVolumeLevel(uint c, out float l);
  int GetChannelVolumeLevelScalar(uint c, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid g);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid iid, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  int OpenPropertyStore(int access, out IntPtr store);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
  int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
// Per-app volume (what the Volume Mixer shows per app): sessions on the speakers, by process id.
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
  int GetAudioSessionControl(IntPtr guid, uint flags, out IntPtr ctl);
  int GetSimpleAudioVolume(IntPtr guid, uint flags, out IntPtr vol);
  int GetSessionEnumerator(out IAudioSessionEnumerator e);
}
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator {
  int GetCount(out int n);
  int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object s);
}
[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  int GetState(out int s); int GetDisplayName(out IntPtr n); int SetDisplayName(IntPtr n, IntPtr g);
  int GetIconPath(out IntPtr p); int SetIconPath(IntPtr p, IntPtr g); int GetGroupingParam(out Guid g);
  int SetGroupingParam(IntPtr a, IntPtr b); int RegisterAudioSessionNotification(IntPtr n);
  int UnregisterAudioSessionNotification(IntPtr n);
  int GetSessionIdentifier(out IntPtr s); int GetSessionInstanceIdentifier(out IntPtr s);
  int GetProcessId(out uint pid);
}
// The session objects refuse ISimpleAudioVolume (E_NOINTERFACE, seen on this PC) but give out the
// per-channel volume, which scales the app's sound the same way.
[ComImport, Guid("1C158861-B533-4B30-B1CF-E853E51C59B8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IChannelAudioVolume {
  int GetChannelCount(out uint c);
  int SetChannelVolume(uint i, float l, ref Guid g);
  int GetChannelVolume(uint i, out float l);
}
public static class SidecarAudio {
  static IMMDevice Device(int flow, int role) {
    var e = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
    IMMDevice d;
    int hr = e.GetDefaultAudioEndpoint(flow, role, out d);
    if (hr != 0) return null;
    return d;
  }
  static IAudioEndpointVolume Vol(IMMDevice d) {
    if (d == null) return null;
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    object o;
    if (d.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return null;
    return (IAudioEndpointVolume)o;
  }
  // flow 0 = speakers, 1 = microphone. Returns -1 when there is no such device.
  public static int GetMute(int flow) {
    var v = Vol(Device(flow, 0)); if (v == null) return -1;
    bool m; v.GetMute(out m); return m ? 1 : 0;
  }
  public static int ToggleMute(int flow) {
    IMMDevice main = Device(flow, 0);
    var v = Vol(main); if (v == null) return -1;
    bool m; v.GetMute(out m);
    bool next = !m; Guid ctx = Guid.Empty;
    v.SetMute(next, ref ctx);
    try {
      IMMDevice comms = Device(flow, 2);
      string a, b; main.GetId(out a); comms.GetId(out b);
      if (a != b) Vol(comms).SetMute(next, ref ctx);
    } catch { }
    return next ? 1 : 0;
  }
  public static int GetVolume() {
    var v = Vol(Device(0, 0)); if (v == null) return -1;
    float l; v.GetMasterVolumeLevelScalar(out l); return (int)Math.Round(l * 100);
  }
  public static int SetVolume(int pct) {
    var v = Vol(Device(0, 0)); if (v == null) return -1;
    Guid ctx = Guid.Empty;
    v.SetMasterVolumeLevelScalar(Math.Max(0, Math.Min(100, pct)) / 100f, ref ctx);
    if (pct > 0) { bool m; v.GetMute(out m); if (m) v.SetMute(false, ref ctx); }
    return GetVolume();
  }
  // The volume controls of every speaker session that belongs to one of these processes.
  static System.Collections.Generic.List<IChannelAudioVolume> AppVols(int[] pids) {
    var list = new System.Collections.Generic.List<IChannelAudioVolume>();
    if (pids == null || pids.Length == 0) return list;
    IMMDevice d = Device(0, 0); if (d == null) return list;
    Guid iid = typeof(IAudioSessionManager2).GUID;
    object o;
    if (d.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return list;
    IAudioSessionEnumerator en;
    if (((IAudioSessionManager2)o).GetSessionEnumerator(out en) != 0) return list;
    int n; en.GetCount(out n);
    for (int i = 0; i < n; i++) {
      object s;
      if (en.GetSession(i, out s) != 0) continue;
      var c = s as IAudioSessionControl2; if (c == null) continue;
      uint pid; if (c.GetProcessId(out pid) != 0) continue;
      if (Array.IndexOf(pids, (int)pid) < 0) continue;
      var v = s as IChannelAudioVolume; if (v != null) list.Add(v);
    }
    return list;
  }
  // -1: the app has no sound session (yet). Reports the loudest channel of the first session.
  public static int GetAppVolume(int[] pids) {
    var l = AppVols(pids); if (l.Count == 0) return -1;
    uint k; l[0].GetChannelCount(out k);
    float best = 0;
    for (uint i = 0; i < k; i++) { float x; l[0].GetChannelVolume(i, out x); if (x > best) best = x; }
    return (int)Math.Round(best * 100);
  }
  public static int SetAppVolume(int[] pids, int pct) {
    var l = AppVols(pids); if (l.Count == 0) return -1;
    Guid ctx = Guid.Empty;
    float f = Math.Max(0, Math.Min(100, pct)) / 100f;
    foreach (var v in l) {
      uint k; v.GetChannelCount(out k);
      for (uint i = 0; i < k; i++) v.SetChannelVolume(i, f, ref ctx);
    }
    return GetAppVolume(pids);
  }
}
'@

# ---------- media (Windows global media transport controls) ----------
$media = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($op, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(3000)) { throw 'timeout' }
    $task.Result
  }
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $readerCtor = [Windows.Storage.Streams.DataReader].GetConstructor([type[]]@([Windows.Storage.Streams.IInputStream]))
  $media = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
} catch {
  [Console]::Out.WriteLine((@{ warn = "media unavailable: $($_.Exception.Message)" } | ConvertTo-Json -Compress))
}

# Apple Music doesn't report or accept shuffle through the media session: use its Shuffle button
# (UI Automation). The button is found once and kept until it goes stale.
$amShuffleBtn = $null
$amShuffleAt = [DateTime]::MinValue
$amShuffleState = $null
function Get-AMShuffleButton {
  if ($script:amShuffleBtn) { return $script:amShuffleBtn }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $p = Get-Process AppleMusic -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) { return $null }
  $A = [System.Windows.Automation.AutomationElement]
  $root = $A::FromHandle($p.MainWindowHandle)
  $script:amShuffleBtn = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::AutomationIdProperty, 'ShuffleButton')))
  return $script:amShuffleBtn
}
function Get-AMShuffle([switch]$Toggle) {
  try {
    $b = Get-AMShuffleButton
    if (-not $b) { return $null }
    $tp = $b.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ($Toggle) { $tp.Toggle() }
    return [string]$tp.Current.ToggleState -eq 'On'
  } catch {
    $script:amShuffleBtn = $null
    return $null
  }
}

$lastArtKey = ''
$lastArt = ''
$artChecks = @()
$propsCache = $null
$propsKey = ''
$propsAt = [DateTime]::MinValue

function Get-Media {
  if (-not $media) { return $null }
  $s = $media.GetCurrentSession()
  if (-not $s) { return $null }
  $pb = $s.GetPlaybackInfo()
  $tl = $s.GetTimelineProperties()
  $app = $s.SourceAppUserModelId
  # Properties change only with the track; refresh them every 2 s.
  if (((Get-Date) - $script:propsAt).TotalSeconds -ge 2 -or $script:propsKey -ne $app) {
    $script:propsCache = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $script:propsKey = $app
    $script:propsAt = Get-Date
  }
  $p = $script:propsCache
  $status = [int]$pb.PlaybackStatus
  $pos = $tl.Position.TotalSeconds
  # Position is reported as of LastUpdatedTime; advance it while playing.
  if ($status -eq 4 -and $tl.LastUpdatedTime.Year -gt 2000) {
    $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds
  }
  $dur = ($tl.EndTime - $tl.StartTime).TotalSeconds
  if ($dur -gt 0 -and $pos -gt $dur) { $pos = $dur }
  $key = "$app|$($p.Title)|$($p.Artist)|$($p.AlbumTitle)"
  # Apple Music changes the title before the cover: a read right after a track change can return the
  # previous song's cover. Read it again 2, 5 and 10 s later, and report it only when it changed.
  if ($key -ne $script:lastArtKey) {
    $script:lastArtKey = $key
    $now = Get-Date
    $script:artChecks = @($now, $now.AddSeconds(2), $now.AddSeconds(5), $now.AddSeconds(10))
  }
  if ($script:artChecks.Count -and (Get-Date) -ge $script:artChecks[0]) {
    $script:artChecks = @($script:artChecks | Select-Object -Skip 1)
    # The cached properties may be from before the change: read them fresh.
    $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $script:propsCache = $p; $script:propsAt = Get-Date
    $art = ''
    try {
      if ($p.Thumbnail) {
        $stream = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
        # The stream arrives as a bare COM object; call its interfaces through reflection.
        $size = [Windows.Storage.Streams.IRandomAccessStream].GetProperty('Size').GetValue($stream)
        if ($size -gt 0 -and $size -lt 8MB) {
          $reader = $script:readerCtor.Invoke(@($stream))
          $n = Await ($reader.LoadAsync([uint32]$size)) ([uint32])
          $bytes = New-Object byte[] $n
          $reader.ReadBytes($bytes)
          $art = [Convert]::ToBase64String($bytes)
          $reader.Dispose()
        }
      }
    } catch { }
    if ($art -ne $script:lastArt) {
      $script:lastArt = $art
      [Console]::Out.WriteLine((@{ art = $art; key = $key } | ConvertTo-Json -Compress))
    }
  }
  $shuffle = $null
  if ($pb.Controls.IsShuffleEnabled -and $pb.IsShuffleActive -ne $null) { $shuffle = [bool]$pb.IsShuffleActive }
  elseif ($app -like 'AppleInc.AppleMusic*') {
    if (((Get-Date) - $script:amShuffleAt).TotalSeconds -ge 2) {
      $script:amShuffleState = Get-AMShuffle
      $script:amShuffleAt = Get-Date
    }
    $shuffle = $script:amShuffleState
  }
  return @{
    app = $app
    title = [string]$p.Title
    artist = [string]$p.Artist
    album = [string]$p.AlbumTitle
    status = $status # 4 playing, 5 paused
    pos = [math]::Round($pos, 1)
    dur = [math]::Round($dur, 1)
    key = $key
    shuffle = $shuffle
  }
}

function Invoke-Media($action) {
  if (-not $media) { return $false }
  $s = $media.GetCurrentSession()
  if (-not $s) { return $false }
  switch ($action) {
    'playpause' { return Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
    'next' { return Await ($s.TrySkipNextAsync()) ([bool]) }
    'prev' { return Await ($s.TrySkipPreviousAsync()) ([bool]) }
    'shuffle' {
      $pb = $s.GetPlaybackInfo()
      if (-not $pb.Controls.IsShuffleEnabled) {
        if ($s.SourceAppUserModelId -like 'AppleInc.AppleMusic*') {
          $r = Get-AMShuffle -Toggle
          $script:amShuffleState = $r; $script:amShuffleAt = Get-Date
          return $r -ne $null
        }
        return $false
      }
      return Await ($s.TryChangeShuffleActiveAsync(-not [bool]$pb.IsShuffleActive)) ([bool])
    }
  }
  return $false
}

# Process ids of the app behind the current media session, for its own volume in the mixer.
function Get-MusicPids {
  if (-not $media) { return [int[]]@() }
  $s = $media.GetCurrentSession()
  if (-not $s) { return [int[]]@() }
  $id = [string]$s.SourceAppUserModelId
  $names = $null
  # Apple Music plays its sound from a helper process, AMPLibraryAgent.
  if ($id -like 'AppleInc.AppleMusic*') { $names = 'AppleMusic', 'AMPLibraryAgent' }
  elseif ($id -match 'spotify') { $names = 'Spotify' }
  elseif ($id -match '([^\\/!]+)\.exe$') { $names = $Matches[1] }
  if (-not $names) { return [int[]]@() }
  return [int[]]@(Get-Process -Name $names -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
}

function Step-MusicVolume($delta) {
  $pids = Get-MusicPids
  if ($pids.Count -eq 0) { throw 'No music app playing' }
  $cur = [SidecarAudio]::GetAppVolume($pids)
  if ($cur -lt 0) { throw 'The music app has no sound yet' }
  return [SidecarAudio]::SetAppVolume($pids, $cur + $delta)
}

function Send-Key($code) {
  (New-Object -ComObject WScript.Shell).SendKeys([string][char]$code)
}

# ---------- network counters ----------
function Get-NetBytes {
  $rx = [int64]0; $tx = [int64]0
  foreach ($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($n.OperationalStatus -ne 'Up') { continue }
    if ($n.NetworkInterfaceType -eq 'Loopback' -or $n.NetworkInterfaceType -eq 'Tunnel') { continue }
    if ($n.Description -match 'Virtual|Hyper-V|VMware|VirtualBox|WAN Miniport|Bluetooth|Remote NDIS') { continue }
    try {
      $st = $n.GetIPStatistics()
      $rx += $st.BytesReceived; $tx += $st.BytesSent
    } catch { }
  }
  return @{ rx = $rx; tx = $tx }
}

# ---------- main loop ----------
# Console.In.ReadLineAsync blocks in Windows PowerShell, so read the raw stdin stream on the thread pool.
$stdin = [Console]::OpenStandardInput()
$buf = New-Object byte[] 4096
$readTask = $stdin.ReadAsync($buf, 0, $buf.Length)
$pendingText = ''
$lines = New-Object System.Collections.Generic.Queue[string]
$nextTick = [DateTime]::MinValue

while ($true) {
  if ($readTask.IsCompleted) {
    $n = $readTask.Result
    if ($n -le 0) { break } # stdin closed: the companion went away
    $pendingText += [System.Text.Encoding]::UTF8.GetString($buf, 0, $n)
    $chunks = $pendingText -split "`n"
    for ($i = 0; $i -lt $chunks.Count - 1; $i++) { if ($chunks[$i].Trim()) { $lines.Enqueue($chunks[$i]) } }
    $pendingText = $chunks[$chunks.Count - 1]
    $readTask = $stdin.ReadAsync($buf, 0, $buf.Length)
  }
  while ($lines.Count -gt 0) {
    $line = $lines.Dequeue()
    $parts = $line.Trim() -split '\s+'
    $id = $parts[0]; $cmd = $parts[1]; $arg = $parts[2]
    $reply = @{ ack = $id; ok = $true }
    try {
      switch ($cmd) {
        'micmute' { $r = [SidecarAudio]::ToggleMute(1); if ($r -lt 0) { $reply.ok = $false; $reply.error = 'No microphone found' } else { $reply.micMuted = [bool]$r } }
        'mute' { $r = [SidecarAudio]::ToggleMute(0); if ($r -lt 0) { $reply.ok = $false; $reply.error = 'No speakers found' } else { $reply.spkMuted = [bool]$r } }
        'volup' { $reply.volume = [SidecarAudio]::SetVolume([SidecarAudio]::GetVolume() + 4) }
        'voldown' { $reply.volume = [SidecarAudio]::SetVolume([SidecarAudio]::GetVolume() - 4) }
        'vol' { $reply.volume = [SidecarAudio]::SetVolume([int]$arg) }
        'musicup' { $reply.musicVolume = Step-MusicVolume 5 }
        'musicdown' { $reply.musicVolume = Step-MusicVolume -5 }
        'shuffle' {
          $done = $false
          try { $done = Invoke-Media 'shuffle' } catch { }
          if (-not $done) { $reply.ok = $false; $reply.error = 'This player has no shuffle' }
        }
        { $_ -in 'playpause', 'next', 'prev' } {
          $done = $false
          try { $done = Invoke-Media $cmd } catch { }
          if (-not $done) {
            # No media session that accepts commands: fall back to the media keys.
            $codes = @{ playpause = 179; next = 176; prev = 177 }
            Send-Key $codes[$cmd]
          }
        }
        default { $reply.ok = $false; $reply.error = "unknown command $cmd" }
      }
    } catch {
      $reply.ok = $false; $reply.error = $_.Exception.Message
    }
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
    $nextTick = [DateTime]::MinValue # report the new state right away
  }

  if ((Get-Date) -ge $nextTick) {
    $nextTick = (Get-Date).AddMilliseconds(1000)
    $state = @{ t = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
    try { $state.media = Get-Media } catch { $state.media = $null }
    try {
      $state.micMuted = [SidecarAudio]::GetMute(1)
      $state.spkMuted = [SidecarAudio]::GetMute(0)
      $state.volume = [SidecarAudio]::GetVolume()
    } catch { }
    try { if ($state.media) { $state.musicVolume = [SidecarAudio]::GetAppVolume((Get-MusicPids)) } } catch { }
    try { $state.net = Get-NetBytes } catch { }
    [Console]::Out.WriteLine(($state | ConvertTo-Json -Compress -Depth 4))
  }
  Start-Sleep -Milliseconds 50
}
