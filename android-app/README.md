# Samsung Smart Remote — Android

Este módulo cria um aplicativo Android instalável com a interface web atual empacotada localmente. A V1.0 e a branch web principal permanecem preservadas.

## Power / Wake-on-Wireless-LAN

- Quando a TV está ligada e o controle conectado, o aplicativo consulta `http://<IP-DA-TV>:8001/api/v2/` e salva o campo `device.wifiMac` no armazenamento privado do Android.
- Quando a TV está em standby e o usuário toca em Power com o WebSocket desconectado, o app envia um pacote mágico UDP para a porta 9: broadcast global, broadcast direcionado da rede atual e unicast para o IP salvo.
- O pacote é enviado cinco vezes, com intervalo de 250 ms.
- Depois do envio, a interface tenta reconectar automaticamente.
- O MAC não é fixado no código: é lido da própria TV após uma conexão bem-sucedida.

A TV precisa suportar e estar configurada para despertar pela rede. Na TU8000, verifique:
- Configurações > Geral > Rede > Configurações avançadas > Ligar com dispositivo móvel (Power On with Mobile): ativado.
- Configurações > Geral > Rede > Configurações avançadas > IP Remote: ativado.

O envio do pacote UDP não garante por si só que a TV acordará. O teste físico na televisão é obrigatório; o resultado depende do firmware, da rede Wi-Fi e do modo de espera.

## Certificado HTTPS local da TV

A TV usa certificado autoassinado no WSS. O app aceita somente o certificado apresentado pelo IP privado da TV configurado no controle, mediante confirmação explícita na primeira conexão, e salva a impressão digital SHA-256. Mudanças posteriores no certificado são bloqueadas.

## Build local

Requisitos: JDK 17, Android SDK Platform 36 e Gradle 8.13.

Na raiz do repositório:

```bash
gradle -p android-app testDebugUnitTest assembleDebug
```

APK:
`android-app/app/build/outputs/apk/debug/app-debug.apk`

O workflow do GitHub Actions executa os testes unitários e gera o APK de depuração a cada push nesta branch.
