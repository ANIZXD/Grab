Set WshShell = CreateObject("WScript.Shell")
strPath = "C:\Users\ay660\grab"
WshShell.CurrentDirectory = strPath
WshShell.Run "node helper/server.mjs", 1, False
