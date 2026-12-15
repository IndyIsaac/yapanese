; Custom NSIS fragment, merged into the installer electron-builder generates.
;
; Yapanese is a front end for whisper.cpp, and the installer does not carry
; whisper.cpp or the speech model — together they are far larger than the app
; and the right build depends on the machine. That is a reasonable trade, but
; only if the person running the installer is told about it before they finish
; rather than after they try to dictate. Hence this page.

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Install Yapanese"
  !define MUI_WELCOMEPAGE_TEXT "Local dictation for Windows. Hold a key, talk, and the text lands where your cursor is.$\r$\n$\r$\nOne thing to know before you start:$\r$\n$\r$\nThis installer sets up the app itself. The first time you open it, Yapanese will walk you through a one-time download of the transcription engine and the speech model — roughly 560 MB, or 1.2 GB if you choose the faster NVIDIA GPU build. It picks the right one for your machine and you can change it.$\r$\n$\r$\nDictation is unavailable until that finishes. After it does, everything runs on this computer and nothing is sent anywhere."
  !insertmacro MUI_PAGE_WELCOME
!macroend

; After every install, update included: tell Windows the icons may have
; changed. electron-builder only does this when it writes a desktop shortcut,
; and an update keeps the old shortcuts, so without it Windows can keep
; drawing a cached icon (or the generic one) for the new executable.
!macro customInstall
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend

; Is the app still running? electron-builder's own check asks PowerShell, at
; least three times, and then the old version's uninstaller asks all over
; again. Each one takes 1 to 5 seconds, so an update spent far longer asking
; than installing.
;
; Windows will not open a running program's file for writing, which answers the
; same question in no time. During an update the app is already closing itself,
; so this waits for it, up to 10 seconds. Only if it is still running after
; that, or this is not an update, does the stock check take over: it closes the
; app, or asks the user to.
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  StrCpy $R1 0
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      StrCpy $R1 "free"
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $R0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    ${IfNot} ${Errors}
      FileClose $R0
      StrCpy $R1 "free"
      ${ExitDo}
    ${EndIf}
    ${IfNot} ${isUpdated}
      ${ExitDo}
    ${EndIf}
    ${If} $R1 >= 100
      ${ExitDo}
    ${EndIf}
    IntOp $R1 $R1 + 1
    Sleep 100
  ${Loop}
  ClearErrors
  ${If} $R1 != "free"
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
  ${EndIf}
!macroend
