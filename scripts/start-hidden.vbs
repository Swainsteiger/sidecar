' Starts the Sidecar companion with no window, and starts it again whenever it exits (after a
' crash, or when its code changes). Used by the "Sidecar" scheduled task, so it keeps admin rights.
' Argument 1: full path to node.exe. Output goes to %USERPROFILE%\.sidecar\sidecar.log.
' To stop it for good, use scripts\install-startup.ps1 -Uninstall (or -Stop).
Option Explicit
Dim fso, sh, root, nodeExe, logDir, logFile, stopFile, env, started
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If WScript.Arguments.Count > 0 Then nodeExe = WScript.Arguments(0) Else nodeExe = "node"
logDir = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.sidecar"
If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir
logFile = logDir & "\sidecar.log"
stopFile = logDir & "\stop"
If fso.FileExists(stopFile) Then fso.DeleteFile stopFile
Set env = sh.Environment("PROCESS")
env("SIDECAR_SUPERVISED") = "1"
sh.CurrentDirectory = root
Do
  ' Start a fresh log once it passes 5 MB.
  If fso.FileExists(logFile) Then
    If fso.GetFile(logFile).Size > 5242880 Then fso.DeleteFile logFile
  End If
  started = Timer
  sh.Run "cmd.exe /d /c """"" & nodeExe & """ """ & root & "\companion\main.ts"" >> """ & logFile & """ 2>&1""", 0, True
  If fso.FileExists(stopFile) Then Exit Do
  ' Quick repeated crashes: back off a little.
  If Abs(Timer - started) < 10 Then WScript.Sleep 10000 Else WScript.Sleep 1000
Loop
