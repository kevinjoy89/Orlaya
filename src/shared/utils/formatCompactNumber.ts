/**
 * 将大数值缩写为 K/M/B 国际单位(全语言统一)
 * - < 1000 原样返回,≥1000 按 1000 进位缩写
 * - 小数最多保留两位并去除尾零(如 39.54K、1.5M、6.63B)
 * - 舍入后达到本单位上限时进位到更大单位(如 999.99K → 1M)
 * @param value 待格式化的数值,兼容带千分位逗号的数字文本
 * @return 缩写后的文本,非法输入回退为原文本或 "0"
 */
export function formatCompactNumber(value: number | string | null | undefined): string {
  const num = typeof value === "number" ? value : Number(String(value).replace(/,/g, "").trim());
  if (isNaN(num) || !isFinite(num)) return String(value || "0");
  const abs = Math.abs(num);
  if (abs < 1000) return String(num);
  const units: Array<[number, string]> = [
    [1e3, "K"],
    [1e6, "M"],
    [1e9, "B"],
  ];
  // 从大到小找到适配单位,舍入后达到上限时进位一级
  for (let i = units.length - 1; i >= 0; i--) {
    const [threshold, unit] = units[i];
    if (abs >= threshold) {
      let val = Math.round((num / threshold) * 100) / 100;
      if (val >= 1000 && i + 1 < units.length) {
        const [nextThreshold, nextUnit] = units[i + 1];
        val = Math.round((num / nextThreshold) * 100) / 100;
        return `${val.toLocaleString("en-US", { maximumFractionDigits: 2 })}${nextUnit}`;
      }
      return `${val.toLocaleString("en-US", { maximumFractionDigits: 2 })}${unit}`;
    }
  }
  return String(num);
}

export interface CompactNumberParts {
  value: string;
  suffix: string;
}

/**
 * Split compact number text into its numeric part and K/M/B suffix
 *
 * @param text Compact number output such as "9.09M", "150" or "—"
 * @return Numeric text and its suffix, leaving the suffix empty when none exists
 */
export function splitCompactNumber(text: string): CompactNumberParts {
  const match = /^(.+?)([KMB])$/.exec(text);
  if (!match) return { value: text, suffix: "" };
  return { value: match[1], suffix: match[2] };
}
