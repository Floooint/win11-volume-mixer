; 安装包的自定义设置，由 tauri.conf.json 的 bundle.windows.nsis.installerHooks 引入。
; 本文件在安装包页面定义之前引入，因此可以设置完成页的选项。

; 完成页的“创建桌面快捷方式”默认不勾选：托盘程序平时从托盘和开始菜单打开，用不到桌面快捷方式。
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

; 卸载前还原被增幅器、音量减小压低的应用（见 lib.rs 的 RESTORE_ARG）。之后安装包会强制结束程序，
; 不还原的话这些应用一直很小声。程序在运行时，这次启动的进程会让它正常退出并随即结束，所以再等它退出：
; 运行中的 exe 无法以写方式打开，最多等 5 秒。覆盖安装（/UPDATE）时不用，新版本启动后会还原。
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --restore-volumes'
    StrCpy $R9 0
    restore_wait:
      ClearErrors
      FileOpen $R8 "$INSTDIR\${MAINBINARYNAME}.exe" a
      ${IfNot} ${Errors}
        FileClose $R8
        Goto restore_done
      ${EndIf}
      IntOp $R9 $R9 + 1
      ${If} $R9 < 50
        Sleep 100
        Goto restore_wait
      ${EndIf}
    restore_done:
  ${EndIf}
!macroend

; 卸载时勾选了“删除应用数据”：设置保存在安装目录（见 config.rs），默认的卸载只删 %APPDATA% 下的目录，
; 这里再删掉安装目录中的设置文件和目录本身。覆盖安装（/UPDATE）时不删，保留设置。
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    Delete "$INSTDIR\settings.json"
    Delete "$INSTDIR\settings.json.tmp"
    Delete "$INSTDIR\settings.json.bad"
    ; 增幅器的恢复文件（见 config.rs 的 AMP_RECOVERY_FILE）
    Delete "$INSTDIR\amp-restore.json"
    Delete "$INSTDIR\amp-restore.json.tmp"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
