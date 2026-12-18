// 数字缩写格式化函数的统一规则:
// 全语言统一 K/M/B 国际单位;< 1000 原样;小数最多两位去尾零;舍入进位到更大单位
import { describe, it, expect } from "vitest";
import {
  formatCompactNumber,
  splitCompactNumber,
} from "../../src/shared/utils/formatCompactNumber";

describe("formatCompactNumber(K/M/B 统一缩写)", () => {
  it("小于 1000 原样返回", () => {
    expect(formatCompactNumber(0)).toBe("0");
    expect(formatCompactNumber(999)).toBe("999");
    expect(formatCompactNumber(999.5)).toBe("999.5");
  });

  it("千位起缩写为 K,小数最多两位且去尾零", () => {
    expect(formatCompactNumber(1000)).toBe("1K");
    expect(formatCompactNumber(39538)).toBe("39.54K");
    expect(formatCompactNumber(9985)).toBe("9.99K");
    expect(formatCompactNumber(1500000)).toBe("1.5M");
  });

  it("百万与十亿级缩写", () => {
    expect(formatCompactNumber(1234567)).toBe("1.23M");
    expect(formatCompactNumber(6628000000)).toBe("6.63B");
    expect(formatCompactNumber(31791900)).toBe("31.79M");
  });

  it("舍入达到单位上限时进位到更大单位", () => {
    expect(formatCompactNumber(999999)).toBe("1M");
    expect(formatCompactNumber(999999999)).toBe("1B");
    expect(formatCompactNumber(9999)).toBe("10K");
  });

  it("兼容带千分位逗号的数字文本与非法输入", () => {
    expect(formatCompactNumber("39,538")).toBe("39.54K");
    expect(formatCompactNumber("abc")).toBe("abc");
    expect(formatCompactNumber(undefined)).toBe("0");
    expect(formatCompactNumber(null)).toBe("0");
  });

  it("负数保留符号并缩写", () => {
    expect(formatCompactNumber(-2500)).toBe("-2.5K");
  });
});

describe("splitCompactNumber(拆出数字与 K/M/B 后缀)", () => {
  it("把 K/M/B 后缀从紧凑数字中拆出来", () => {
    expect(splitCompactNumber("9.09M")).toEqual({ value: "9.09", suffix: "M" });
    expect(splitCompactNumber("39.54K")).toEqual({ value: "39.54", suffix: "K" });
    expect(splitCompactNumber("1B")).toEqual({ value: "1", suffix: "B" });
    expect(splitCompactNumber("-2.5K")).toEqual({ value: "-2.5", suffix: "K" });
  });

  it("无后缀文本原样返回且后缀为空", () => {
    expect(splitCompactNumber("999")).toEqual({ value: "999", suffix: "" });
    expect(splitCompactNumber("999.5")).toEqual({ value: "999.5", suffix: "" });
    expect(splitCompactNumber("—")).toEqual({ value: "—", suffix: "" });
    expect(splitCompactNumber("abc")).toEqual({ value: "abc", suffix: "" });
  });

  it("拆分不改变既有缩写函数的输出", () => {
    expect(formatCompactNumber(9090000)).toBe("9.09M");
    expect(formatCompactNumber(150)).toBe("150");
    expect(formatCompactNumber(999999)).toBe("1M");
    expect(splitCompactNumber(formatCompactNumber(9090000))).toEqual({
      value: "9.09",
      suffix: "M",
    });
    expect(splitCompactNumber(formatCompactNumber(150))).toEqual({
      value: "150",
      suffix: "",
    });
  });
});
