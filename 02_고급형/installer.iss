; Inno Setup 6 Script — 린클 서커스단 고급형 LinMonitor (Nuitka 암호화 EXE + LinUpdater.exe)
; 사용자 폴더(%LOCALAPPDATA%\LinMonitor)에 설치되므로 자동 업데이트 시 관리자 권한(UAC)이 필요 없습니다.

#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "dist_nuitka\서커스단_고급형"
#endif
#ifndef OutputDir
  #define OutputDir "dist_nuitka"
#endif
#ifndef LangFile
  #define LangFile "compiler:Default.isl"
#endif

[Setup]
AppId={{9D3A5F22-6C01-4B42-AD5E-802B3312C002}
AppName=LinMonitor 고급형
AppVersion={#MyAppVersion}
AppPublisher=서커스단
DefaultDirName={localappdata}\LinMonitor
DefaultGroupName=LinMonitor 고급형
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=LinMonitor_v9_Setup_v{#MyAppVersion}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
UninstallDisplayName=LinMonitor 고급형

[Languages]
Name: "mainlang"; MessagesFile: "{#LangFile}"

[Tasks]
Name: "desktopicon"; Description: "바탕화면에 바로가기 만들기"; GroupDescription: "추가 옵션:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\LinMonitor 고급형"; Filename: "{app}\LinMonitor_v9.exe"; WorkingDir: "{app}"
Name: "{group}\LinMonitor 고급형 제거"; Filename: "{uninstallexe}"
Name: "{autodesktop}\LinMonitor 고급형"; Filename: "{app}\LinMonitor_v9.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\LinMonitor_v9.exe"; Description: "LinMonitor 고급형 지금 실행"; Flags: nowait postinstall skipifsilent
