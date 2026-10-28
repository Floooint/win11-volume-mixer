; 安装包的自定义设置，由 tauri.conf.json 的 bundle.windows.nsis.installerHooks 引入。
; 本文件在安装包页面定义之前引入，因此可以设置完成页的选项。

; 完成页的“创建桌面快捷方式”默认不勾选：托盘程序平时从托盘和开始菜单打开，用不到桌面快捷方式。
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

; 卸载时勾选了“删除应用数据”：设置保存在安装目录（见 config.rs），默认的卸载只删 %APPDATA% 下的目录，
; 这里再删掉安装目录中的设置文件和目录本身。覆盖安装（/UPDATE）时不删，保留设置。
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    Delete "$INSTDIR\settings.json"
    Delete "$INSTDIR\settings.json.tmp"
    Delete "$INSTDIR\settings.json.bad"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
