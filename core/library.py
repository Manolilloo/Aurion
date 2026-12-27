"""Lee qué episodios hay de verdad en la carpeta de anime. Solo mira: no cambia nada."""
import os
import re
import time

VIDEO_EXTENSIONS = {
    ".mkv", ".mp4", ".avi", ".webm", ".mov", ".m4v", ".ts", ".m2ts", ".flv", ".wmv", ".mpg", ".mpeg", ".ogm"
}
MAX_DEPTH = 6
MAX_FILES = 20000
MAX_SECONDS = 20

_SEASON_WORDS = r"(?:season|temporada|temp)"
_SEASON_DIR = re.compile(
    rf"^(?:{_SEASON_WORDS}\s*0*(\d{{1,3}})|0*(\d{{1,3}})(?:st|nd|rd|th|ª|a)\s+{_SEASON_WORDS}|S0*(\d{{1,3}}))\b",
    re.IGNORECASE,
)
_SEASON_IN_TITLE = re.compile(
    rf"\b{_SEASON_WORDS}\s*0*(\d{{1,3}})\b|\b0*(\d{{1,3}})(?:st|nd|rd|th|ª|a)\s+{_SEASON_WORDS}\b|\bS0*(\d{{1,2}})\b",
    re.IGNORECASE,
)
_EXTRAS_DIR = re.compile(
    r"^(?:extras?|bonus|specials?|especial(?:es)?|ovas?|onas?|movies?|pel[ií]culas?|nc(?:op|ed)?s?)$", re.IGNORECASE
)
# «NARUTO - T2 Ep 60», y sin temporada hasta la 2.12
_AURION_NAME = re.compile(
    r"^(?P<series>.+?)\s+-\s+(?:T(?P<season>\d{1,3})\s+)?Ep\s+(?P<episode>\d{1,4}(?:\.\d)?)\b", re.IGNORECASE
)
_TECHNICAL = re.compile(
    r"\b(?:\d{3,4}[pi]|\d{3,4}x\d{3,4}|[248]k|[xh]\.?26[45]|hevc|avc|av1|(?:8|10)[ -]?bits?|aac|flac|opus|e?ac3|dts"
    r"|\d\.\d(?=ch\b)|blu-?ray|bd(?:rip)?|web-?(?:dl|rip)|dvd(?:rip)?|(?:19|20)\d{2})\b",
    re.IGNORECASE,
)
# De más a menos claro. El texto anterior al número es el nombre de la serie.
_EPISODE_PATTERNS = (
    re.compile(r"\bS(?P<season>\d{1,2})\s*E(?P<episode>\d{1,4})\b", re.IGNORECASE),
    re.compile(r"\b(?P<season>\d{1,2})x(?P<episode>\d{1,4})\b", re.IGNORECASE),
    re.compile(r"\b(?:episodio|episode|cap[ií]tulo|cap|ep|e)[\s.]*(?P<episode>\d{1,4}(?:\.\d)?)(?:v\d)?\b", re.IGNORECASE),
    re.compile(r"\s-\s*(?P<episode>\d{1,4}(?:\.\d)?)(?:v\d)?(?=\s|$)", re.IGNORECASE),
    re.compile(r"^(?P<episode>\d{1,4}(?:\.\d)?)(?:v\d)?(?=\s|$)", re.IGNORECASE),
    re.compile(r"\s(?P<episode>\d{1,4}(?:\.\d)?)(?:v\d)?$", re.IGNORECASE),
)


def _number(text):
    value = float(text)
    return int(value) if value.is_integer() else value


def _first_group(match):
    return next((int(group) for group in match.groups() if group), None) if match else None


def _clean_name(text):
    """Quita del nombre las etiquetas de grupo y los datos técnicos, no el título."""
    text = str(text)
    if " " not in text:
        text = re.sub(r"[._]+", " ", text)
    text = re.sub(r"\[[^\]]*\]|\{[^}]*\}", " ", text)
    text = re.sub(
        r"\(([^)]*)\)", lambda match: " " if _TECHNICAL.search(match.group(1)) else match.group(0), text
    )
    return re.sub(r"\s+", " ", _TECHNICAL.sub(" ", text)).strip(" -_")


def parse_file_name(stem):
    """Serie, temporada y episodio que dice el nombre de un archivo; None en lo que no diga."""
    # Windows y Aurion añaden " (1)" a las copias
    stem = re.sub(r"\s\(\d{1,2}\)$", "", stem.strip())
    own = _AURION_NAME.match(stem)
    if own:
        season = int(own["season"]) if own["season"] else None
        return {"series": own["series"].strip(), "season": season, "episode": _number(own["episode"]), "own": True}

    if re.fullmatch(r"\d{1,4}(?:\.\d)?", stem):
        return {"series": "", "season": None, "episode": _number(stem), "own": False}

    text = _clean_name(stem)
    for pattern in _EPISODE_PATTERNS:
        match = pattern.search(text)
        if match:
            season = match.groupdict().get("season")
            return {
                "series": text[:match.start()].strip(" -_"),
                "season": int(season) if season else None,
                "episode": _number(match["episode"]),
                "own": False,
            }
    return {"series": text, "season": None, "episode": None, "own": False}


