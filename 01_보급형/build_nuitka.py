# -*- coding: utf-8 -*-
"""One-click Nuitka C-native compiler builder for 01_보급형 (CircusStandard.exe + LinUpdater.exe).

Produces in 01_보급형/dist_nuitka/:
  1. 서커스단_보급형/                      — standalone encrypted native folder (NO plaintext .py)
     - CircusStandard.exe                 — compiled main app + embedded GameLog engine
     - LinUpdater.exe                     — compiled shared auto-updater
  2. CircusStandard_v{VERSION}.zip        — auto-update ZIP for Cloudflare R2 (pier-rot)
  3. manifest_standard_v{VERSION}.json    — version, SHA-256, file_size, R2 key hint
  4. CircusStandard_Setup_v{VERSION}.exe  — Windows installer (auto-built when Inno Setup ISCC.exe is installed)
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

STD_DIR = Path(__file__).resolve().parent
REPO_ROOT = STD_DIR.parent
GAMELOG_DIR = REPO_ROOT / "03_GameLog" / "GameLog"
OUT_ROOT = STD_DIR / "dist_nuitka"
RELEASE_DIR = OUT_ROOT / "서커스단_보급형"
EXE_NAME = "CircusStandard.exe"
UPDATER_NAME = "LinUpdater.exe"


def _ascii_build_root(tag: str = "std") -> Path:
    """Return a pure-ASCII build root so MinGW64 ld.exe never hits Korean 8.3 short paths."""
    candidates = [
        Path(tempfile.gettempdir()) / f"lin_nuitka_{tag}",
        Path(os.environ.get("ProgramData") or r"C:\ProgramData") / f"lin_nuitka_{tag}",
        Path(r"C:\_lin_nuitka_tmp") / tag,
    ]
    for cand in candidates:
        if str(cand).isascii():
            try:
                cand.mkdir(parents=True, exist_ok=True)
                return cand
            except Exception:
                continue
    fallback = Path(tempfile.gettempdir()) / f"lin_nuitka_{tag}"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


BUILD_WORK = _ascii_build_root("standard")
STAGE_DIR = BUILD_WORK / "stage"
BUILD_OUT = BUILD_WORK / "out"
STAGE_PKG_DIR = BUILD_OUT / "pkg"

SHARED_PY_MODULES = [
    "process_manager",
    "homepage_sync",
    "boss_alarm_client",
    "plaync_parser",
    "character_identity",
    "retention",
    "update_client",
]

USER_GUIDE_TXT = """========================================
 린클 서커스단 보급형 사용법 (필독)
========================================

1. 설치 및 실행
   - 설치형(Setup.exe)으로 설치하면 바탕화면/시작메뉴 바로가기가 자동 생성됩니다.
   - ZIP 버전은 반드시 폴더에 압축을 완전히 푼 뒤 CircusStandard.exe 를 실행하세요.
   - Windows "PC 보호" 파란 창이 뜨면: [추가 정보] -> [실행] 클릭.

2. 회원 인증 및 자동 업데이트 (필수)
   - 최초 실행 시 홈페이지 [다운] 탭의 'PC 통합 프로그램 연동 토큰'을 입력해 인증해야 실행됩니다.
   - 이후 새 버전이 배포되면 실행 시 자동으로 업데이트 창이 표시됩니다.
   - [지금 업데이트]를 누르면 LinUpdater.exe 가 안전하게 교체 후 재실행합니다.
   - 데이터·로그 폴더(%LOCALAPPDATA%\\GameLogLocal)는 업데이트 시 그대로 보존됩니다.

3. 필수 조건
   - PC에 Google Chrome(크롬 브라우저)이 설치되어 있어야 합니다.
   - Python 등 별도 개발 프로그램 설치는 필요 없습니다.
