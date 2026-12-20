# Orlaya Release Notes | 版本发布说明

本目录存放 Orlaya 的发版说明（Release Notes）。
This directory holds the Release Notes for Orlaya.

> 2026-11 换牌：本目录中原有的已发布版本说明（v0.3.0–v0.4.6）随旧品牌标识的全量移除一并删除；
> 对应版本的发布历史以 GitHub Releases 页面为准。新版本的说明在发布后归档于此。

---

## 📑 Versions / 版本列表

| Version / 版本 | Release Date / 发布日期 | Release Notes / 发版说明 |
| :--- | :---: | :--- |
| **Unreleased** *(待发布)* | — | [English](unreleased.md) · [简体中文](unreleased.zh-CN.md) |

---

## 📌 Release Policy / 版本规范

- **产品版本号 (Product Version)**：真源为 `desktop-tauri/package.json`，遵循语义化版本号（SemVer）。
  CI 会强制 `tauri.conf.json`、`src/shared/constants/config.ts`、`Cargo.toml`（含 `Cargo.lock`）跟它一致
  （`.github/workflows/desktop-tauri.yml` 的「Assert version invariants」）；正式 tag 必须与真源的完整版本号相同。
  根目录 `package.json` 的 `version` 仅是 Node 包元数据，不参与产品版本校验或 tag 解析。
- **未发布变更 (Unreleased)**：同步维护 [英文版](unreleased.md) 和 [简体中文版](unreleased.zh-CN.md)。仓库根原先的 `CHANGELOG.md` 已移除（上游产物）。

### 发版规矩

- **一次发版 = 一个 commit + 一个 tag，tag 之后零提交。** 版本号 bump、说明定稿
  全在这一个 commit 里；由 `npm run release:prepare <version>` 起手（骨架见 [TEMPLATE.md](TEMPLATE.md)）。
- **正文不放尺寸与校验和表。** 校验和由 CI 生成 `checksums.txt` 并作为 Release 附件发布，
  正文只留一句指路句。安装包**文件名也不再列**——名字由代码定义（`tools/asset.js`），
  Release 页面按平台现成给出。
- **正文不许有占位符、不许有内部话术**（方案代号 / 阶段名 / task 编号 / 自夸）。
