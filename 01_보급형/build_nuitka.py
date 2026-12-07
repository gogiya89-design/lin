# -*- coding: utf-8 -*-
"""One-click Nuitka C-native compiler builder for 01_보급형 (CircusStandard.exe).

Compiles BOTH the UI (01_보급형) AND the shared GameLog engine (03_GameLog/GameLog)
into native machine code inside a single standalone folder with ZERO plaintext .py
source files and ZERO personal DB/log/token files shipped.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

STD_DIR = Path(__file__).resolve().parent
REPO_ROOT = STD_DIR.parent
GAMELOG_DIR = REPO_ROOT / "03_GameLog" / "GameLog"
STAGE_DIR = STD_DIR / "_nuitka_stage"
OUT_ROOT = STD_DIR / "dist_nuitka"
RELEASE_DIR = OUT_ROOT / "서커스단_보급형"
RELEASE_ZIP = OUT_ROOT / "서커스단_보급형.zip"
EXE_NAME = "CircusStandard.exe"

SHARED_PY_MODULES = [
    "process_manager",
    "homepage_sync",
    "boss_alarm_client",
    "plaync_parser",
    "character_identity",
    "retention",
]

USER_GUIDE_TXT = """========================================
 린클 서커스단 보급형 사용법 (필독)
========================================

1. 압축 해제
   - 반드시 ZIP 파일의 압축을 폴더에 완전히 푼 뒤 실행하세요.
   - 폴더 안의 CircusStandard.exe만 따로 빼면 실행되지 않습니다.

2. 첫 실행
   - CircusStandard.exe 를 더블클릭합니다.
   - Windows "PC 보호" 파란 창이 뜨면: [추가 정보] -> [실행] 클릭.
   - 데이터·로그 폴더(%LOCALAPPDATA%\\GameLogLocal)는 첫 실행 시 자동으로 생성됩니다.

3. 필수 조건
   - PC에 Google Chrome(크롬 브라우저)이 설치되어 있어야 합니다.
   - Python 등 별도 개발 프로그램 설치는 필요 없습니다.

4. 홈페이지 연동
   - 서커스단 홈페이지 마이페이지에서 [업로드 토큰]을 복사합니다.
   - 프로그램의 토큰 칸에 붙여넣고 [저장]을 누릅니다.
   - 전송 계정(계정1~6)을 선택하고 [로그인] 버튼으로 PlayNC에 로그인하면 10분마다 자동 수집되며,
     자동 sync (원격 주기 적용)으로 서버 설정 주기(기본 30분)에 맞춰 자동 전송됩니다.
   - 완전 종료가 필요할 때는 [수집까지 종료]를 선택하세요.
