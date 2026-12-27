#define MyAppName "Aurion"
#define MyAppVersion "2.13.11"
#define MyAppPublisher "Aurion Project"
#define MyAppExeName "Aurion.exe"

[Setup]
AppId={{E8D799B2-3A58-4C3A-9E5C-6E64B4D72A1B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}

; --- PERMISOS Y PRIVILEGIOS ---
; Instalación por usuario: no salta UAC (cartel amarillo de Windows)
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
UsedUserAreasWarning=no

; --- DESINSTALADOR LIMPIO ---
; Cámbialos a 'yes' para que aparezca en "Configuración > Aplicaciones instaladas" de Windows
CreateUninstallRegKey=yes
UpdateUninstallLogAppName=yes

; --- DINAMISMO DE RUTA ---
; Sugiere esta ruta por defecto (disco C: sin pedir admin), pero PERMITE al usuario pulsar "Examinar"
DefaultDirName={localappdata}\Programs\{#MyAppName}
DisableDirPage=no
; Avisa si la carpeta elegida ya existe
DirExistsWarning=no
; Permite crear la carpeta si no existe
EnableDirDoesntExistWarning=no

DisableProgramGroupPage=yes
OutputDir=Output
OutputBaseFilename=AurionSetup
SetupIconFile=icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; Solo se cierra lo que use los programas de Aurion. Un reproductor abierto desde Aurion no se toca
CloseApplicationsFilter=*.exe

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "extdesktopicon"; Description: "Crear acceso directo a la carpeta de la Extensión en el Escritorio"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; Al instalar encima, lo que ya no existe en esta versión. Los datos antiguos de _internal no se tocan.
Type: filesandordirs; Name: "{app}\_internal\frontend"
Type: filesandordirs; Name: "{app}\_internal\core"
Type: filesandordirs; Name: "{app}\_internal\extension"
Type: files; Name: "{app}\extension\background.js"

[Files]
Source: "dist\Aurion\*"; DestDir: "{app}"; Excludes: "\_internal\VCRUNTIME140*.dll"; Flags: ignoreversion recursesubdirs createallsubdirs
; Las versiones anteriores a la 2.13.7 se las prestaban a mpv: si ya están y son iguales, no se escriben
Source: "dist\Aurion\_internal\VCRUNTIME140*.dll"; DestDir: "{app}\_internal"
Source: "extension\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\{#MyAppName}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\{#MyAppExeName}"
Name: "{userprograms}\{#MyAppName}\Carpeta de la Extensión"; Filename: "{app}\extension"
Name: "{userprograms}\{#MyAppName}\Desinstalar {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon; IconFilename: "{app}\{#MyAppExeName}"
Name: "{userdesktop}\Carpeta Extensión Aurion"; Filename: "{app}\extension"; Tasks: extdesktopicon

[Registry]
; Lo apunta Aurion al abrirse, para que su extensión pueda abrirlo (core/browser_launch.py). Aquí solo se quita al desinstalar.
Root: HKCU; Subkey: "Software\Google\Chrome\NativeMessagingHosts\com.manolilloo.aurion"; Flags: dontcreatekey uninsdeletekey
Root: HKCU; Subkey: "Software\Microsoft\Edge\NativeMessagingHosts\com.manolilloo.aurion"; Flags: dontcreatekey uninsdeletekey

[UninstallDelete]
Type: files; Name: "{localappdata}\Aurion\navegador.json"
; Las cookies cifradas son secretas y se eliminan al desinstalar.
Type: files; Name: "{localappdata}\Aurion\.yt_session.dpapi"
Type: files; Name: "{localappdata}\Aurion\.yt_session.dpapi.tmp"
; Los datos de usuario (configuración e historial) se conservan en AppData.
; Borra recursivamente la carpeta de la aplicación.
;
Type: filesandordirs; Name: "{app}\_internal"
; Actualización a medio preparar (core/updater.py)
Type: filesandordirs; Name: "{app}\.update"
; Borra cualquier archivo residual generado tras la instalación (logs, configs, temp)
Type: files; Name: "{app}\*.json"
Type: files; Name: "{app}\*.log"
; Borra la carpeta de la app entera si queda vacía
Type: dirifempty; Name: "{app}"

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall