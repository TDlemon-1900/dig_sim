#!/usr/bin/env python3
"""Build the Phase-1 delivery package ZIP and standalone document folder.

Inputs (all tracked in repo unless noted):
  docs/delivery/*.docx|pdf|md|csv     four standalone documents
  deliverables/docker-images/*.tar    optional offline Docker images (generated separately)
Outputs:
  deliverables/具身智能实验室数字孪生调度平台-一期交付包-20261224.zip
  deliverables/一期交付文档/<four docs + pdf/md/csv + SHA256SUMS.txt>
  deliverables/SHA256SUMS.txt
"""
from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs" / "delivery"
DELIVERABLES = ROOT / "deliverables"
PKG_NAME = "具身智能实验室数字孪生调度平台-一期交付包"
ZIP_PATH = DELIVERABLES / f"{PKG_NAME}-20261224.zip"
STANDALONE_DOCS = DELIVERABLES / "一期交付文档"
DOCKER_IMAGES_SRC = DELIVERABLES / "docker-images"

DOC_FILES = [
    "01-一期交付物说明文档",
    "02-项目架构说明",
    "03-项目启动说明",
    "04-一期项目构建过程说明",
]
EXTRA_DOCS = ["04-附录-一期Commit清单.csv"]
EVIDENCE_FILES = [
    "delivery-login.png",
    "delivery-dashboard.png",
    "experiment-workbench-e2e.png",
    "export-download-e2e.png",
    "export-download-sample.json",
    "export-download-report-sample.md",
    "twin-screen-e2e.png",
    "delivery-operations-consistency.png",
    "delivery-operations-worker.png",
    "delivery-workbench.png",
    "delivery-virtual.png",
]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def human_size(n: int) -> str:
    for unit in ["B", "KB", "MB", "GB"]:
        if n < 1024 or unit == "GB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{n} B"
        n /= 1024
    return f"{n:.1f} GB"


def git_output(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True, encoding="utf-8").strip()


