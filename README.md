<div align="center">

<img src="docs/media/cabecera.svg" alt="Aurion. Tu anime y tu YouTube, guardados en tu PC." width="100%">

<br><br>

**Aurion es una app de escritorio para Windows que descarga anime y vídeos de YouTube.**<br>
Eliges, se guarda ordenado en tu carpeta y lo ves cuando quieras, sin conexión y sin anuncios.

<br>

<a href="https://github.com/Manolilloo/Aurion/releases/latest"><img src="docs/media/descargar.svg" alt="Descargar para Windows" height="60"></a>

[La extensión](#la-extensión) &nbsp;·&nbsp; [Instalar](#instalar) &nbsp;·&nbsp; [Tus datos](#tus-datos) &nbsp;·&nbsp; [Para desarrolladores](#para-desarrolladores)

</div>

<br>

<h3 id="anime"><img src="docs/media/titulo-anime.svg" alt="Anime. Cada serie es un tomo. Elígelo y toda la app cambia con él." width="100%"></h3>

<p><img src="docs/media/anime.webp" alt="Se busca «frieren», se elige la primera temporada, la app pasa del granate al azul y entra el vinilo con su opening" width="100%"></p>

Buscas una serie y sus temporadas salen en fila, de la primera a la última. Al elegir una, la app toma los colores de su portada y suena su opening en el vinilo, o su ending si lo prefieres. Las series largas también salen por temporadas: One Piece tiene 23 tomos.

- **Tomo.** Ábrelo, elige en qué web ver los episodios y ve mandándolos a la cola.
- **Estantería.** Enseña los episodios que hay de verdad en tu carpeta, no una lista aparte.
- **En tu perfil de Discord.** Si quieres, enseña qué anime estás viendo, con su portada, su temporada y su episodio. Solo mira los vídeos de tu carpeta.
- **Archivos en su sitio.** Cada episodio va a la carpeta de su serie y su temporada, aunque mezcles enlaces de varias.
- **MKV o MP4.** El MKV puede llevar varios audios y subtítulos.

<br>

<p><img src="docs/media/descubrir.webp" alt="Descubrir: viñetas inclinadas de manga que pasan de una serie a otra y cambian el color de toda la pantalla" width="100%"></p>

**Descubrir** te propone series que no tienes a partir de las que ya hay en tu carpeta, y te dice por qué.

<br>

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/temporadas.webp" alt="Temporadas de Frieren colocadas como tomos en una balda, con sus ONA debajo"><br><br><b>Temporadas.</b> Todas las entregas de una serie en una balda y en orden, con sus películas y OVA.</td>
<td width="50%" valign="top"><img src="docs/media/estrenos.webp" alt="Calendario de diciembre de 2026 con los estrenos de cada día"><br><br><b>Estrenos.</b> Un calendario con lo que sale cada día. Lo que ya sigues va marcado.</td>
</tr>
</table>

<br>

<h3 id="youtube"><img src="docs/media/titulo-youtube.svg" alt="YouTube. Todo pasa en una sola línea." width="100%"></h3>

<p><img src="docs/media/youtube.webp" alt="Se escribe «blender spring» sobre la línea, salen los vídeos y al abrir uno su color inunda toda la pantalla" width="100%"></p>

Escribes sobre la línea para buscar o pegar un enlace. La coges por las puntas para quedarte con un trozo. Y se llena mientras descarga.

- **De 144p a 8K.** Solo aparecen las calidades que tiene ese vídeo, con lo que va a ocupar cada una.
- **Recorte exacto.** Baja el trozo que elijas, no el vídeo entero.
- **Solo el audio.** MP3 a 320 kbps con su portada.
- **Listas y canales.** En una lista, cada vídeo es un tramo de la línea que puedes quitar. Los canales tienen filtro por título.

<br>

## La extensión

<p><img src="docs/media/extension.webp" alt="Barra de Aurion con el título del episodio, la calidad, el tamaño y el botón Enviar a Aurion" width="100%"></p>

Le das al play a un episodio en el navegador y esta barra sale justo debajo del vídeo. Un clic y el episodio entra en la cola de Aurion con su título, su calidad y su tamaño. En AnimeAV1, JKAnime, Monoschinos y TioAnime van también los demás reproductores de la página, y si uno falla Aurion sigue por el siguiente.

Para bajar una serie no hace falta ni darle al play. Al entrar en una serie eliges idioma, marcas los episodios que quieres y pulsas **Descargar**. Si en Aurion tienes puesta una temporada, sus episodios ya salen marcados. Las series largas van por temporadas; con Aurion cerrado, por tandas de 50. Funciona en las seis webs de anime. Aurion compara la calidad de los servidores de cada episodio y baja la mejor; si hay empate, la del más rápido. Antes de mandarlos comprueba que funcionan: el que no tenga reproductor en tu idioma sale tachado, con la opción de pedirlo en otro. Aurion coloca cada episodio en su temporada, tanto si la web las junta en una lista como si tiene una página para cada una. Si solo queda Filemoon, que pregunta si eres un robot, lo abres tú con sus dos plays y pulsas **Enviar a Aurion**.

JKAnime corta un cuarto de hora a quien le pide muchas páginas seguidas, así que ahí la comprobación va despacio a propósito: cuenta con un minuto para 50 episodios.

Solo actúa en AnimeAV1, AnimeFLV, JKAnime, Monoschinos, TioAnime y VerAnime. En el resto de webs no carga nada ni mira lo que haces. Para añadir otra, ábrela, pulsa el icono de Aurion en el navegador y elige **Usar Aurion aquí**.

En YouTube pone un botón **Aurion** junto a «Me gusta» y «Compartir». Al pulsarlo, Aurion se pone delante con ese vídeo abierto para que elijas la calidad. También puedes hacer clic derecho en cualquier miniatura y elegir **Abrir en Aurion**.

Si Aurion está cerrado, la extensión lo abre y le entrega lo que hayas pulsado. Solo ocurre cuando pulsas tú, y hace falta haber abierto Aurion una vez.

Funciona en Chrome, Brave, Edge y otros navegadores basados en Chromium. Aurion te guía para ponerla:

1. Pulsa el botón de la **pieza de puzle**, arriba a la derecha, y elige tu navegador.
2. Aurion lo abre y copia la dirección de su página de extensiones. Pégala con `Ctrl + V` y pulsa `Enter`.
3. Activa el **modo de desarrollador**.
4. Arrastra la carpeta desde la tarjeta de Aurion hasta esa página.

Aurion te avisa en cuanto se conecta. Cuando una actualización trae una extensión nueva, se recarga sola.

<br>

## Instalar

1. Descarga **`AurionSetup.exe`** de la [última versión](https://github.com/Manolilloo/Aurion/releases/latest).
2. Ábrelo y sigue los pasos. No pide permisos de administrador.

El instalador no está firmado, así que Windows puede enseñar un aviso de SmartScreen la primera vez.

A partir de la 2.0, Aurion se actualiza sola: descarga solo los archivos que cambian, comprueba que han llegado bien y te avisa antes de reiniciarse.

Si tienes la 1.1.9 o una anterior, su actualizador puede quedarse parado en el 92 %. Descarga `AurionSetup.exe` y ábrelo sin desinstalar nada: conservas tus ajustes y tu historial.

<br>

## Tus datos

Aurion no tiene cuentas ni envía estadísticas. Tus preferencias y tu historial están en tu PC, en `%LOCALAPPDATA%\Aurion`.

- **Lo que detecta la extensión** solo se lo manda a Aurion, dentro de tu propio ordenador.
- **Aurion consulta** AniList y AnimeThemes para las fichas y la música, ani.zip para repartir en temporadas las series largas y para las escenas del tomo, YouTube para los vídeos y GitHub para las actualizaciones. Para recomendarte series, busca en AniList los títulos que tienes en tu carpeta.
- **La sesión de YouTube es opcional** y viene apagada. Si la activas, se guarda cifrada con tu usuario de Windows.
- **Discord** solo recibe el anime, la temporada, el episodio con su imagen y su sinopsis, y el minuto, y solo si lo enciendes. La sinopsis la traduce [MyMemory](https://mymemory.translated.net/), que solo recibe ese texto público. Los demás vídeos de tu equipo ni se miran.
- **Al desinstalar** se borra esa sesión y se conservan las preferencias y el historial. Para quitarlo todo, borra también la carpeta.

<br>

## Para desarrolladores

Aurion está hecha con Python, [pywebview](https://pywebview.flowrl.com/) y HTML, CSS y JavaScript sin frameworks. Las animaciones usan [GSAP](https://gsap.com/).

```powershell
git clone https://github.com/Manolilloo/Aurion.git
cd Aurion
pip install -r requirements.txt
python main.py
```

Necesitas Python 3.12 y [Git LFS](https://git-lfs.com/), que es como viene `ffmpeg.exe` en la carpeta `bin/`.

<details>
<summary><b>Cómo descarga</b></summary>

<br>

El motor elige el método según el tipo de vídeo:

- HLS (`.m3u8`), DASH (`.mpd`) y YouTube usan los descargadores de yt-dlp.
- Los archivos directos se dividen en varias conexiones, con los límites que aguanta cada servidor.
- Entre todas las descargas hay como mucho 32 peticiones de fragmentos a la vez. Cuando una termina, las demás aprovechan su hueco sin reiniciarse.
- Si HLS o DASH falla por un corte de red, reintenta con menos fragmentos a la vez antes de rendirse.

Para comparar el reparto fijo con el dinámico, con peticiones simuladas:

```powershell
python -m benchmarks.benchmark_transfer_budget
```

Mide el planificador, no la velocidad de tu conexión.

</details>

<details>
<summary><b>Pruebas</b></summary>

<br>

```powershell
python -m unittest discover -s tests
node --test "tests/*.js"
```

</details>

<details>
<summary><b>Registro de descargas</b></summary>

<br>

En **Ajustes → Aurion → Registro de descargas**, o en:

```text
%LOCALAPPDATA%\Aurion\logs\download_diagnostics.jsonl
```

Guarda protocolo, servidor, conexiones, tamaño, duración y velocidad media. No guarda direcciones completas, cookies ni rutas de tus archivos. Al pasar de 1 MB empieza uno nuevo y conserva el anterior.

</details>

<br>

## Uso responsable

Aurion no aloja ni distribuye vídeos: descarga lo que tú abres. Úsala con contenido tuyo, libre o que tengas permiso para guardar, y respeta las condiciones de cada web y las leyes de tu país. Si una serie te gusta, apóyala por sus canales oficiales.

Aurion no tiene relación con YouTube ni con los estudios o las obras que aparecen en las imágenes. Sus portadas y marcas pertenecen a sus dueños.

## Créditos

- **Datos de anime:** [AniList](https://anilist.co/). **Openings:** [AnimeThemes](https://animethemes.moe/).
- **Descarga y vídeo:** [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/) y [aria2](https://aria2.github.io/).
- **Letras:** Dela Gothic One, Zen Kaku Gothic New, Anybody y Onest, con licencia OFL.
- **Vídeos de muestra de YouTube:** cortos abiertos de [Blender Studio](https://studio.blender.org/).

El código de Aurion tiene [licencia MIT](LICENSE.txt).

<p><img src="docs/media/cierre.svg" alt="" width="100%"></p>
