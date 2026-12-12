; Serviço do Windows do E-System (acesso ao UAC e à tela de bloqueio)

!macro esystemStopService
  nsExec::Exec 'sc.exe stop ESystemRemoteAccess'
  Sleep 2000
  nsExec::Exec 'taskkill.exe /F /IM esystem-agent.exe'
  nsExec::Exec 'taskkill.exe /F /IM esystem-service.exe'
!macroend

!macro customInit
  !insertmacro esystemStopService
!macroend

!macro customInstall
  ; permite que o botão Ctrl+Alt+Del funcione pelo acesso remoto
  WriteRegDWORD HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" "SoftwareSASGeneration" 3
  nsExec::ExecToLog '"$INSTDIR\resources\native\esystem-service.exe" install'
!macroend

!macro customUnInit
  !insertmacro esystemStopService
  nsExec::Exec 'sc.exe delete ESystemRemoteAccess'
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadEnvStr $0 PROGRAMDATA
    Delete "$0\E-System\host\local-api.json"
  ${endIf}
!macroend
