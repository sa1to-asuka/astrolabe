Option Explicit

Dim shell, fileSystem, baseDirectory, candidates, exePath, found
Set shell = CreateObject("WScript.Shell")
Set fileSystem = CreateObject("Scripting.FileSystemObject")
baseDirectory = fileSystem.GetParentFolderName(WScript.ScriptFullName)

candidates = Array( _
    fileSystem.BuildPath(baseDirectory, "release\portable\astrolabe.exe"), _
    fileSystem.BuildPath(baseDirectory, "src-tauri\target\release\astrolabe.exe"), _
    fileSystem.BuildPath(baseDirectory, "src-tauri\target\debug\astrolabe.exe") _
)

found = ""
For Each exePath In candidates
    If fileSystem.FileExists(exePath) Then
        found = exePath
        Exit For
    End If
Next

If found <> "" Then
    shell.Run """" & found & """", 1, False
Else
    MsgBox "Astrolabe executable not found. Run scripts\build-desktop.cmd first.", 48, "Astrolabe"
End If