def describe_location(folders, root_name):
    """Serie y temporada que indican las carpetas; serie vacía si el archivo está suelto."""
    for index, folder in enumerate(folders):
        season = _first_group(_SEASON_DIR.match(folder.strip()))
        if season is not None:
            series = _clean_name(folders[index - 1] if index else root_name)
            extra = next((name for name in folders[index + 1:] if _EXTRAS_DIR.match(name.strip())), "")
            return (f"{series} - {extra}" if extra else series), season
    if not folders:
        return "", None
    last = folders[-1].strip()
    if _EXTRAS_DIR.match(last):
        return f"{_clean_name(folders[-2] if len(folders) > 1 else root_name)} - {last}", None
    return _clean_name(last) or last, None


def _walk_videos(root):
    """Recorre la carpeta sin seguir accesos directos ni entrar en temporales."""
    pending = [(root, ())]
    while pending:
        folder, parts = pending.pop()
        try:
            with os.scandir(folder) as entries:
                for entry in entries:
                    if entry.name.startswith((".", "$")):
                        continue
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if len(parts) < MAX_DEPTH and not entry.is_junction():
                                pending.append((entry.path, (*parts, entry.name)))
                        elif os.path.splitext(entry.name)[1].lower() in VIDEO_EXTENSIONS:
                            info = entry.stat()
                            if info.st_size > 0:
                                yield entry.path, parts, entry.name, info
                    except OSError:
                        continue
        except OSError:
            continue


def _describe(folders, stem, parsed, root_name, own_names=()):
    """{series, season, episode} de un archivo: manda la carpeta y, si calla, el nombre."""
    folder_series, folder_season = describe_location(folders, root_name)
    if parsed["own"]:
        series = parsed["series"]
    elif len(own_names) == 1:
        series = next(iter(own_names))
    else:
        series = folder_series or parsed["series"] or root_name
    # Una película se llama como su carpeta: el número final es parte del título
    is_whole_title = not parsed["own"] and _clean_name(stem).casefold() == folder_series.casefold()
    season = folder_season or parsed["season"] or _first_group(_SEASON_IN_TITLE.search(series)) or 1
    return {"series": series, "season": season, "episode": None if is_whole_title else parsed["episode"]}


def describe_file(root, path):
    """Lo mismo que `scan_library` dice de un archivo, sin recorrer la carpeta. None si no es un vídeo de dentro."""
    root, path = os.path.abspath(root), os.path.abspath(path)
    stem, extension = os.path.splitext(os.path.basename(path))
    try:
        inside = os.path.commonpath([os.path.normcase(root), os.path.normcase(path)]) == os.path.normcase(root)
    except ValueError:  # otro disco
        return None
    if not inside or extension.lower() not in VIDEO_EXTENSIONS:
        return None
    folders = tuple(os.path.relpath(path, root).split(os.sep)[:-1])
    parsed = parse_file_name(stem)
    return {**_describe(folders, stem, parsed, os.path.basename(root) or root), "own": parsed["own"]}


def scan_library(root, known_resolutions=None):
    """Episodios presentes en `root`.

    `known_resolutions` asocia (ruta, tamaño) con la calidad que Aurion midió al descargarlo.
    """
    root = os.path.abspath(os.path.expanduser(root))
    result = {"folder": root, "available": os.path.isdir(root), "complete": True, "items": []}
    if not result["available"]:
        return result

    known_resolutions = known_resolutions or {}
    root_name = os.path.basename(root) or root
    deadline = time.monotonic() + MAX_SECONDS
    found = []
    for path, folders, name, info in _walk_videos(root):
        if len(found) >= MAX_FILES or time.monotonic() > deadline:
            result["complete"] = False
            break
        stem = os.path.splitext(name)[0]
        found.append((path, folders, stem, info, parse_file_name(stem)))

    # Los archivos ajenos de una carpeta se unen a la única serie que Aurion guardó en ella
    own_series = {}
    for _path, folders, _stem, _info, parsed in found:
        if parsed["own"]:
            own_series.setdefault(folders, set()).add(parsed["series"])

    for path, folders, stem, info, parsed in found:
        result["items"].append({
            **_describe(folders, stem, parsed, root_name, own_series.get(folders, ())),
            "title": stem,
            "file_path": path,
            "size_bytes": info.st_size,
            "resolution": known_resolutions.get((os.path.normcase(path), info.st_size), ""),
            "modified": int(info.st_mtime),
        })
    return result
