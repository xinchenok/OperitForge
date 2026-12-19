"""在源码目录的上一级生成可复现的 ToolPkg。"""
import hashlib
import json
from pathlib import Path
import zipfile

root = Path(__file__).resolve().parent
meta = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
name = meta["toolpkg_id"].replace(".", "-") + "-v" + meta["version"] + ".toolpkg"
out = root.parent / name
with zipfile.ZipFile(out, "w") as z:
    for file in ["manifest.json", meta["main"], "README.md"]:
        data = (root / file).read_text(encoding="utf-8").encode("utf-8")
        z.writestr(zipfile.ZipInfo(file), data, compress_type=zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(out) as z:
    assert z.testzip() is None
    assert json.loads(z.read("manifest.json")) == meta
    assert z.read(meta["main"])
print(name, hashlib.sha256(out.read_bytes()).hexdigest())
