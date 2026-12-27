; electron-builder keeps a copy of the installer for its updater. There is no updater, so the copy would only take up space.
!macro customInstall
  RMDir /r "$LOCALAPPDATA\notepelago-updater"
!macroend
