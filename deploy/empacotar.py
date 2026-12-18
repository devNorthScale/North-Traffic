"""Gera o pacote de publicação do Painel de Tráfego.

    python deploy/empacotar.py

Cria ../painel-trafego-hostinger/painel-trafego-deploy.zip, com a pasta painel-trafego/ dentro.
Ficam de fora: .env, data (banco e chave), node_modules, testes e o que só serve no Windows.
Os scripts .sh vão com fim de linha do Linux, senão não rodam na VPS.
"""
import os
import zipfile

SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(os.path.dirname(SRC), "painel-trafego-hostinger")
OUT = os.path.join(OUT_DIR, "painel-trafego-deploy.zip")
SKIP_DIRS = {"data", "node_modules", ".git", "test", "__pycache__"}
SKIP_FILES = {".env", "iniciar.bat", "empacotar.py"}

files = []
for root, dirs, names in os.walk(SRC):
    dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
    for name in sorted(names):
        if name in SKIP_FILES:
            continue
        full = os.path.join(root, name)
        files.append((full, "painel-trafego/" + os.path.relpath(full, SRC).replace("\\", "/")))

os.makedirs(OUT_DIR, exist_ok=True)
tmp = OUT + ".novo"
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
    for full, arc in files:
        with open(full, "rb") as f:
            data = f.read()
        if arc.endswith(".sh"):
            data = data.replace(b"\r\n", b"\n")
        z.writestr(arc, data)
os.replace(tmp, OUT)

with zipfile.ZipFile(OUT) as z:
    names = z.namelist()
    bad = [n for n in names if n.endswith("/.env") or "/data/" in n or "node_modules" in n]
    cr = [n for n in names if n.endswith(".sh") and b"\r" in z.read(n)]
print(f"{OUT}\n{len(names)} arquivos, {os.path.getsize(OUT)} bytes")
if bad or cr:
    raise SystemExit(f"PACOTE COM PROBLEMA: segredos/dados={bad} sh com CR={cr}")
print("sem .env, sem banco, sem node_modules; scripts .sh com fim de linha do Linux")
