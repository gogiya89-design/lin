; Inno Setup 6 Script — 린클 서커스단 보급형 (Nuitka 암호화 EXE + LinUpdater.exe)
; 사용자 폴더(%LOCALAPPDATA%\CircusStandard)에 설치되므로 자동 업데이트 시 관리자 권한(UAC)이 필요 없습니다.

#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "dist_nuitka\서커스단_보급형"
#endif
#ifndef OutputDir
  #define OutputDir "dist_nuitka"
#endif
#ifndef LangFile
  #define LangFile "compiler:Default.isl"
#endif

[Setup]
AppId={{8C2F4E11-5B90-4A31-9C4D-7F1A2201B001}
AppName=서커스단 보급형
AppVersion={#MyAppVersion}
AppPublisher=서커스단
DefaultDirName={localappdata}\CircusStandard
DefaultGroupName=서커스단 보급형
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=CircusStandard_Setup_v{#MyAppVersion}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
UninstallDisplayName=서커스단 보급형

[Languages]
Name: "mainlang"; MessagesFile: "{#LangFile}"

[Tasks]
Name: "desktopicon"; Description: "바탕화면에 바로가기 만들기"; GroupDescription: "추가 옵션:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\서커스단 보급형"; Filename: "{app}\CircusStandard.exe"; WorkingDir: "{app}"
Name: "{group}\서커스단 보급형 제거"; Filename: "{uninstallexe}"
Name: "{autodesktop}\서커스단 보급형"; Filename: "{app}\CircusStandard.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\CircusStandard.exe"; Description: "서커스단 보급형 지금 실행"; Flags: nowait postinstall skipifsilent