def write_sha_manifest(base: Path, out: Path, exclude: set[str] | None = None):
    exclude = exclude or set()
    rows = []
    for p in sorted(base.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(base).as_posix()
        if rel in exclude:
            continue
        rows.append(f"{sha256(p)}  {rel}")
    out.write_text("\n".join(rows) + "\n", encoding="utf-8")
    return len(rows)


def main():
    head = git_output("rev-parse", "--short", "HEAD")
    head_full = git_output("rev-parse", "HEAD")
    branch = git_output("rev-parse", "--abbrev-ref", "HEAD")
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    DELIVERABLES.mkdir(parents=True, exist_ok=True)
    staging_parent = DELIVERABLES / "_staging"
    if staging_parent.exists():
        shutil.rmtree(staging_parent)
    pkg = staging_parent / PKG_NAME
    pkg.mkdir(parents=True)

    # 1) Source tree from git HEAD (no .git, no node_modules, no deliverables)
    archive = staging_parent / "source.tar"
    subprocess.check_call(["git", "archive", "--format=tar", "-o", str(archive), "HEAD"], cwd=ROOT)
    source_dir = pkg / "03-源码"
    source_dir.mkdir()
    with tarfile.open(archive, "r") as tf:
        tf.extractall(source_dir)
    archive.unlink()

    # 2) Four standalone documents (also separately delivered outside the zip)
    doc_dir = pkg / "01-交付文档"
    doc_dir.mkdir()
    if STANDALONE_DOCS.exists():
        shutil.rmtree(STANDALONE_DOCS)
    STANDALONE_DOCS.mkdir(parents=True)
    for stem in DOC_FILES:
        for ext in [".docx", ".pdf", ".md"]:
            src = DOCS / f"{stem}{ext}"
            if not src.exists():
                raise FileNotFoundError(src)
            shutil.copy2(src, doc_dir / src.name)
            shutil.copy2(src, STANDALONE_DOCS / src.name)
    for name in EXTRA_DOCS:
        src = DOCS / name
        if src.exists():
            shutil.copy2(src, doc_dir / name)
            shutil.copy2(src, STANDALONE_DOCS / name)

    # 3) Docker environment
    docker_dir = pkg / "02-Docker环境"
    docker_dir.mkdir()
    compose_src = ROOT / "docker-compose.yml"
    shutil.copy2(compose_src, docker_dir / "docker-compose.yml")
    env_example = ROOT / ".env.example"
    if env_example.exists():
        shutil.copy2(env_example, docker_dir / ".env.example")
    shutil.copy2(ROOT / "apps" / "api" / "Dockerfile", docker_dir / "Dockerfile-api")
    shutil.copy2(ROOT / "apps" / "web" / "Dockerfile", docker_dir / "Dockerfile-web")
    for extra in ["scripts/setup-env.mjs", "scripts/backup.mjs", "scripts/restore.mjs"]:
        p = ROOT / extra
        if p.exists():
            shutil.copy2(p, docker_dir / p.name)
    images_dir = docker_dir / "docker-images"
    images_dir.mkdir()
    image_rows = []
    if DOCKER_IMAGES_SRC.exists():
        for tar in sorted(DOCKER_IMAGES_SRC.glob("*.tar")):
            dest = images_dir / tar.name
            shutil.copy2(tar, dest)
            image_rows.append((tar.name, tar.stat().st_size))
    (docker_dir / "README-Docker环境.md").write_text(
        "# Docker 环境说明\n\n"
        "- `docker-compose.yml`：db / api / web / worker 四服务（源文件与 `03-源码/docker-compose.yml` 一致）。\n"
        "- `Dockerfile-api`、`Dockerfile-web`：对应源码 `apps/api/Dockerfile`、`apps/web/Dockerfile`。\n"
        "- `.env.example`：环境变量模板；首次启动先复制为 `.env` 并按说明修改口令。\n"
        "- `docker-images/`：" + ("包含离线镜像 tar（见下），可 `docker load -i` 后离线启动。" if image_rows else "本包未附带离线镜像；请使用 `docker compose up -d --build` 构建（需 registry 网络，可设置 `NPM_REGISTRY`）。") + "\n\n"
        + (("## 离线镜像\n\n" + "\n".join(f"- `{name}`（{human_size(size)}）" for name, size in image_rows) + "\n\n加载：`docker load -i docker-images/<name>.tar`。\n") if image_rows else "")
        + "\n详细启动步骤见 `01-交付文档/03-项目启动说明`。\n",
        encoding="utf-8",
    )

    # 4) Evidence
    ev_dir = pkg / "04-验证证据"
    ev_dir.mkdir()
    copied_ev = []
    for name in EVIDENCE_FILES:
        src = ROOT / "artifacts" / name
        if src.exists():
            shutil.copy2(src, ev_dir / name)
            copied_ev.append(name)

    # 5) Package README / checksums index
    p1_tag = "p1-delivery-2026-12-23"
    try:
        p1_hash = git_output("rev-parse", "--short", f"{p1_tag}^{{commit}}")
    except Exception:
        p1_hash = "824ab4d"
    image_lines = "\n".join(f"  - `02-Docker环境/docker-images/{name}`（{human_size(size)}）" for name, size in image_rows) or "  - 本包未附带离线镜像；请按 `03-项目启动说明` 使用 `docker compose up -d --build` 构建（可设 `NPM_REGISTRY`）。"
    readme = f"""# 具身智能实验室数字孪生调度平台 · 一期交付包

| 项目 | 内容 |
|---|---|
| 交付阶段 | 合同 2.1 第一阶段：方案设计与验证（P1） |
| 打包时间 | {now} |
| 代码基线 | `{branch}@{head}`（P1 交付标签 `{p1_tag}` → `{p1_hash}`；当前基线在其后含 P2 数据出口初版） |
| 交付包版本 | V1.0 / 20261224 |
| 压缩包 | `{ZIP_PATH.name}` |

## 1. 交付包内容

```text
{PKG_NAME}/
├─ 00-交付包说明与校验.md           # 本文件
├─ 01-交付文档/                     # 四份独立交付文档（docx/pdf/md）+ commit 清单
├─ 02-Docker环境/                   # Compose、Dockerfile、.env.example、离线镜像（如有）
├─ 03-源码/                         # 完整源码（含 apps/packages/scripts/docs/spec/artifacts；不含 node_modules/.git）
├─ 04-验证证据/                     # 关键页面/导出样例（精选）
└─ 99-校验清单-SHA256.txt           # 包内文件 SHA256
```

四份独立文档同时在压缩包外 `一期交付文档/` 提供：

1. `01-一期交付物说明文档` —— 与合同 P1 要求的逐条对应表、8/8 齐套核对、验收边界与签认；
2. `02-项目架构说明` —— 业务/技术/数据/部署/安全架构与边界；
3. `03-项目启动说明` —— Docker（含离线镜像/在线构建）与本地 Node 启动、账号、验证、排障；
4. `04-一期项目构建过程说明` —— 构建阶段与关键 commit、缺陷修复、验证演进、附录 175 条 commit 清单（另附 CSV）。

## 2. 启动（最短路径）

```powershell
# 在解压后的交付包内（03-源码 目录含 docker-compose.yml 与 .env.example）
# 1) 如有离线镜像：
docker load -i 02-Docker环境/docker-images/postgres-16-alpine.tar
docker load -i 02-Docker环境/docker-images/lab-digital-twin-api.tar
docker load -i 02-Docker环境/docker-images/lab-digital-twin-web.tar
# 2) 配置
cd 03-源码
node scripts/setup-env.mjs          # 推荐：生成随机 JWT/DB 口令与 .env（已有 .env 不会被覆盖）
# 或手动 Copy-Item .env.example .env 并替换全部 CHANGE_ME 占位值（生产必须强随机）
# 3) 启动（已导入镜像时不要加 --build）
docker compose up -d
docker compose ps
```

离线镜像（若包含）：
{image_lines}

- 无离线镜像时：`cd 03-源码; node scripts/setup-env.mjs; docker compose up -d --build`（需 registry；国内可 `$env:NPM_REGISTRY='https://registry.npmmirror.com'`）。
- 访问：Web `http://127.0.0.1:3000`，API `http://127.0.0.1:4000/health`，Swagger `http://127.0.0.1:4000/docs`（本地验证开）。
- 本地验证账号：`admin / Admin@12345`（其余 7 个见 `01-交付文档/03-项目启动说明` §3.4）。
- 本地 Node 源码方式、常用验证命令、生产部署提示、排障见 `03-项目启动说明` 与 `03-源码/docs/18-P1-部署运维与备份恢复手册.md`。

## 3. 版本与验收声明

- 本包为**合同 P1 方案设计与验证**交付物（DL-07～DL-10），乙方交付物齐套 8/8；**甲方评审/P1 验收签认待完成**（见 01 号文档 §2、§6）。
- 真实 IF-01 现场联调、P2 完整功能（模板/上传/留存/历史回看/虚拟执行/批量/多区等）与 P4 上线移交不在本包验收范围；差距见 `03-源码/docs/12` §8/§9、`docs/20` §7。
- P2 数据出口初版（报告下载、单申请 JSON 导出/ExportRecord/审计、FAIL/CANCEL 归档报告）为附加交付；详见 `docs/20`。
- 本包不含生产数据库 dump、客户数据或密钥；`.env` 为示例，首次启动生成/替换。

## 4. 校验

```powershell
# 包内校验（在解压目录执行）
Get-FileHash -Algorithm SHA256 -Path (Get-ChildItem -Recurse -File | Where-Object {{ $_.FullName -notmatch '99-校验清单' }} | ForEach-Object FullName)
# 或按清单逐项比对：99-校验清单-SHA256.txt（相对包根路径）
# 压缩包 SHA256 见 deliverables/SHA256SUMS.txt
```

- 关键证据：`04-验证证据/export-download-e2e.png`、`export-download-sample.json`、`delivery-dashboard.png`、`experiment-workbench-e2e.png`、`twin-screen-e2e.png` 等。
- 文档中的验证数字均对应打包前 2026-12-24 时点；重跑测试/E2E 后行数/审计计数会变化，请以新结果为准。

## 5. 交付清单（与合同对应）

| 文件 | 对应 |
|---|---|
| `01-交付文档/01-一期交付物说明文档` | 合同 P1 交付物对应、100% 齐套说明、边界、签认 |
| `01-交付文档/02-项目架构说明` | D2/D5 架构支撑 |
| `01-交付文档/03-项目启动说明` | 本地/Docker 安装与验收走查 |
| `01-交付文档/04-一期项目构建过程说明` | 构建过程与 commit 证据 |
| `03-源码/docs/12`–`20` | P1 主交付说明、流程/异常、IF-01 验证、接口/数据字典、部署备份、交付清单、P2 数据出口记录 |
| `03-源码/artifacts/` | 截图/导出样例证据（原始目录） |

---

*乙方项目组 · 2026-12-24*
"""
    (pkg / "00-交付包说明与校验.md").write_text(readme, encoding="utf-8")

    # 6) Inner SHA256 manifest
    manifest_path = pkg / "99-校验清单-SHA256.txt"
    count = write_sha_manifest(pkg, manifest_path, exclude={"99-校验清单-SHA256.txt"})
    print(f"[manifest] {count} files")

    # 7) Zip (store large tar images; deflate everything else)
    if ZIP_PATH.exists():
        ZIP_PATH.unlink()
    tmp_zip = ZIP_PATH.with_suffix(".zip.part")
    with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as zf:
        for p in sorted(pkg.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(staging_parent).as_posix()
            if p.suffix == ".tar" and "docker-images" in p.parts:
                zf.write(p, rel, compress_type=zipfile.ZIP_STORED)
            else:
                zf.write(p, rel, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
    tmp_zip.replace(ZIP_PATH)
    print(f"[zip] {ZIP_PATH} ({human_size(ZIP_PATH.stat().st_size)})")

    # 8) Standalone docs checksums + external sums
    write_sha_manifest(STANDALONE_DOCS, STANDALONE_DOCS / "SHA256SUMS.txt")
    ext_rows = [f"{sha256(ZIP_PATH)}  {ZIP_PATH.name}"]
    for p in sorted(STANDALONE_DOCS.iterdir()):
        if p.is_file() and p.name != "SHA256SUMS.txt":
            ext_rows.append(f"{sha256(p)}  一期交付文档/{p.name}")
    (DELIVERABLES / "SHA256SUMS.txt").write_text("\n".join(ext_rows) + "\n", encoding="utf-8")

    # 9) Cleanup staging
    shutil.rmtree(staging_parent, ignore_errors=True)
    print("[done]")


if __name__ == "__main__":
    main()
