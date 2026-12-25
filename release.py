import json
import os
import re
import sys
import shutil
import subprocess

from core.updater import MANIFEST_SUFFIX, file_sha256

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
NEWS_FILE = os.path.join(ROOT_DIR, "frontend", "news.json")
NEWS_TITLES = (("new", "Nuevo"), ("better", "Mejorado"), ("fixed", "Arreglado"))

FILES_TO_BUMP = [
    (os.path.join(ROOT_DIR, "core", "bridge.py"), r'(APP_VERSION\s*=\s*")[^"]+(")', r'\g<1>{ver}\g<2>'),
    (os.path.join(ROOT_DIR, "config.json"), r'("app_version"\s*:\s*")[^"]+(")', r'\g<1>{ver}\g<2>'),
    (os.path.join(ROOT_DIR, "installer.iss"), r'(#define\s+MyAppVersion\s+")[^"]+(")', r'\g<1>{ver}\g<2>'),
    (os.path.join(ROOT_DIR, "frontend", "index.html"), r'(Aurion\s+v)\d+\.\d+\.\d+', r'\g<1>{ver}'),
    (os.path.join(ROOT_DIR, "frontend", "index.html"), r'(Versión\s+)\d+\.\d+\.\d+', r'\g<1>{ver}'),
    (os.path.join(ROOT_DIR, "frontend", "js", "modules", "settings.js"), r'(Aurion\s+v)\d+\.\d+\.\d+', r'\g<1>{ver}'),
]


def update_version_everywhere(new_version):
    print(f"\n[1/3] Sincronizando versión v{new_version} en todo el proyecto...")
    for file_path, pattern, replacement in FILES_TO_BUMP:
        if not os.path.exists(file_path):
            continue
        with open(file_path, "r", encoding="utf-8") as f:
            content = f.read()
        updated = re.sub(pattern, replacement.format(ver=new_version), content)
        with open(file_path, "w", encoding="utf-8") as f:
            f.write(updated)
        print(f"   ✔ Actualizado: {os.path.relpath(file_path, ROOT_DIR)}")


def read_edition(version):
    """Las novedades de esa versión, que son las mismas que enseña Aurion al actualizarse."""
    with open(NEWS_FILE, encoding="utf-8") as file:
        edition = next((item for item in json.load(file) if item["version"] == version), None)
    if not edition:
        sys.exit(f"Falta contar las novedades de la {version} en frontend/news.json.")
    return edition


def write_release_notes(edition, target):
    lines = [f"# Aurion {edition['version']}", "", edition["title"], ""]
    for kind, title in NEWS_TITLES:
        items = [item for item in edition["items"] if item["kind"] == kind]
        if items:
            lines += [f"## {title}", ""] + [f"- **{item['title']}.** {item['text']}" for item in items] + [""]
    with open(target, "w", encoding="utf-8", newline="\n") as file:
        file.write("\n".join(lines))


def write_file_list(folder, version, target):
    """Huella de cada archivo: con ella el actualizador descarga solo los que cambian."""
    files = {}
    for path, _, names in os.walk(folder):
        for name in names:
            full = os.path.join(path, name)
            relative = os.path.relpath(full, folder).replace(os.sep, "/")
            files[relative] = {"size": os.path.getsize(full), "sha256": file_sha256(full)}
    with open(target, "w", encoding="utf-8", newline="\n") as file:
        json.dump({"version": version, "files": dict(sorted(files.items()))}, file, indent=0)


def build_pyinstaller_and_zip(version):
    edition = read_edition(version)
    print("\n[2/3] Compilando ejecutable con PyInstaller (Aurion.spec)...")
    subprocess.run([sys.executable, "-m", "PyInstaller", "Aurion.spec", "--noconfirm"], cwd=ROOT_DIR, check=True)

    dist_folder = os.path.join(ROOT_DIR, "dist", "Aurion")
    zip_target = os.path.join(ROOT_DIR, "dist", f"Aurion-v{version}")
    print(f"\n[3/3] Empaquetando release para GitHub Auto-Updater: Aurion-v{version}.zip...")
    shutil.make_archive(zip_target, 'zip', dist_folder)
    write_file_list(dist_folder, version, zip_target + MANIFEST_SUFFIX)
    write_release_notes(edition, zip_target + ".md")
    print(f"\nListo. Sube a la release v{version} estos dos archivos (sin el segundo se descarga todo entero):")
    print(f"   dist/Aurion-v{version}.zip\n   dist/Aurion-v{version}{MANIFEST_SUFFIX}")
    print(f"Texto de la release: dist/Aurion-v{version}.md")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Uso: python release.py <nueva_version> [--build]")
        print("Ejemplo solo cambiar versión: python release.py 1.2.0")
        print("Ejemplo cambiar versión + compilar .exe y .zip: python release.py 1.1.8 --build")
        sys.exit(1)

    target_ver = sys.argv[1].lstrip("v").strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", target_ver):
        print("La versión debe seguir el formato semver X.Y.Z (por ejemplo, 1.2.1).")
        sys.exit(2)

    update_version_everywhere(target_ver)

    if "--build" in sys.argv:
        build_pyinstaller_and_zip(target_ver)