"""


def read_app_version() -> str:
    text = (STD_DIR / "app.py").read_text(encoding="utf-8")
    m = re.search(r'^APP_VERSION\s*=\s*["\']([0-9]+\.[0-9]+\.[0-9]+)["\']', text, re.M)
    return m.group(1) if m else "1.0.0"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def find_iscc() -> Path | None:
    which = shutil.which("ISCC") or shutil.which("iscc")
    if which:
        return Path(which)

    candidates: list[Path] = []
    # Check Windows Registry for installed Inno Setup versions (7, 6, 5, etc.)
    if os.name == "nt":
        try:
            import winreg  # type: ignore

            roots = [winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER]
            subkeys = [
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 7_is1",
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 7_is1",
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 6_is1",
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 6_is1",
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 5_is1",
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 5_is1",
            ]
            for hive in roots:
                for sk in subkeys:
                    try:
                        with winreg.OpenKey(hive, sk) as k:
                            loc, _ = winreg.QueryValueEx(k, "InstallLocation")
                            if loc:
                                candidates.append(Path(str(loc)) / "ISCC.exe")
                    except Exception:
                        continue
            for hive in roots:
                try:
                    with winreg.OpenKey(hive, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Compil32.exe") as k:
                        val, _ = winreg.QueryValueEx(k, "")
                        if val:
                            candidates.append(Path(str(val)).parent / "ISCC.exe")
                except Exception:
                    pass
        except Exception:
            pass

    base_dirs = [
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")),
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")),
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs",
    ]
    for ver_dir in ("Inno Setup 8", "Inno Setup 7", "Inno Setup 6", "Inno Setup 5"):
        for base in base_dirs:
            candidates.append(base / ver_dir / "ISCC.exe")

    for c in candidates:
        if c.is_file():
            return c
    return None


def find_inno_lang_file(iscc_path: Path) -> str:
    base_dir = iscc_path.parent
    if (base_dir / "Languages" / "Korean.isl").is_file():
        return r"compiler:Languages\Korean.isl"
    if (base_dir / "Languages" / "Unofficial" / "Korean.isl").is_file():
        return r"compiler:Languages\Unofficial\Korean.isl"
    return "compiler:Default.isl"


def run_step(cmd: list[str], cwd: Path, env: dict | None = None):
    print(f"\n>>> {' '.join(cmd)}")
    proc = subprocess.run(cmd, cwd=str(cwd), env=env)
    if proc.returncode != 0:
        raise SystemExit(proc.returncode)


def ensure_build_deps():
    print("[1/5] 필수 패키지 및 Nuitka 확인 중...")
    run_step([sys.executable, "-m", "pip", "install", "--upgrade", "pip"], STD_DIR)
    run_step([sys.executable, "-m", "pip", "install", "-r", str(STD_DIR / "requirements.txt")], STD_DIR)
    run_step([sys.executable, "-m", "pip", "install", "nuitka", "ordered-set", "zstandard"], STD_DIR)


def prepare_stage():
    print("[2/5] 빌드 스테이징 폴더 준비 중 (개인 DB/JSON/토큰 제외)...")
    if not (GAMELOG_DIR / "app.py").exists():
        raise FileNotFoundError(f"공통 GameLog 엔진을 찾을 수 없습니다: {GAMELOG_DIR}")
    if not (GAMELOG_DIR / "updater_app.py").exists():
        raise FileNotFoundError(f"공통 업데이터 소스를 찾을 수 없습니다: {GAMELOG_DIR / 'updater_app.py'}")
    if STAGE_DIR.exists():
        shutil.rmtree(STAGE_DIR)
    STAGE_DIR.mkdir(parents=True, exist_ok=True)

    shutil.copy2(STD_DIR / "app.py", STAGE_DIR / "app.py")
    shutil.copy2(STD_DIR / "circus_brain_ui.py", STAGE_DIR / "circus_brain_ui.py")
    shutil.copytree(
        STD_DIR / "core",
        STAGE_DIR / "core",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )

    for mod in SHARED_PY_MODULES:
        src = GAMELOG_DIR / f"{mod}.py"
        if src.exists():
            shutil.copy2(src, STAGE_DIR / f"{mod}.py")
        else:
            print(f"  (경고) 선택 모듈 없음: {src.name}")

    shutil.copy2(GAMELOG_DIR / "app.py", STAGE_DIR / "gamelog_worker_mod.py")
    shutil.copy2(GAMELOG_DIR / "updater_app.py", STAGE_DIR / "updater_app.py")
    web_src = GAMELOG_DIR / "web"
    if web_src.is_dir():
        shutil.copytree(web_src, STAGE_DIR / "web")


def build_with_nuitka(version: str):
    ver4 = f"{version}.0"
    print(f"[3/5] Nuitka C 네이티브 컴파일 중 (v{version}, ASCII 임시 빌드경로: {BUILD_WORK})...")
    if BUILD_OUT.exists():
        shutil.rmtree(BUILD_OUT)
    BUILD_OUT.mkdir(parents=True, exist_ok=True)
    if OUT_ROOT.exists():
        shutil.rmtree(OUT_ROOT)
    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    env = dict(os.environ)
    env["PYTHONPATH"] = str(STAGE_DIR)

    # 3-A. Main app (CircusStandard.exe)
    cmd_main = [
        sys.executable, "-m", "nuitka",
        "--standalone",
        "--assume-yes-for-downloads",
        "--enable-plugin=pyside6",
        "--windows-console-mode=disable",
        "--remove-output",
        "--include-package=playwright",
        "--include-package-data=playwright",
        "--include-package=psutil",
        "--include-package=core",
        "--include-module=circus_brain_ui",
        "--include-module=gamelog_worker_mod",
        f"--output-dir={BUILD_OUT}",
        f"--output-filename={EXE_NAME}",
        "--company-name=Circus",
        "--product-name=CircusStandard",
        f"--file-version={ver4}",
        f"--product-version={ver4}",
        "--file-description=Circus Standard Monitor",
    ]
    for mod in SHARED_PY_MODULES:
        if (STAGE_DIR / f"{mod}.py").exists():
            cmd_main.append(f"--include-module={mod}")

    web_dir = STAGE_DIR / "web"
    if web_dir.is_dir():
        cmd_main.append(f"--include-data-dir={web_dir}=web")
    cmd_main.append(str(STAGE_DIR / "app.py"))
    run_step(cmd_main, STAGE_DIR, env=env)

    dist_folder = BUILD_OUT / "app.dist"
    if not dist_folder.is_dir():
        raise RuntimeError(f"Nuitka 출력 폴더를 찾을 수 없습니다: {dist_folder}")
    if STAGE_PKG_DIR.exists():
        shutil.rmtree(STAGE_PKG_DIR)
    dist_folder.rename(STAGE_PKG_DIR)
    _ensure_playwright_driver_bundled(STAGE_PKG_DIR)

    # 3-B. Shared updater (LinUpdater.exe — lightweight onefile binary inside release folder)
    print("[4/5] 공통 업데이터 LinUpdater.exe 컴파일 중...")
    upd_out = BUILD_OUT / "_updater_tmp"
    upd_out.mkdir(parents=True, exist_ok=True)
    cmd_upd = [
        sys.executable, "-m", "nuitka",
        "--onefile",
        "--assume-yes-for-downloads",
        "--enable-plugin=tk-inter",
        "--windows-console-mode=disable",
        "--remove-output",
        f"--output-dir={upd_out}",
        f"--output-filename={UPDATER_NAME}",
        "--company-name=Circus",
        "--product-name=LinUpdater",
        f"--file-version={ver4}",
        f"--product-version={ver4}",
        "--file-description=Circus Auto Updater",
        str(STAGE_DIR / "updater_app.py"),
    ]
    run_step(cmd_upd, STAGE_DIR, env=env)
    built_upd = upd_out / UPDATER_NAME
    if not built_upd.is_file():
        raise RuntimeError(f"LinUpdater.exe 빌드 결과를 찾을 수 없습니다: {built_upd}")
    shutil.copy2(built_upd, STAGE_PKG_DIR / UPDATER_NAME)
    shutil.rmtree(upd_out, ignore_errors=True)
    shutil.copytree(STAGE_PKG_DIR, RELEASE_DIR)


def _ensure_playwright_driver_bundled(pkg_dir: Path):
    """Ensure playwright/driver (especially node.exe and package/cli.js) is present in Nuitka dist."""
    node_name = "node.exe" if os.name == "nt" else "node"
    dst_driver = pkg_dir / "playwright" / "driver"
    if (dst_driver / node_name).is_file() and (dst_driver / "package" / "cli.js").is_file():
        return
    try:
        import playwright  # type: ignore

        src_driver = Path(playwright.__file__).resolve().parent / "driver"
    except Exception as exc:
        raise RuntimeError(f"빌드 환경에서 playwright driver 경로를 찾을 수 없습니다: {exc}") from exc
    if not (src_driver / node_name).is_file():
        raise RuntimeError(f"playwright driver 바이너리를 찾을 수 없습니다: {src_driver / node_name}")
    dst_driver.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src_driver, dst_driver, dirs_exist_ok=True)


def verify_and_package(version: str):
    print("[5/5] 소스 노출 점검, 업데이트 ZIP / manifest / Setup.exe 생성 중...")
    node_name = "node.exe" if os.name == "nt" else "node"
    required_paths = [
        RELEASE_DIR / EXE_NAME,
        RELEASE_DIR / UPDATER_NAME,
        RELEASE_DIR / "web" / "index.html",
        RELEASE_DIR / "playwright" / "driver" / node_name,
        RELEASE_DIR / "playwright" / "driver" / "package" / "cli.js",
    ]
    missing = [str(p) for p in required_paths if not p.is_file()]
    if missing:
        raise RuntimeError(f"배포 폴더 필수 파일이 누락되었습니다: {missing}")

    own_py_names = {
        "app.py",
        "circus_brain_ui.py",
        "gamelog_worker_mod.py",
        "updater_app.py",
        *(f"{m}.py" for m in SHARED_PY_MODULES),
    }
    leaked = [p for p in RELEASE_DIR.rglob("*.py") if p.name in own_py_names]
    if leaked:
        raise RuntimeError(f"배포 폴더에 원본 .py 파일이 남아 있습니다: {leaked}")

    std_guide_src = STD_DIR / "배포용 보급형 사용법.txt"
    if std_guide_src.exists():
        shutil.copy2(std_guide_src, RELEASE_DIR / "배포용 보급형 사용법.txt")
    else:
        (RELEASE_DIR / "배포용 보급형 사용법.txt").write_text(USER_GUIDE_TXT, encoding="utf-8")

    common_guide_src = REPO_ROOT / "공용 사용안내.txt"
    if common_guide_src.exists():
        shutil.copy2(common_guide_src, RELEASE_DIR / "공용 사용안내.txt")

    zip_name = f"CircusStandard_v{version}.zip"
    release_zip = OUT_ROOT / zip_name
    with zipfile.ZipFile(release_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for file_path in sorted(RELEASE_DIR.rglob("*")):
            if file_path.is_file():
                arcname = Path(RELEASE_DIR.name) / file_path.relative_to(RELEASE_DIR)
                zf.write(file_path, arcname)

    zip_sha = sha256_file(release_zip)
    zip_size = release_zip.stat().st_size
    r2_key = f"releases/standard/v{version}/{zip_name}"
    manifest = {
        "product": "standard",
        "version": version,
        "file_name": zip_name,
        "file_size": zip_size,
        "sha256": zip_sha,
        "r2_key": r2_key,
        "wrangler_upload_cmd": f'npx wrangler r2 object put pier-rot/{r2_key} --file "{release_zip}"',
    }
    manifest_path = OUT_ROOT / f"manifest_standard_v{version}.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    setup_exe_path = build_setup_installer(version)

    if BUILD_WORK.exists():
        shutil.rmtree(BUILD_WORK, ignore_errors=True)

    size_mb = zip_size / (1024 * 1024)
    print("\n========================================")
    print(f" 보급형 빌드 완료! (v{version})")
    print(f" 배포 폴더  : {RELEASE_DIR}")
    print(f" 업데이트ZIP: {release_zip} ({size_mb:.1f} MB)")
    print(f" SHA-256    : {zip_sha}")
    print(f" Manifest   : {manifest_path}")
    if setup_exe_path:
        print(f" 설치형 EXE : {setup_exe_path} ({setup_exe_path.stat().st_size / (1024 * 1024):.1f} MB)")
    print(f" R2 업로드  : {manifest['wrangler_upload_cmd']}")
    print("========================================")


def build_setup_installer(version: str) -> Path | None:
    iss_path = STD_DIR / "installer.iss"
    iscc = find_iscc()
    if iscc and iss_path.is_file():
        lang_file = find_inno_lang_file(iscc)
        print(f"  Inno Setup 감지됨 ({iscc}, 언어: {lang_file}) -> Setup.exe 생성 중...")
        run_step(
            [
                str(iscc),
                f"/DMyAppVersion={version}",
                f"/DSourceDir={RELEASE_DIR}",
                f"/DOutputDir={OUT_ROOT}",
                f"/DLangFile={lang_file}",
                str(iss_path),
            ],
            STD_DIR,
        )
        candidate = OUT_ROOT / f"CircusStandard_Setup_v{version}.exe"
        if candidate.is_file():
            return candidate
    else:
        print("  (안내) Inno Setup 6/7이 감지되지 않아 Setup.exe 생성은 건너뛰었습니다.")
        print("         https://jrsoftware.org/isdl.php 설치 후 다시 실행하면 Setup.exe도 자동 생성됩니다.")
    return None


def main():
    version = read_app_version()
    if "--setup-only" in sys.argv[1:]:
        if not (RELEASE_DIR / EXE_NAME).is_file():
            raise FileNotFoundError(f"이미 빌드된 폴더가 없습니다: {RELEASE_DIR}")
        setup_exe = build_setup_installer(version)
        if setup_exe:
            print(f"\n[OK] Setup.exe 생성 완료: {setup_exe}")
        return
    ensure_build_deps()
    prepare_stage()
    build_with_nuitka(version)
    verify_and_package(version)


if __name__ == "__main__":
    main()
