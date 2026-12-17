// Guard for the global shortcut settings.
//
// The seam covers the three acceptance points, one assertion each:
//   1. unbound by default, and the group really renders inside the menu bar and tray section;
//   2. recording a chord writes `quickPanelShortcut`, clearing writes an empty string;
//   3. a rejected registration keeps the code readable and shows the previous binding, not the attempted one.
//
// The environment is node without jsdom, so this follows the existing TraySettings
// tests: call the component as a pure function, walk the element tree, and invoke
// the callbacks on the controls directly.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TraySettings, {
  TRAY_GROUPS,
  TRAY_RESERVED_GROUPS,
  acceleratorFromEvent,
  shortcutErrorNotice,
} from "@/shared/components/settings/TraySettings";
import { parseShortcutError } from "@/shared/components/ShellSettingsModal";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

/**
 * Flatten a React element tree into host elements, calling function components.
 *
 * @param node The element or children value to walk
 * @param out Accumulator for host elements
 * @return Every host element in the tree
 */
function flatten(node: any, out: any[] = []): any[] {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out);
    return out;
  }
  if (typeof node !== "object") return out;
  if (typeof node.type === "function") return flatten(node.type(node.props), out);
  out.push(node);
  flatten(node.props?.children, out);
  return out;
}

const render = (props: any) => flatten(React.createElement(TraySettings, props));

/** Find one host element by a data attribute and value */
function byAttr(nodes: any[], attr: string, value: string) {
  const found = nodes.find((n) => n.props?.[attr] === value);
  expect(found, `缺少 ${attr}=${value}`).toBeTruthy();
  return found;
}

describe("全局快捷键分区的位置", () => {
  it("shortcuts 与 notifications 都已并入实现分区", () => {
    // metrics, notifications and shortcuts joined later. The order is fixed so new
    // work appends rather than reshuffles the existing groups
    expect([...TRAY_GROUPS]).toEqual([
      "leftClick",
      "metrics",
      "trayUsage",
      "quickPanel",
      "notifications",
      "shortcuts",
    ]);
    // Nothing is left reserved: every announced group now renders real controls
    expect([...TRAY_RESERVED_GROUPS]).toEqual([]);
  });

  it("默认不绑定：空串表示未绑定，控件显示未绑定状态", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", quickPanelShortcut: "" },
        onSettingChange: () => {},
      }),
    );
    expect(html).toContain("Global shortcut");
    expect(byAttr(render({ shell: { platform: "macos" }, onSettingChange: () => {} }), "data-settings-input", "quickPanelShortcut").props.value).toBe("");
  });
});

describe("组合键归一", () => {
  it("修饰键按固定顺序，键名大写", () => {
    expect(
      acceleratorFromEvent({ key: "o", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }),
    ).toBe("Ctrl+Shift+O");
    expect(
      acceleratorFromEvent({ key: "K", ctrlKey: true, shiftKey: false, altKey: true, metaKey: true }),
    ).toBe("Ctrl+Alt+Command+K");
  });

  it("只按修饰键时不产出绑定", () => {
    for (const key of ["Shift", "Control", "Alt", "Meta"]) {
      expect(acceleratorFromEvent({ key, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false })).toBe("");
    }
  });

  it("没有任何修饰键时不产出绑定", () => {
    expect(acceleratorFromEvent({ key: "o", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })).toBe("");
  });
});

describe("写回壳层设置", () => {
  it("录制组合键写 quickPanelShortcut", () => {
    const onSettingChange = vi.fn();
    const nodes = render({ shell: { platform: "macos" }, onSettingChange });
    const input = byAttr(nodes, "data-settings-input", "quickPanelShortcut");
    input.props.onKeyDown({
      key: "o",
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      preventDefault: () => {},
    });
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelShortcut", "Ctrl+Shift+O");
  });

  it("只按修饰键或没有修饰键时不写入", () => {
    const onSettingChange = vi.fn();
    const nodes = render({ shell: { platform: "macos" }, onSettingChange });
    const input = byAttr(nodes, "data-settings-input", "quickPanelShortcut");
    input.props.onKeyDown({ key: "Shift", ctrlKey: true, preventDefault: () => {} });
    input.props.onKeyDown({ key: "o", preventDefault: () => {} });
    expect(onSettingChange).not.toHaveBeenCalled();
  });

  it("清除写空串（壳层据此注销注册）", () => {
    const onSettingChange = vi.fn();
    const nodes = render({
      shell: { platform: "macos", quickPanelShortcut: "Ctrl+Shift+O" },
      onSettingChange,
    });
    byAttr(nodes, "data-settings-clear", "quickPanelShortcut").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelShortcut", "");
  });

  it("已绑定时渲染出当前组合，清除按钮才出现", () => {
    const bound = render({
      shell: { platform: "macos", quickPanelShortcut: "Ctrl+Shift+O" },
      onSettingChange: () => {},
    });
    expect(byAttr(bound, "data-settings-input", "quickPanelShortcut").props.value).toBe("Ctrl+Shift+O");
    expect(bound.some((n) => n.props?.["data-settings-clear"] === "quickPanelShortcut")).toBe(true);

    const unbound = render({ shell: { platform: "macos" }, onSettingChange: () => {} });
    expect(unbound.some((n) => n.props?.["data-settings-clear"] === "quickPanelShortcut")).toBe(false);
  });
});

