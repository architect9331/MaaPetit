; MaaPetit installer script (Inno Setup 7).
; The release packager fills the @@ placeholders from the staged runtime.
; Manual local examples:
;   ISCC.exe --define=AppVersion=0.2.6 --define=AppSource=... maapetit.iss

#define AppName "MaaPetit"
#define AppVersion "@@APP_VERSION@@"
#define AppSource "@@APP_SOURCE@@"
#define AppOutputDir "@@APP_OUTPUT_DIR@@"
#define AppOutputBase "@@APP_OUTPUT_BASE@@"
#define AppIcon "@@APP_ICON@@"
#define AppWizardImage "@@APP_WIZARD_IMAGE@@"
#define AppLicenseZh "@@APP_LICENSE_ZH@@"
#define AppLicenseEn "@@APP_LICENSE_EN@@"

[Setup]
AppId={{B7E4C2A1-3F6D-4E8A-9C1B-5D2F7A9E3C64}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=MaaPetit
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
DisableWelcomePage=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
OutputDir={#AppOutputDir}
OutputBaseFilename={#AppOutputBase}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\MaaPetit.exe
SetupIconFile={#AppIcon}
WizardImageFile={#AppWizardImage}

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"; LicenseFile: "{#AppLicenseZh}"
Name: "english"; MessagesFile: "compiler:Default.isl"; LicenseFile: "{#AppLicenseEn}"

[Files]
Source: "{#AppSource}\*"; DestDir: "{app}"; Excludes: "cache\*,logs\*,debug\*,debug_exports\*,*.pdb,*.log"; Flags: ignoreversion recursesubdirs createallsubdirs

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\MaaPetit.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\MaaPetit.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MaaPetit.exe"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\cache"
Type: filesandordirs; Name: "{app}\debug"
Type: filesandordirs; Name: "{app}\debug_exports"
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\config"
Type: dirifempty; Name: "{app}"
