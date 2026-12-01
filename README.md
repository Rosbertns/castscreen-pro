# CastScreen Pro

Receptor local de video con reproductor web, control de velocidad y recepción DLNA. Al convertir un video con varias pistas, elige la primera pista marcada como español si está disponible.

## Instalar en Termux

```sh
pkg update
pkg install git nodejs-lts ffmpeg
git clone https://github.com/Rosbertns/castscreen-pro.git
cd castscreen-pro
npm ci
npm start
```

Abre `http://127.0.0.1:3000` en el navegador de la tablet. Para comprobar el reproductor, pega un enlace directo o usa uno de los videos de prueba. El modo predeterminado escucha en la tablet y desactiva el anuncio DLNA.

### Enviar por DLNA

Detén el servidor con `Ctrl+C` y arráncalo de nuevo desde la carpeta del repositorio.

```sh
CASTSCREEN_LAN=1 npm start
```

Busca **CastScreen Pro (PC)** en tu app emisora. El modo LAN admite controles y descargas sin autenticación de aplicación. Úsalo en una red privada de confianza y evita redirigir el puerto hacia Internet. El descubrimiento depende del acceso de Termux a las interfaces de red y del comportamiento de la app emisora.

## Alcance de esta versión

- Los recortes admiten archivos de la biblioteca y enlaces directos. El extractor para páginas externas requiere un script compatible configurado mediante `CASTSCREEN_CLIP_SCRIPT`.
- En Termux, el flujo es el reproductor web o DLNA. La proyección USB y la apertura en VLC desde el servidor son funciones de Windows. Sus binarios se instalan por separado.
- `npm test` ejecuta las pruebas de selección de audio y validación de recortes. Requiere `ffmpeg` y `ffprobe`.