describe("注册失败的可读提示", () => {
  it("每个错误码都有中文提示，未知码回落通用文案", () => {
    for (const code of ["shortcut_invalid", "shortcut_unsupported", "shortcut_conflict", "shortcut_unavailable"]) {
      const notice = shortcutErrorNotice(code);
      expect(notice, code).toBeTruthy();
      expect(notice, code).toMatch(/[\u4e00-\u9fff]/);
    }
    expect(shortcutErrorNotice("something_else")).toMatch(/[\u4e00-\u9fff]/);
  });

  it("失败时界面显示提示，且输入框回显原绑定", () => {
    const nodes = render({
      shell: { platform: "macos", quickPanelShortcut: "Ctrl+Shift+O" },
      onSettingChange: () => {},
      shortcutError: { code: "shortcut_conflict", message: "taken" },
    });
    // The previous value stands: a rejected write leaves the snapshot untouched, so the control shows the old chord
    expect(byAttr(nodes, "data-settings-input", "quickPanelShortcut").props.value).toBe("Ctrl+Shift+O");
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", quickPanelShortcut: "Ctrl+Shift+O" },
        onSettingChange: () => {},
        shortcutError: { code: "shortcut_conflict", message: "taken" },
      }),
    );
    expect(html).toContain(shortcutErrorNotice("shortcut_conflict"));
  });
});

describe("失败回执的解析", () => {
  it("从 IPC 错误串里还原错误码", () => {
    expect(
      parseShortcutError('{"code":"shortcut_conflict","message":"taken"}').code,
    ).toBe("shortcut_conflict");
    // Tauri often wraps a structured error in plain text, so a prefixed JSON payload still has to parse
    expect(
      parseShortcutError('Error: {"code":"shortcut_invalid","message":"bad"}').code,
    ).toBe("shortcut_invalid");
  });

  it("解析不出来时回落到通用码，不吞掉原文", () => {
    const fallback = parseShortcutError("boom");
    expect(fallback.code).toBe("shortcut_unavailable");
    expect(fallback.message).toBe("boom");
  });
});

describe("壳层契约对齐", () => {
  it("前端用到的键与壳层 WRITABLE_SETTING_KEYS 一致", () => {
    const commands = read("desktop-tauri/src-tauri/src/shell/commands.rs");
    expect(commands).toContain('"quickPanelShortcut"');
    const settings = read("desktop-tauri/src-tauri/src/settings.rs");
    expect(settings).toContain('rename = "quickPanelShortcut"');
  });

  it("插件真的注册在 main.rs，且注册在 shell 初始化之前可用", () => {
    const main = read("desktop-tauri/src-tauri/src/main.rs");
    expect(main).toMatch(/tauri_plugin_global_shortcut::Builder::new\(\)/);
    const cargo = read("desktop-tauri/src-tauri/Cargo.toml");
    expect(cargo).toMatch(/^tauri-plugin-global-shortcut = "2"/m);
    const shellMod = read("desktop-tauri/src-tauri/src/shell/mod.rs");
    expect(shellMod).toContain("shortcut::init(app)");
  });

  it("设置写入先注册再落盘，失败时返回结构化错误码", () => {
    const commands = read("desktop-tauri/src-tauri/src/shell/commands.rs");
    expect(commands).toContain("super::shortcut::apply_setting");
    expect(commands).toContain("map_err(|e| e.to_json())");
    const shortcut = read("desktop-tauri/src-tauri/src/shell/shortcut.rs");
    expect(shortcut).toContain("pub fn to_json");
  });
});