"""


def run_step(cmd: list[str], cwd: Path, env: dict | None = None):
    print(f"\n>>> {' '.join(cmd)}")
    proc = subprocess.run(cmd, cwd=str(cwd), env=env)
    if proc.returncode != 0:
        raise SystemExit(proc.returncode)


def ensure_build_deps():
    print("[1/4] 필수 패키지 및 Nuitka 확인 중...")
    run_step([sys.executable, "-m", "pip", "install", "--upgrade", "pip"], STD_DIR)
    run_step([sys.executable, "-m", "pip", "install", "-r", str(STD_DIR / "requirements.txt")], STD_DIR)
    run_step([sys.executable, "-m", "pip", "install", "nuitka", "ordered-set", "zstandard"], STD_DIR)


def prepare_stage():
    print("[2/4] 빌드 스테이징 폴더 준비 중 (개인 DB/JSON/토큰 제외)...")
    if not (GAMELOG_DIR / "app.py").exists():
        raise FileNotFoundError(f"공통 GameLog 엔진을 찾을 수 없습니다: {GAMELOG_DIR}")
    if STAGE_DIR.exists():
        shutil.rmtree(STAGE_DIR)
    STAGE_DIR.mkdir(parents=True, exist_ok=True)

    # Copy 01_보급형 source files
    shutil.copy2(STD_DIR / "app.py", STAGE_DIR / "app.py")
    shutil.copy2(STD_DIR / "circus_brain_ui.py", STAGE_DIR / "circus_brain_ui.py")
    shutil.copytree(
        STD_DIR / "core",
        STAGE_DIR / "core",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )

    # Copy shared GameLog Python modules (compiled directly into C by Nuitka)
    for mod in SHARED_PY_MODULES:
        src = GAMELOG_DIR / f"{mod}.py"
        if src.exists():
            shutil.copy2(src, STAGE_DIR / f"{mod}.py")
        else:
            print(f"  (경고) 선택 모듈 없음: {src.name}")

    # Stage GameLog/app.py as gamelog_worker_mod.py so --worker runs compiled C code
    shutil.copy2(GAMELOG_DIR / "app.py", STAGE_DIR / "gamelog_worker_mod.py")


def build_with_nuitka():
    print("[3/4] Nuitka C 네이티브 컴파일 중... (최초 실행 시 MinGW64 자동 다운로드, 3~10분 소요)")
    if OUT_ROOT.exists():
        shutil.rmtree(OUT_ROOT)
    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable,
        "-m",
        "nuitka",
        "--standalone",
        "--assume-yes-for-downloads",
        "--enable-plugin=pyside6",
        "--windows-console-mode=disable",
        "--remove-output",
        "--include-package=playwright",
        "--include-package=psutil",
        "--include-package=core",
        "--include-module=circus_brain_ui",
        "--include-module=gamelog_worker_mod",
        f"--output-dir={OUT_ROOT}",
        f"--output-filename={EXE_NAME}",
        "--company-name=Circus",
        "--product-name=CircusStandard",
        "--file-version=1.0.0.0",
        "--product-version=1.0.0.0",
        "--file-description=린클 서커스단 보급형 수집기",
    ]
    for mod in SHARED_PY_MODULES:
        if (STAGE_DIR / f"{mod}.py").exists():
            cmd.append(f"--include-module={mod}")

    web_dir = GAMELOG_DIR / "web"
    if web_dir.is_dir():
        cmd.append(f"--include-data-dir={web_dir}=web")

    cmd.append(str(STAGE_DIR / "app.py"))

    env = dict(os.environ)
    env["PYTHONPATH"] = str(STAGE_DIR)
    run_step(cmd, STAGE_DIR, env=env)

    dist_folder = OUT_ROOT / "app.dist"
    if not dist_folder.is_dir():
        raise RuntimeError(f"Nuitka 출력 폴더를 찾을 수 없습니다: {dist_folder}")
    dist_folder.rename(RELEASE_DIR)


def verify_and_package():
    print("[4/4] 소스 노출 점검 및 배포 ZIP 생성 중...")
    # Remove any stray .py files belonging to our own modules if any slipped in
    own_py_names = {
        "app.py",
        "circus_brain_ui.py",
        "gamelog_worker_mod.py",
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

    with zipfile.ZipFile(RELEASE_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for file_path in sorted(RELEASE_DIR.rglob("*")):
            if file_path.is_file():
                arcname = Path(RELEASE_DIR.name) / file_path.relative_to(RELEASE_DIR)
                zf.write(file_path, arcname)

    if STAGE_DIR.exists():
        shutil.rmtree(STAGE_DIR, ignore_errors=True)

    size_mb = RELEASE_ZIP.stat().st_size / (1024 * 1024)
    print("\n========================================")
    print(" 빌드 완료!")
    print(f" 배포 폴더: {RELEASE_DIR}")
    print(f" 배포 ZIP : {RELEASE_ZIP} ({size_mb:.1f} MB)")
    print(" -> ZIP 파일 그대로 전달하면 첫 사용자도 바로 실행 가능합니다.")
    print("========================================")


def main():
    ensure_build_deps()
    prepare_stage()
    build_with_nuitka()
    verify_and_package()


if __name__ == "__main__":
    main()
