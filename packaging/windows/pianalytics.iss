; Inno Setup script for the Windows installer. Built by .github/workflows/release.yml:
;   iscc /DAppVersion=2.2.0 packaging\windows\pianalytics.iss   (after PyInstaller has made dist\Pianalytics)
; Installs for the current user only (no administrator rights needed), into %LOCALAPPDATA%\Programs.
; Your pieces and progress live in %LOCALAPPDATA%\Pianalytics and are kept when the app is uninstalled.
; The app updates itself by running a newer copy of this installer with /VERYSILENT (server/pianalytics/updater.py);
; with /relaunch=1 too ("Restart to update") the app is opened again when the install is done.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6C3F0E1A-3B7D-4D3A-9B2E-5A1C2F7E8D41}
AppName=Pianalytics
AppVersion={#AppVersion}
AppVerName=Pianalytics {#AppVersion}
AppPublisher=Pianalytics
AppPublisherURL=https://github.com/AaronMathew026/Pianalytics
AppSupportURL=https://github.com/AaronMathew026/Pianalytics/issues
DefaultDirName={localappdata}\Programs\Pianalytics
DefaultGroupName=Pianalytics
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\..\dist
OutputBaseFilename=Pianalytics-{#AppVersion}-windows-x64-setup
SetupIconFile=pianalytics.ico
UninstallDisplayIcon={app}\Pianalytics.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\..\dist\Pianalytics\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Pianalytics"; Filename: "{app}\Pianalytics.exe"
Name: "{group}\Uninstall Pianalytics"; Filename: "{uninstallexe}"
Name: "{userdesktop}\Pianalytics"; Filename: "{app}\Pianalytics.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Pianalytics.exe"; Description: "{cm:LaunchProgram,Pianalytics}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\Pianalytics.exe"; Flags: nowait; Check: RelaunchAfterUpdate

[Code]
function RelaunchAfterUpdate: Boolean;
begin
  Result := ExpandConstant('{param:relaunch|0}') = '1';
end;
